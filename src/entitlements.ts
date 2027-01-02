import { loadValidSetup, passEnd, prices, privateJson, uuidPattern, type stripeMode } from "./checkout";
import type { PushSubscriptionData } from "./push";

type Mode = ReturnType<typeof stripeMode>;

export type Access = {
  sessionId: string;
  token: string;
  plan: keyof typeof prices;
  livemode: boolean;
  status: "active" | "revoked";
  subscriptionId: string | null;
  paymentIntentId: string | null;
  expiresAt: string | null;
  revokedAt?: string;
  setupId: string;
  channel: "Push";
  maskedEndpoint: string;
  settings: Record<string, string>;
};

export type ActiveAlert = {
  token: string;
  sessionId: string;
  plan: keyof typeof prices;
  livemode: boolean;
  status: "active";
  subscriptionId: string | null;
  paymentIntentId: string | null;
  expiresAt: string | null;
  setupId: string;
  subscription: PushSubscriptionData;
  maskedEndpoint: string;
  pins: string[];
  aurora: number;
  cloud: number;
  createdAt: string;
};

export type AlertState = {
  gone?: boolean;
  goneAt?: string;
  lastSentByPin?: Record<string, number>;
  lastDeliveryStatus?: number;
  lastDeliveryAt?: string;
};

type SubscriptionRef = { sessionId?: string; token?: string; revokedAt?: string };
type PaymentIntentRef = { sessionId?: string; token?: string; refundedAt?: string };

const sessionKey = (id: string) => "entitlements/session-" + id + ".json";
const tokenKey = (id: string) => "entitlements/token-" + id + ".json";
const subKey = (id: string) => "entitlements/sub-" + id + ".json";
const piKey = (id: string) => "entitlements/pi-" + id + ".json";
export const activeAlertKey = (token: string) => "alerts/active/" + token + ".json";
export const alertStateKey = (token: string) => "alerts/state/" + token + ".json";

const sessionPattern = /^cs_[a-zA-Z0-9_]{1,240}$/;
const subPattern = /^sub_[a-zA-Z0-9_]{1,240}$/;
const piPattern = /^pi_[a-zA-Z0-9_]{1,240}$/;
const encoder = new TextEncoder();

async function signed(header: string, raw: string, secret: string): Promise<boolean> {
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
    const pairs = field.slice(3).match(/../g);
    if (!pairs) continue;
    const bytes = Uint8Array.from(pairs, (pair) => parseInt(pair, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, message)) return true;
  }
  return false;
}

async function load<T>(bucket: R2Bucket, key: string): Promise<T | undefined> {
  const file = await bucket.get(key);
  if (!file) return undefined;
  return file.json<T>();
}

// Conditional creates preserve the first link across concurrent deliveries and retries.
async function create(bucket: R2Bucket, key: string, value: unknown): Promise<void> {
  await bucket.put(key, JSON.stringify(value), { onlyIf: new Headers({ "If-None-Match": "*" }) });
}

async function markRevoked(bucket: R2Bucket, access: Access, revokedAt: string): Promise<void> {
  const record = JSON.stringify({ ...access, status: "revoked", revokedAt });
  await bucket.put(sessionKey(access.sessionId), record);
  await bucket.put(tokenKey(access.token), record);
  await bucket.delete(activeAlertKey(access.token));
}

async function revokeSubscription(bucket: R2Bucket, id: string): Promise<void> {
  const key = subKey(id);
  const file = await bucket.get(key);
  const sub = (await file?.json<SubscriptionRef>()) ?? {};
  const revokedAt = sub.revokedAt ?? new Date(Date.now()).toISOString();
  if (!sub.revokedAt) {
    // A tombstone also covers deletions arriving before Checkout.
    const saved = await bucket.put(key, JSON.stringify({ ...sub, revokedAt }), {
      onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
    });
    if (saved === null) throw Error("Subscription changed");
  }
  if (sub.token) await bucket.delete(activeAlertKey(sub.token));
  if (!sub.sessionId) return;
  const access = await load<Access>(bucket, sessionKey(sub.sessionId));
  if (!access) throw Error("Missing session");
  await markRevoked(bucket, access, revokedAt);
}

async function revokePaymentIntent(bucket: R2Bucket, id: string): Promise<boolean> {
  const key = piKey(id);
  const file = await bucket.get(key);
  const pi = (await file?.json<PaymentIntentRef>()) ?? {};
  const refundedAt = pi.refundedAt ?? new Date(Date.now()).toISOString();
  if (!pi.refundedAt) {
    const saved = await bucket.put(key, JSON.stringify({ ...pi, refundedAt }), {
      onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
    });
    if (saved === null) throw Error("Payment intent changed");
  }
  if (pi.token) await bucket.delete(activeAlertKey(pi.token));
  if (!pi.sessionId) return false;
  const access = await load<Access>(bucket, sessionKey(pi.sessionId));
  if (!access) throw Error("Missing session");
  await markRevoked(bucket, access, refundedAt);
  if (access.subscriptionId) await revokeSubscription(bucket, access.subscriptionId);
  return true;
}

async function revokeSession(bucket: R2Bucket, id: string): Promise<void> {
  const access = await load<Access>(bucket, sessionKey(id));
  if (!access) return;
  const revokedAt = access.revokedAt ?? new Date(Date.now()).toISOString();
  await markRevoked(bucket, access, revokedAt);
  if (access.subscriptionId) await revokeSubscription(bucket, access.subscriptionId);
  if (access.paymentIntentId) await revokePaymentIntent(bucket, access.paymentIntentId);
}

type StripeObject = {
  id?: string;
  payment_status?: string;
  amount_total?: number;
  amount?: number;
  amount_refunded?: number;
  refunded?: boolean;
  currency?: string;
  mode?: string;
  status?: string;
  subscription?: string;
  payment_intent?: string;
  metadata?: Record<string, string>;
  livemode?: boolean;
};

async function grant(bucket: R2Bucket, session: StripeObject, live: boolean): Promise<void> {
  const { id, metadata, subscription } = session;
  const plan = metadata?.["plan"];
  const setupId = metadata?.["setup_id"];
  if (
    !id ||
    !sessionPattern.test(id) ||
    !metadata ||
    (plan !== "season_pass" && plan !== "monthly_alerts") ||
    typeof setupId !== "string" ||
    !uuidPattern.test(setupId)
  )
    return;
  const monthly = plan === "monthly_alerts";
  if (
    session.payment_status !== "paid" ||
    session.currency !== "gbp" ||
    session.amount_total !== prices[plan] ||
    session.mode !== (monthly ? "subscription" : "payment") ||
    (monthly && (!subscription || !subPattern.test(subscription)))
  )
    return;
  const setup = await loadValidSetup(bucket, setupId);
  if (!setup) return;

  const subscriptionId = monthly && subscription ? subscription : null;
  const paymentIntentId =
    typeof session.payment_intent === "string" && piPattern.test(session.payment_intent)
      ? session.payment_intent
      : null;

  const record: Access = {
    sessionId: id,
    token: crypto.randomUUID(),
    status: "active",
    plan,
    subscriptionId,
    paymentIntentId,
    livemode: live,
    expiresAt: monthly ? null : passEnd,
    setupId,
    channel: "Push",
    maskedEndpoint: setup.maskedEndpoint,
    settings: { plan, setup_id: setupId },
  };
  await create(bucket, sessionKey(id), record);
  const access = await load<Access>(bucket, sessionKey(id));
  if (!access || access.livemode !== live || access.subscriptionId !== subscriptionId) throw Error("Session mismatch");

  if (subscriptionId) {
    const key = subKey(subscriptionId);
    await create(bucket, key, { sessionId: id, token: access.token });
    const sub = await load<SubscriptionRef>(bucket, key);
    if (sub?.revokedAt) {
      await markRevoked(bucket, access, sub.revokedAt);
      return;
    }
    if (sub?.sessionId !== id) throw Error("Subscription mismatch");
  }

  if (paymentIntentId) {
    const key = piKey(paymentIntentId);
    await create(bucket, key, { sessionId: id, token: access.token });
    const pi = await load<PaymentIntentRef>(bucket, key);
    if (pi?.refundedAt) {
      await markRevoked(bucket, access, pi.refundedAt);
      return;
    }
    if (pi?.sessionId !== id) throw Error("Payment intent mismatch");
  }

  // Never resurrect an already-revoked entitlement on webhook replay.
  if (access.status === "revoked") {
    await bucket.delete(activeAlertKey(access.token));
    return;
  }

  await create(bucket, tokenKey(access.token), access);
  const activeAlert: ActiveAlert = {
    token: access.token,
    sessionId: access.sessionId,
    plan: access.plan,
    livemode: access.livemode,
    status: "active",
    subscriptionId: access.subscriptionId,
    paymentIntentId: access.paymentIntentId,
    expiresAt: access.expiresAt,
    setupId: setup.setupId,
    subscription: setup.subscription,
    maskedEndpoint: setup.maskedEndpoint,
    pins: setup.pins,
    aurora: setup.aurora,
    cloud: setup.cloud,
    createdAt: new Date(Date.now()).toISOString(),
  };
  // Conditional create preserves any later update-push changes across webhook retries.
  await create(bucket, activeAlertKey(access.token), activeAlert);
}

export async function webhook(
  request: Request,
  bucket: R2Bucket | undefined,
  secret: string | undefined,
  mode: Mode,
): Promise<Response> {
  const header = request.headers.get("stripe-signature");
  const invalid = () => new Response("Invalid webhook", { status: 400 });
  if (!header || !secret || !mode || Number(request.headers.get("content-length")) > 1048576) return invalid();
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
    live !== (mode === "live")
  )
    return invalid();
  if (!bucket) return new Response(null, { status: 503 });
  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")
      await grant(bucket, object, live);
    if (event.type === "customer.subscription.deleted" && object.id && subPattern.test(object.id))
      await revokeSubscription(bucket, object.id);
    if (
      event.type === "customer.subscription.updated" &&
      object.id &&
      subPattern.test(object.id) &&
      (object.status === "canceled" || object.status === "unpaid")
    )
      await revokeSubscription(bucket, object.id);
    if (event.type === "charge.refunded") {
      const fullRefund =
        object.refunded === true ||
        (typeof object.amount === "number" &&
          typeof object.amount_refunded === "number" &&
          object.amount > 0 &&
          object.amount_refunded >= object.amount);
      if (fullRefund) {
        let matched = false;
        if (typeof object.payment_intent === "string" && piPattern.test(object.payment_intent))
          matched = await revokePaymentIntent(bucket, object.payment_intent);
        const metaSession = object.metadata?.["session_id"];
        if (!matched && typeof metaSession === "string" && sessionPattern.test(metaSession))
          await revokeSession(bucket, metaSession);
      }
    }
    return Response.json({ received: true });
  } catch {
    return new Response(null, { status: 503 });
  }
}

export type TokenVerification =
  | { ok: true; access: Access; active: ActiveAlert }
  | { ok: false; status: 401 | 403; reason: "unknown" | "revoked" | "expired" | "inactive" };

export async function verifyActiveEntitlement(
  bucket: R2Bucket,
  token: string,
  mode: "live" | "test",
  now = Date.now(),
): Promise<TokenVerification> {
  if (!uuidPattern.test(token)) return { ok: false, status: 401, reason: "unknown" };
  const record = await load<Access>(bucket, tokenKey(token));
  if (!record || record.livemode !== (mode === "live")) return { ok: false, status: 401, reason: "unknown" };
  if (record.status === "revoked") return { ok: false, status: 403, reason: "revoked" };
  if (record.subscriptionId) {
    const sub = await load<SubscriptionRef>(bucket, subKey(record.subscriptionId));
    if (sub?.revokedAt) return { ok: false, status: 403, reason: "revoked" };
  }
  if (record.paymentIntentId) {
    const pi = await load<PaymentIntentRef>(bucket, piKey(record.paymentIntentId));
    if (pi?.refundedAt) return { ok: false, status: 403, reason: "revoked" };
  }
  if (record.expiresAt && now >= Date.parse(record.expiresAt) + 1000)
    return { ok: false, status: 403, reason: "expired" };
  const active = await load<ActiveAlert>(bucket, activeAlertKey(token));
  if (!active || active.status !== "active") return { ok: false, status: 403, reason: "inactive" };
  return { ok: true, access: record, active };
}

export async function updateEntitlementEndpoint(
  bucket: R2Bucket,
  access: Access,
  maskedEndpoint: string,
): Promise<void> {
  const updated = JSON.stringify({ ...access, maskedEndpoint });
  await bucket.put(tokenKey(access.token), updated);
  await bucket.put(sessionKey(access.sessionId), updated);
}

export async function isAlertStillEntitled(
  bucket: R2Bucket,
  alert: ActiveAlert,
  mode: Mode,
  now: number,
): Promise<"active" | "delete" | "skip"> {
  if (mode && alert.livemode !== (mode === "live")) return "skip";
  if (alert.expiresAt && now >= Date.parse(alert.expiresAt) + 1000) return "delete";
  const record = await load<Access>(bucket, tokenKey(alert.token));
  if (!record || record.status !== "active") return "delete";
  if (mode && record.livemode !== (mode === "live")) return "skip";
  if (record.expiresAt && now >= Date.parse(record.expiresAt) + 1000) return "delete";
  if (alert.subscriptionId) {
    const sub = await load<SubscriptionRef>(bucket, subKey(alert.subscriptionId));
    if (sub?.revokedAt) return "delete";
  }
  if (alert.paymentIntentId) {
    const pi = await load<PaymentIntentRef>(bucket, piKey(alert.paymentIntentId));
    if (pi?.refundedAt) return "delete";
  }
  return "active";
}

export async function entitlement(
  params: URLSearchParams,
  bucket: R2Bucket | undefined,
  mode: Mode,
): Promise<Response> {
  const id = params.get("session_id"),
    token = params.get("token");
  if (id === null ? !token || !uuidPattern.test(token) : token !== null || !sessionPattern.test(id))
    return privateJson({ status: "invalid" }, 400);
  if (!bucket || !mode) return privateJson({ status: "unavailable" }, 503);
  try {
    const record = await load<Access>(bucket, id ? sessionKey(id) : tokenKey(token!));
    if (!record || record.livemode !== (mode === "live"))
      return privateJson({ status: id ? "pending" : "unknown" }, 404);
    if (record.subscriptionId) {
      const sub = await load<SubscriptionRef>(bucket, subKey(record.subscriptionId));
      if (sub?.revokedAt) return privateJson({ status: "revoked", active: false });
      if (sub?.sessionId !== record.sessionId) return privateJson({ status: "pending" }, 503);
    }
    if (record.paymentIntentId) {
      const pi = await load<PaymentIntentRef>(bucket, piKey(record.paymentIntentId));
      if (pi?.refundedAt) return privateJson({ status: "revoked", active: false });
    }
    const expired = Boolean(record.expiresAt && Date.now() >= Date.parse(record.expiresAt) + 1000);
    const status = expired ? "expired" : record.status;
    if (id && status === "active") {
      const [hasToken, hasActive] = await Promise.all([
        bucket.head(tokenKey(record.token)),
        bucket.head(activeAlertKey(record.token)),
      ]);
      if (!hasToken || !hasActive) return privateJson({ status: "pending" }, 503);
    }
    if (status !== "active") {
      return privateJson({
        status,
        active: false,
        plan: record.plan,
        expiresAt: record.expiresAt,
      });
    }
    const [activeAlert, alertState] = await Promise.all([
      load<ActiveAlert>(bucket, activeAlertKey(record.token)),
      load<AlertState>(bucket, alertStateKey(record.token)),
    ]);
    return privateJson({
      status,
      active: true,
      plan: record.plan,
      expiresAt: record.expiresAt,
      token: record.token,
      channel: "Push",
      maskedEndpoint: activeAlert?.maskedEndpoint ?? record.maskedEndpoint,
      pushGone: Boolean(alertState?.gone),
    });
  } catch {
    return privateJson({ status: "unavailable" }, 503);
  }
}
