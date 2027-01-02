import { validateDestination } from "./web/destination.js";

const encoder = new TextEncoder();
const maxBytes = 4096;
const maxEmailLength = 254;
const rateLimitPeriodSeconds = 60;
const baseHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

function reply(data: object, status = 200, extraHeaders?: Record<string, string>) {
  return Response.json(data, { status, headers: extraHeaders ? { ...baseHeaders, ...extraHeaders } : baseHeaders });
}

function sameOrigin(request: Request) {
  const originHeader = request.headers.get("origin");
  if (originHeader && originHeader !== new URL(request.url).origin) return false;
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  return true;
}

async function emailKey(email: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(email));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return "waitlist/" + hex + ".json";
}

export async function waitlist(request: Request, bucket: R2Bucket | undefined, limiter?: RateLimit): Promise<Response> {
  if (!sameOrigin(request)) return reply({ error: "Requests must come from this site." }, 403);
  const mediaType = (request.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return reply({ error: "Send JSON." }, 415);
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return reply({ error: "Request too large." }, 413);
  if (limiter) {
    const clientIp = request.headers.get("cf-connecting-ip")?.trim() || "unknown";
    try {
      const outcome = await limiter.limit({ key: "waitlist:" + clientIp });
      if (!outcome.success)
        return reply({ error: "Too many attempts. Wait a minute and try again." }, 429, {
          "Retry-After": String(rateLimitPeriodSeconds),
        });
    } catch {
      return reply({ error: "Waitlist signup is unavailable right now. Try again shortly." }, 503);
    }
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return reply({ error: "Could not read request." }, 400);
  }
  if (encoder.encode(raw).byteLength > maxBytes) return reply({ error: "Request too large." }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return reply({ error: "Send valid JSON." }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("email" in parsed))
    return reply({ error: "Enter a valid email address." }, 400);
  const valid = validateDestination("Email", parsed["email"]);
  if (!valid || valid.length > maxEmailLength) return reply({ error: "Enter a valid email address." }, 400);
  if (!bucket) return reply({ error: "Waitlist signup is unavailable right now. Try again shortly." }, 503);
  const normalized = valid.toLowerCase();
  const key = await emailKey(normalized);
  const entry = {
    email: normalized,
    createdAt: new Date(Date.now()).toISOString(),
  };
  try {
    // Conditional create preserves the initial timestamp across retries and duplicate submissions.
    await bucket.put(key, JSON.stringify(entry), {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      httpMetadata: { contentType: "application/json" },
    });
    return reply({ ok: true });
  } catch {
    return reply({ error: "Could not save your email right now. Try again shortly." }, 503);
  }
}
