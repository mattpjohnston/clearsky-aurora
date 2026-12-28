import { passEnd, prices, type stripeMode } from "./checkout";

type Mode = ReturnType<typeof stripeMode>;
type Access = {
  sessionId: string;
  token: string;
  plan: keyof typeof prices;
  livemode: boolean;
  status: "active" | "revoked";
  subscriptionId: string | null;
  expiresAt: string | null;
  revokedAt?: string;
  settings: Record<string, string>;
};
type Subscription = { sessionId?: string; token?: string; revokedAt?: string };
const sessionKey = (id: string) => "entitlements/session-" + id + ".json";
const tokenKey = (id: string) => "entitlements/token-" + id + ".json";
const subKey = (id: string) => "entitlements/sub-" + id + ".json";
const sessionPattern = /^cs_[a-zA-Z0-9_]{1,240}$/;
const subPattern = /^sub_[a-zA-Z0-9_]{1,240}$/;
const encoder = new TextEncoder();

async function signed(header: string, raw: string, secret: string) {
  const fields = header.split(",").map((field) => field.trim());
  const timestamp = fields.find((field) => field.startsWith("t="))?.slice(2);
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
    return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "verify",
  ]);
  const message = encoder.encode(timestamp + "." + raw);
  for (const field of fields) {
    if (!/^v1=[a-f0-9]{64}$/i.test(field)) continue;
    const bytes = Uint8Array.from(field.slice(3).match(/../g)!, (pair) => parseInt(pair, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, message)) return true;
  }
  return false;
}

async function load<T>(bucket: R2Bucket, key: string) {
  const file = await bucket.get(key);
  return file?.json<T>();
}

// Conditional creates preserve the first link across concurrent deliveries and retries.
async function create(bucket: R2Bucket, key: string, value: unknown) {
  await bucket.put(key, JSON.stringify(value), { onlyIf: new Headers({ "If-None-Match": "*" }) });
}
async function revoke(bucket: R2Bucket, id: string) {
  const key = subKey(id);
  const file = await bucket.get(key);
  const sub = (await file?.json<Subscription>()) ?? {};
  const revokedAt = sub.revokedAt ?? new Date().toISOString();
  if (!sub.revokedAt) {
    // A tombstone also covers deletions arriving before Checkout.
    const saved = await bucket.put(key, JSON.stringify({ ...sub, revokedAt }), {
      onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
    });
    if (saved === null) throw Error("Subscription changed");
  }
  if (!sub.sessionId) return;
  const access = await load<Access>(bucket, sessionKey(sub.sessionId));
  if (!access) throw Error("Missing session");
  const record = JSON.stringify({ ...access, status: "revoked", revokedAt });
  await bucket.put(sessionKey(access.sessionId), record);
  await bucket.put(tokenKey(access.token), record);
}

type StripeObject = {
  id?: string;
  payment_status?: string;
  amount_total?: number;
  currency?: string;
  mode?: string;
  subscription?: string;
  metadata?: Record<string, string>;
  livemode?: boolean;
};
async function grant(bucket: R2Bucket, session: StripeObject, live: boolean) {
  const { id, metadata, subscription } = session;
  const plan = metadata?.["plan"];
  if (!id || !sessionPattern.test(id) || !metadata || (plan !== "season_pass" && plan !== "monthly_alerts")) return;
  const monthly = plan === "monthly_alerts";
  if (
    session.payment_status !== "paid" ||
    session.currency !== "gbp" ||
    session.amount_total !== prices[plan] ||
    session.mode !== (monthly ? "subscription" : "payment") ||
    (monthly && (!subscription || !subPattern.test(subscription)))
  )
    return;
  const subscriptionId = monthly ? subscription! : null;
  const record: Access = {
    sessionId: id,
    token: crypto.randomUUID(),
    status: "active",
    plan,
    subscriptionId,
    livemode: live,
    expiresAt: monthly ? null : passEnd,
    settings: metadata,
  };
  await create(bucket, sessionKey(id), record);
  const access = await load<Access>(bucket, sessionKey(id));
  if (!access || access.livemode !== live || access.subscriptionId !== subscriptionId) throw Error("Session mismatch");
  if (subscriptionId) {
    const key = subKey(subscriptionId);
    await create(bucket, key, { sessionId: id, token: access.token });
    const sub = await load<Subscription>(bucket, key);
    if (sub?.revokedAt) {
      const revoked = JSON.stringify({ ...access, status: "revoked", revokedAt: sub.revokedAt });
      await bucket.put(sessionKey(id), revoked);
      await bucket.put(tokenKey(access.token), revoked);
      return;
    }
    if (sub?.sessionId !== id) throw Error("Subscription mismatch");
  }
  await create(bucket, tokenKey(access.token), access);
}

export async function webhook(request: Request, bucket: R2Bucket | undefined, secret: string | undefined, mode: Mode) {
  const header = request.headers.get("stripe-signature");
  const invalid = () => new Response("Invalid webhook", { status: 400 });
  if (!header || !secret || Number(request.headers.get("content-length")) > 1048576) return invalid();
  const raw = await request.text();
  if (raw.length > 1048576 || !(await signed(header, raw, secret))) return invalid();
  let event: { type: string; livemode?: boolean; data: { object: StripeObject } };
  try {
    event = JSON.parse(raw);
  } catch {
    return invalid();
  }
  const object = event?.data?.object;
  if (!object || typeof event.type !== "string") return invalid();
  const live = event.livemode ?? object.livemode;
  if (
    typeof live !== "boolean" ||
    (object.livemode !== undefined && object.livemode !== live) ||
    (mode && live !== (mode === "live"))
  )
    return invalid();
  if (!bucket) return new Response(null, { status: 503 });
  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")
      await grant(bucket, object, live);
    if (event.type === "customer.subscription.deleted" && object.id && subPattern.test(object.id))
      await revoke(bucket, object.id);
    return Response.json({ received: true });
  } catch {
    return new Response(null, { status: 503 });
  }
}

export async function entitlement(params: URLSearchParams, bucket: R2Bucket | undefined, mode: Mode) {
  const reply = (data: object, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
  const id = params.get("session_id"),
    token = params.get("token");
  if (
    id === null
      ? !token || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(token)
      : token !== null || !sessionPattern.test(id)
  )
    return reply({ status: "invalid" }, 400);
  if (!bucket) return reply({ status: "unavailable" }, 503);
  try {
    const record = await load<Access>(bucket, id ? sessionKey(id) : tokenKey(token!));
    if (!record || (mode && record.livemode !== (mode === "live")))
      return reply({ status: id ? "pending" : "unknown" }, 404);
    if (record.subscriptionId) {
      const sub = await load<Subscription>(bucket, subKey(record.subscriptionId));
      if (sub?.revokedAt) return reply({ status: "revoked", active: false });
      if (sub?.sessionId !== record.sessionId) return reply({ status: "pending" }, 503);
    }
    if (id && !(await bucket.head(tokenKey(record.token)))) return reply({ status: "pending" }, 503);
    const expired = record.expiresAt && Date.now() >= Date.parse(record.expiresAt) + 1000;
    const status = expired ? "expired" : record.status;
    return reply({
      status,
      active: status === "active",
      plan: record.plan,
      expiresAt: record.expiresAt,
      ...(status === "active" && { token: record.token }),
    });
  } catch {
    return reply({ status: "unavailable" }, 503);
  }
}
