import {
  maskPushEndpoint,
  resolveVapidConfig,
  validatePushSubscription,
  type PushSubscriptionData,
  type ResolvedVapid,
} from "./push";
import { parseGridPin } from "./web/destination.js";

export type AlertsEnv = {
  SKY?: R2Bucket | undefined;
  WAITLIST_LIMITER?: RateLimit | undefined;
  STRIPE_SECRET_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRET?: string | undefined;
  STRIPE_TEST_SECRET_KEY?: string | undefined;
  VAPID_PUBLIC_KEY?: string | undefined;
  VAPID_PRIVATE_KEY?: string | undefined;
  VAPID_SUBJECT?: string | undefined;
};

export type AlertSetup = {
  setupId: string;
  createdAt: string;
  subscription: PushSubscriptionData;
  maskedEndpoint: string;
  pins: string[];
  aurora: number;
  cloud: number;
  vapidPublicKey?: string;
  mode?: "live" | "test";
};

export type StripeConfig = {
  stripeKey: string | undefined;
  mode: "live" | "test" | undefined;
};

type Readiness = StripeConfig & {
  vapid: ResolvedVapid | null;
  ready: boolean;
};

const encoder = new TextEncoder();
const maxBytes = 4096;
const rateLimitPeriodSeconds = 60;
const stripeMinCheckoutExpirySeconds = 30 * 60;
const stripeMaxCheckoutExpirySeconds = 24 * 60 * 60;
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const passEnd = "2027-04-30T23:59:59Z";
const passEndUnix = Math.floor(Date.parse(passEnd) / 1000);
export const prices = { season_pass: 900, monthly_alerts: 500 };

export function setupKey(id: string): string {
  return "setups/" + id + ".json";
}

export function privateJson(data: object, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(data, {
    status,
    headers: extraHeaders ? { ...privateHeaders, ...extraHeaders } : privateHeaders,
  });
}

function sameOrigin(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  if (originHeader && originHeader !== new URL(request.url).origin) return false;
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  return true;
}

async function checkRateLimit(request: Request, limiter: RateLimit | undefined): Promise<Response | null> {
  if (!limiter) return null;
  const clientIp = request.headers.get("cf-connecting-ip")?.trim() || "unknown";
  try {
    const outcome = await limiter.limit({ key: "alerts:" + clientIp });
    if (!outcome.success) {
      return privateJson({ error: "Too many attempts. Wait a minute and try again." }, 429, {
        "Retry-After": String(rateLimitPeriodSeconds),
      });
    }
    return null;
  } catch {
    return privateJson({ error: "Alerts are unavailable right now. Try again shortly." }, 503);
  }
}

export async function readBoundedJson(
  request: Request,
  limiter?: RateLimit,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  if (!sameOrigin(request))
    return { ok: false, response: privateJson({ error: "Requests must come from this site." }, 403) };
  const mediaType = (request.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return { ok: false, response: privateJson({ error: "Send JSON." }, 415) };
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes)
    return { ok: false, response: privateJson({ error: "Request too large." }, 413) };
  const limited = await checkRateLimit(request, limiter);
  if (limited) return { ok: false, response: limited };
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, response: privateJson({ error: "Could not read request." }, 400) };
  }
  if (encoder.encode(raw).byteLength > maxBytes)
    return { ok: false, response: privateJson({ error: "Request too large." }, 413) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, response: privateJson({ error: "Send valid JSON." }, 400) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { ok: false, response: privateJson({ error: "Send a JSON object." }, 400) };
  return { ok: true, data: parsed as Record<string, unknown> };
}

function stripeMode(key: string | undefined): "live" | "test" | undefined {
  const mode = /^(?:sk|rk)_(live|test)_[A-Za-z0-9_-]+$/.exec(key ?? "")?.[1];
  return mode === "live" || mode === "test" ? mode : undefined;
}

export function resolveStripe(env: AlertsEnv): StripeConfig {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (secretKey) {
    const mode = stripeMode(secretKey);
    return mode ? { stripeKey: secretKey, mode } : { stripeKey: undefined, mode: undefined };
  }
  const testKey = env.STRIPE_TEST_SECRET_KEY?.trim();
  if (testKey) {
    return stripeMode(testKey) === "test"
      ? { stripeKey: testKey, mode: "test" }
      : { stripeKey: undefined, mode: undefined };
  }
  return { stripeKey: undefined, mode: undefined };
}

export async function readiness(env: AlertsEnv): Promise<Readiness> {
  const { stripeKey, mode } = resolveStripe(env);
  const vapid = await resolveVapidConfig(env);
  const ready = Boolean(env.SKY && env.STRIPE_WEBHOOK_SECRET && vapid && mode);
  return { stripeKey, mode, vapid, ready };
}

export async function alertsConfig(env: AlertsEnv, head = false): Promise<Response> {
  const state = await readiness(env);
  const body = {
    mode: state.mode ?? "unavailable",
    ready: state.ready,
    vapidPublicKey: state.ready && state.vapid ? state.vapid.config.publicKey : null,
  };
  if (head)
    return new Response(null, { status: 200, headers: { "Content-Type": "application/json", ...privateHeaders } });
  return privateJson(body);
}

export async function parseSetupInput(
  input: Record<string, unknown>,
  allowedOrigins?: readonly string[],
): Promise<{
  subscription: PushSubscriptionData;
  maskedEndpoint: string;
  pins: string[];
  aurora: number;
  cloud: number;
} | null> {
  const rawPins = input["pins"];
  const aurora = input["aurora"];
  const cloud = input["cloud"];
  if (!Array.isArray(rawPins) || rawPins.length < 1 || rawPins.length > 5) return null;
  const pins: string[] = [];
  const seen = new Set<string>();
  for (const item of rawPins) {
    const parsed = parseGridPin(item);
    if (!parsed) return null;
    if (!seen.has(parsed.key)) {
      seen.add(parsed.key);
      pins.push(parsed.key);
    }
  }
  if (pins.length < 1 || pins.length > 5) return null;
  if (typeof aurora !== "number" || !Number.isFinite(aurora) || aurora < 1 || aurora > 100) return null;
  if (typeof cloud !== "number" || !Number.isFinite(cloud) || cloud < 0 || cloud > 25) return null;
  const subscription = await validatePushSubscription(input["subscription"], allowedOrigins);
  if (!subscription) return null;
  return {
    subscription,
    maskedEndpoint: maskPushEndpoint(subscription.endpoint),
    pins,
    aurora,
    cloud,
  };
}

export async function loadValidSetup(
  bucket: R2Bucket,
  setupId: string,
  allowedOrigins?: readonly string[],
): Promise<AlertSetup | null> {
  if (!uuidPattern.test(setupId)) return null;
  const file = await bucket.get(setupKey(setupId));
  if (!file) return null;
  let stored: unknown;
  try {
    stored = await file.json();
  } catch {
    return null;
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const record = stored as Record<string, unknown>;
  const valid = await parseSetupInput(record, allowedOrigins);
  if (!valid) return null;
  const vapidPublicKey = typeof record["vapidPublicKey"] === "string" ? record["vapidPublicKey"] : undefined;
  const mode = record["mode"] === "live" || record["mode"] === "test" ? record["mode"] : undefined;
  return {
    setupId,
    createdAt: typeof record["createdAt"] === "string" ? record["createdAt"] : new Date(Date.now()).toISOString(),
    ...valid,
    ...(vapidPublicKey ? { vapidPublicKey } : {}),
    ...(mode ? { mode } : {}),
  };
}

export async function checkout(req: Request, env: AlertsEnv): Promise<Response> {
  const fail = (error: string, status = 400) => privateJson({ error }, status);
  const parsed = await readBoundedJson(req, env.WAITLIST_LIMITER);
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  if ("channel" in input && input["channel"] !== undefined) return fail("Only browser push alerts are supported.");
  if ("destination" in input && input["destination"] !== undefined)
    return fail("Enable browser alerts before checkout.");
  const plan = input["plan"];
  if (plan !== "season_pass" && plan !== "monthly_alerts") return fail("Choose a plan.");
  const setupId = input["setupId"];
  if (typeof setupId !== "string" || !uuidPattern.test(setupId)) return fail("Enable browser alerts before checkout.");

  const state = await readiness(env);
  if (!state.ready || !state.mode || !state.stripeKey || !state.vapid || !env.SKY)
    return fail("Alerts checkout is unavailable right now. Your settings are still here.", 503);

  const monthly = plan === "monthly_alerts";
  const nowSec = Math.floor(Date.now() / 1000);
  if (!monthly && nowSec + stripeMinCheckoutExpirySeconds >= passEndUnix)
    return fail("Winter season pass sales have closed for this season.");

  let setup: AlertSetup | null;
  try {
    setup = await loadValidSetup(env.SKY, setupId);
  } catch {
    return fail("Could not load your alert setup right now. Try again shortly.", 503);
  }
  if (!setup) return fail("Enable browser alerts again before continuing to checkout.");
  if (setup.vapidPublicKey !== state.vapid.config.publicKey || setup.mode !== state.mode) {
    return privateJson(
      {
        error: "Alert delivery settings changed. Enable browser alerts again before continuing to checkout.",
        code: "setup_stale",
      },
      409,
    );
  }

  const origin = new URL(req.url).origin;
  const body = new URLSearchParams({
    mode: monthly ? "subscription" : "payment",
    success_url: origin + "/checkout/success?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + "/checkout/cancel",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][unit_amount]": String(prices[plan]),
    "line_items[0][price_data][product_data][name]":
      "ClearSky Aurora " + (monthly ? "Dual-Gate Alerts" : "Winter 2026/27 Season Pass"),
    "metadata[plan]": plan,
    "metadata[setup_id]": setupId,
  });
  if (monthly) {
    body.set("line_items[0][price_data][recurring][interval]", "month");
  } else if (passEndUnix - nowSec <= stripeMaxCheckoutExpirySeconds) {
    // Send fixed season-end expires_at only within the final 24h so retries keep identical params.
    body.set("expires_at", String(passEndUnix));
  }
  try {
    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + state.stripeKey,
        "Idempotency-Key": `checkout-${setupId}-${plan}`,
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json<{ url: string; livemode: boolean }>();
      if (data.livemode === (state.mode === "live") && URL.parse(data.url)?.origin === "https://checkout.stripe.com")
        return privateJson({ url: data.url });
    } else {
      await res.body?.cancel().catch(() => {});
    }
  } catch {}
  return fail("Stripe could not open checkout. Try again.", 502);
}
