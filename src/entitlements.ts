import { loadValidSetup, passEnd, prices, privateJson, resolveStripe, uuidPattern, type AlertsEnv } from "./checkout";
import type { PushSubscriptionData } from "./push";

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
  subscriptionVersion?: string | number;
  maskedEndpoint: string;
  pins: string[];
  aurora: number;
  cloud: number;
  createdAt: string;
  updatedAt?: string;
};

export type AlertState = {
  gone?: boolean;
  goneAt?: string;
  goneVersion?: string | number;
  lastSentByPin?: Record<string, number>;
  lastDeliveryStatus?: number;
  lastDeliveryAt?: string;
};

type SubscriptionRef = { sessionId?: string; token?: string; revokedAt?: string };
type PaymentRef = { sessionId?: string; token?: string; subscriptionId?: string; refundedAt?: string };

const sessionKey = (id: string) => "entitlements/session-" + id + ".json";
const tokenKey = (id: string) => "entitlements/token-" + id + ".json";
const subKey = (id: string) => "entitlements/sub-" + id + ".json";
const piKey = (id: string) => "entitlements/pi-" + id + ".json";
const chKey = (id: string) => "entitlements/ch-" + id + ".json";
const inKey = (id: string) => "entitlements/in-" + id + ".json";
const refundReconcileKey = (eventId: string) => "reconcile/refund/" + eventId + ".json";
const lateSeasonReconcileKey = (eventId: string) => "reconcile/late-season/" + eventId + ".json";
export const activeAlertKey = (token: string) => "alerts/active/" + token + ".json";
export const alertStateKey = (token: string) => "alerts/state/" + token + ".json";

const sessionPattern = /^cs_[a-zA-Z0-9_]{1,240}$/;
const subPattern = /^sub_[a-zA-Z0-9_]{1,240}$/;
const piPattern = /^pi_[a-zA-Z0-9_]{1,240}$/;
const chPattern = /^ch_[a-zA-Z0-9_]{1,240}$/;
const inPattern = /^in_[a-zA-Z0-9_]{1,240}$/;
const eventIdPattern = /^evt_[a-zA-Z0-9_]{1,240}$/;
const encoder = new TextEncoder();

export function subscriptionVersionOf(alert: Pick<ActiveAlert, "subscriptionVersion">): string {
  return alert.subscriptionVersion !== undefined ? String(alert.subscriptionVersion) : "1";
}

export function isSubscriptionGone(state: AlertState, alert: Pick<ActiveAlert, "subscriptionVersion">): boolean {
  if (!state.gone) return false;
  return state.goneVersion === undefined || String(state.goneVersion) === subscriptionVersionOf(alert);
}

async function webhookCorrelationId(
  event: { id?: unknown; type: string },
  objectId: string | undefined,
): Promise<string> {
  if (typeof event.id === "string" && eventIdPattern.test(event.id)) return event.id;
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${event.type}:${objectId ?? ""}`));
  const hex = [...new Uint8Array(digest).subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return "evt_hash_" + hex;
}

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

async function mergePaymentRef(bucket: R2Bucket, key: string, patch: Partial<PaymentRef>): Promise<PaymentRef> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const file = await bucket.get(key);
    const existing = (await file?.json<PaymentRef>()) ?? {};
    const next: PaymentRef = {
      ...existing,
      ...(patch.sessionId && !existing.sessionId ? { sessionId: patch.sessionId } : {}),
      ...(patch.token && !existing.token ? { token: patch.token } : {}),
      ...(patch.subscriptionId && !existing.subscriptionId ? { subscriptionId: patch.subscriptionId } : {}),
      ...(patch.refundedAt && !existing.refundedAt ? { refundedAt: patch.refundedAt } : {}),
    };
    const unchanged =
      next.sessionId === existing.sessionId &&
      next.token === existing.token &&
      next.subscriptionId === existing.subscriptionId &&
      next.refundedAt === existing.refundedAt;
    if (file && unchanged) return existing;
    const saved = await bucket.put(key, JSON.stringify(next), {
      onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
    });
    if (saved !== null) return next;
  }
  throw Error("Payment reference changed");
}

async function markRevoked(bucket: R2Bucket, access: Access, revokedAt: string): Promise<void> {
  const record = JSON.stringify({ ...access, status: "revoked", revokedAt });
  await bucket.put(sessionKey(access.sessionId), record);
  await bucket.put(tokenKey(access.token), record);
  await bucket.delete(activeAlertKey(access.token));
}

async function revokeSubscription(bucket: R2Bucket, id: string, revokedAtOverride?: string): Promise<void> {
  const key = subKey(id);
  const file = await bucket.get(key);
  const sub = (await file?.json<SubscriptionRef>()) ?? {};
  const revokedAt = sub.revokedAt ?? revokedAtOverride ?? new Date(Date.now()).toISOString();
  if (!sub.revokedAt) {
    // A tombstone also covers deletions and refunds arriving before Checkout.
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

async function applyPaymentRefRevocation(bucket: R2Bucket, ref: PaymentRef, refundedAt: string): Promise<boolean> {
  let matched = false;
  if (ref.token) await bucket.delete(activeAlertKey(ref.token));
  if (ref.sessionId) {
    const access = await load<Access>(bucket, sessionKey(ref.sessionId));
    if (!access) throw Error("Missing session");
    await markRevoked(bucket, access, refundedAt);
    if (access.subscriptionId) await revokeSubscription(bucket, access.subscriptionId, refundedAt);
    matched = true;
  }
  if (ref.subscriptionId) {
    await revokeSubscription(bucket, ref.subscriptionId, refundedAt);
    matched = true;
  }
  return matched;
}

async function revokeSession(bucket: R2Bucket, id: string, revokedAtOverride?: string): Promise<boolean> {
  const access = await load<Access>(bucket, sessionKey(id));
  if (!access) return false;
  const revokedAt = access.revokedAt ?? revokedAtOverride ?? new Date(Date.now()).toISOString();
  await markRevoked(bucket, access, revokedAt);
  if (access.subscriptionId) await revokeSubscription(bucket, access.subscriptionId, revokedAt);
  if (access.paymentIntentId) await mergePaymentRef(bucket, piKey(access.paymentIntentId), { refundedAt: revokedAt });
  return true;
}

type StripeInvoicePayment = {
  payment?: { payment_intent?: string | { id?: string }; charge?: string | { id?: string } };
  invoice?: string | { id?: string };
};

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
  subscription?: string | { id?: string };
  payment_intent?: string | { id?: string };
  charge?: string | { id?: string };
  invoice?: string | { id?: string };
  parent?: { subscription_details?: { subscription?: string | { id?: string } } };
  payments?: { data?: StripeInvoicePayment[] };
  metadata?: Record<string, string>;
  livemode?: boolean;
};

function stripeId(value: string | { id?: string } | undefined, pattern: RegExp): string | null {
  const raw = typeof value === "string" ? value : typeof value?.id === "string" ? value.id : null;
  return raw && pattern.test(raw) ? raw : null;
}

function extractInvoiceSubscription(invoice: StripeObject): string | null {
  return (
    stripeId(invoice.subscription, subPattern) ??
    stripeId(invoice.parent?.subscription_details?.subscription, subPattern)
  );
}

async function stripeGetJson<T>(path: string, stripeKey: string): Promise<T | null> {
  const res = await fetch("https://api.stripe.com" + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + stripeKey },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error("Stripe lookup failed: " + res.status);
  }
  return res.json<T>();
}

async function lookupInvoiceIdByPaymentIntent(stripeKey: string, piId: string): Promise<string | null> {
  const list = await stripeGetJson<{ data?: StripeInvoicePayment[] }>(
    `/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(piId)}&limit=1`,
    stripeKey,
  );
  return stripeId(list?.data?.[0]?.invoice, inPattern);
}

async function indexInvoicePayment(bucket: R2Bucket, invoice: StripeObject): Promise<void> {
  const invoiceId = stripeId(invoice.id, inPattern);
  const subscriptionId = extractInvoiceSubscription(invoice);
  if (!subscriptionId) return;
  const piIds = new Set<string>();
  const chIds = new Set<string>();
  const directPi = stripeId(invoice.payment_intent, piPattern);
  if (directPi) piIds.add(directPi);
  const directCh = stripeId(invoice.charge, chPattern);
  if (directCh) chIds.add(directCh);
  for (const item of invoice.payments?.data ?? []) {
    const itemPi = stripeId(item.payment?.payment_intent, piPattern);
    if (itemPi) piIds.add(itemPi);
    const itemCh = stripeId(item.payment?.charge, chPattern);
    if (itemCh) chIds.add(itemCh);
  }

  let earlyRefundAt: string | undefined;
  if (invoiceId) {
    const invRef = await mergePaymentRef(bucket, inKey(invoiceId), { subscriptionId });
    earlyRefundAt ??= invRef.refundedAt;
  }
  for (const piId of piIds) {
    const piRef = await mergePaymentRef(bucket, piKey(piId), { subscriptionId });
    earlyRefundAt ??= piRef.refundedAt;
  }
  for (const chId of chIds) {
    const chRef = await mergePaymentRef(bucket, chKey(chId), { subscriptionId });
    earlyRefundAt ??= chRef.refundedAt;
  }
  if (earlyRefundAt) await revokeSubscription(bucket, subscriptionId, earlyRefundAt);
}

async function handleFullRefund(
  bucket: R2Bucket,
  charge: StripeObject,
  stripeKey: string | undefined,
  eventId: string,
  live: boolean,
): Promise<void> {
  const refundedAt = new Date(Date.now()).toISOString();
  let piId = stripeId(charge.payment_intent, piPattern);
  const chId = stripeId(charge.id, chPattern);
  let resolvedInvoiceId = stripeId(charge.invoice, inPattern);

  let matched = false;
  if (piId) {
    const piRef = await mergePaymentRef(bucket, piKey(piId), { refundedAt });
    if (await applyPaymentRefRevocation(bucket, piRef, piRef.refundedAt ?? refundedAt)) matched = true;
  }
  if (chId) {
    const chRef = await mergePaymentRef(bucket, chKey(chId), { refundedAt });
    if (await applyPaymentRefRevocation(bucket, chRef, chRef.refundedAt ?? refundedAt)) matched = true;
  }
  if (resolvedInvoiceId) {
    const invRef = await mergePaymentRef(bucket, inKey(resolvedInvoiceId), { refundedAt });
    if (await applyPaymentRefRevocation(bucket, invRef, invRef.refundedAt ?? refundedAt)) matched = true;
  }

  const metaSub = stripeId(charge.metadata?.["subscription_id"], subPattern);
  if (metaSub) {
    await revokeSubscription(bucket, metaSub, refundedAt);
    matched = true;
  }
  const metaSession = stripeId(charge.metadata?.["session_id"], sessionPattern);
  if (!matched && metaSession) {
    if (await revokeSession(bucket, metaSession, refundedAt)) matched = true;
  }

  if (!matched && stripeKey && (resolvedInvoiceId || piId || chId)) {
    if (!resolvedInvoiceId && piId) {
      resolvedInvoiceId = await lookupInvoiceIdByPaymentIntent(stripeKey, piId);
    }
    if (!resolvedInvoiceId && chId) {
      const chargeDetail = await stripeGetJson<StripeObject>(`/v1/charges/${encodeURIComponent(chId)}`, stripeKey);
      if (chargeDetail) {
        resolvedInvoiceId = stripeId(chargeDetail.invoice, inPattern);
        const detailSub = stripeId(chargeDetail.metadata?.["subscription_id"], subPattern);
        if (detailSub) {
          await revokeSubscription(bucket, detailSub, refundedAt);
          matched = true;
        }
        const detailSession = stripeId(chargeDetail.metadata?.["session_id"], sessionPattern);
        if (!matched && detailSession) {
          if (await revokeSession(bucket, detailSession, refundedAt)) matched = true;
        }
        const detailPi = stripeId(chargeDetail.payment_intent, piPattern);
        if (!matched && detailPi && detailPi !== piId) {
          piId = detailPi;
          const piRef = await mergePaymentRef(bucket, piKey(detailPi), { refundedAt });
          if (await applyPaymentRefRevocation(bucket, piRef, piRef.refundedAt ?? refundedAt)) matched = true;
          if (!matched && !resolvedInvoiceId) {
            resolvedInvoiceId = await lookupInvoiceIdByPaymentIntent(stripeKey, detailPi);
          }
        }
      }
    }

    // Check local R2 invoice mapping first so an invoice-detail 404 cannot skip revocation.
    if (!matched && resolvedInvoiceId) {
      const localInvRef = await mergePaymentRef(bucket, inKey(resolvedInvoiceId), { refundedAt });
      if (await applyPaymentRefRevocation(bucket, localInvRef, localInvRef.refundedAt ?? refundedAt)) {
        const linkPatch: Partial<PaymentRef> = {
          refundedAt,
          ...(localInvRef.subscriptionId ? { subscriptionId: localInvRef.subscriptionId } : {}),
          ...(localInvRef.sessionId ? { sessionId: localInvRef.sessionId } : {}),
          ...(localInvRef.token ? { token: localInvRef.token } : {}),
        };
        if (piId) await mergePaymentRef(bucket, piKey(piId), linkPatch);
        if (chId) await mergePaymentRef(bucket, chKey(chId), linkPatch);
        matched = true;
      }
    }

    if (!matched && resolvedInvoiceId) {
      const invoice = await stripeGetJson<StripeObject>(
        `/v1/invoices/${encodeURIComponent(resolvedInvoiceId)}`,
        stripeKey,
      );
      const subscriptionId = invoice ? extractInvoiceSubscription(invoice) : null;
      if (subscriptionId) {
        await mergePaymentRef(bucket, inKey(resolvedInvoiceId), { subscriptionId, refundedAt });
        if (piId) await mergePaymentRef(bucket, piKey(piId), { subscriptionId, refundedAt });
        if (chId) await mergePaymentRef(bucket, chKey(chId), { subscriptionId, refundedAt });
        await revokeSubscription(bucket, subscriptionId, refundedAt);
        matched = true;
      }
    }
  }

  if (!matched) {
    await create(bucket, refundReconcileKey(eventId), {
      eventId,
      livemode: live,
      recordedAt: refundedAt,
      chargeId: chId,
      paymentIntentId: piId,
      invoiceId: resolvedInvoiceId,
    });
    console.warn(
      JSON.stringify({
        event: "stripe.webhook.unresolved_refund",
        eventId,
        livemode: live,
      }),
    );
    throw new Error("Unresolved full refund");
  }
}

async function grant(bucket: R2Bucket, session: StripeObject, live: boolean, eventId: string): Promise<void> {
  const { id, metadata } = session;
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
  const subscriptionId = monthly ? stripeId(session.subscription, subPattern) : null;
  if (
    session.payment_status !== "paid" ||
    session.currency !== "gbp" ||
    session.amount_total !== prices[plan] ||
    session.mode !== (monthly ? "subscription" : "payment") ||
    (monthly && !subscriptionId)
  )
    return;
  const setup = await loadValidSetup(bucket, setupId);
  if (!setup) {
    console.warn(
      JSON.stringify({
        event: "stripe.webhook.missing_setup",
        eventId,
        plan,
        livemode: live,
      }),
    );
    throw new Error("Missing alert setup");
  }

  const paymentIntentId = stripeId(session.payment_intent, piPattern);
  const invoiceId = stripeId(session.invoice, inPattern);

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
    const pi = await mergePaymentRef(bucket, piKey(paymentIntentId), {
      sessionId: id,
      token: access.token,
      ...(subscriptionId ? { subscriptionId } : {}),
    });
    if (pi.refundedAt) {
      await markRevoked(bucket, access, pi.refundedAt);
      if (subscriptionId) await revokeSubscription(bucket, subscriptionId, pi.refundedAt);
      return;
    }
    if (pi.sessionId !== id) throw Error("Payment intent mismatch");
  }

  if (invoiceId) {
    const inv = await mergePaymentRef(bucket, inKey(invoiceId), {
      sessionId: id,
      token: access.token,
      ...(subscriptionId ? { subscriptionId } : {}),
    });
    if (inv.refundedAt) {
      await markRevoked(bucket, access, inv.refundedAt);
      if (subscriptionId) await revokeSubscription(bucket, subscriptionId, inv.refundedAt);
      return;
    }
  }

  // Never resurrect an already-revoked entitlement on webhook replay.
  if (access.status === "revoked") {
    await bucket.delete(activeAlertKey(access.token));
    return;
  }

  await create(bucket, tokenKey(access.token), access);

  // Late-completed winter season passes persist a reconciliation record without activating push delivery.
  if (!monthly && Date.now() >= Date.parse(passEnd) + 1000) {
    await create(bucket, lateSeasonReconcileKey(eventId), {
      eventId,
      plan,
      livemode: live,
      recordedAt: new Date(Date.now()).toISOString(),
      expiresAt: passEnd,
      token: access.token,
      paymentIntentId: access.paymentIntentId,
    });
    console.warn(
      JSON.stringify({
        event: "stripe.webhook.late_season_pass",
        eventId,
        livemode: live,
      }),
    );
    await bucket.delete(activeAlertKey(access.token));
    return;
  }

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
    subscriptionVersion: crypto.randomUUID(),
    maskedEndpoint: setup.maskedEndpoint,
    pins: setup.pins,
    aurora: setup.aurora,
    cloud: setup.cloud,
    createdAt: new Date(Date.now()).toISOString(),
  };
  // Conditional create preserves any later update-push changes across webhook retries.
  await create(bucket, activeAlertKey(access.token), activeAlert);
}

export async function webhook(request: Request, env: AlertsEnv): Promise<Response> {
  const { stripeKey, mode } = resolveStripe(env);
  const secret = env.STRIPE_WEBHOOK_SECRET;
  const bucket = env.SKY;
  const header = request.headers.get("stripe-signature");
  const invalid = () => new Response("Invalid webhook", { status: 400 });
  if (!header || !secret || !mode || Number(request.headers.get("content-length")) > 1048576) return invalid();
  const raw = await request.text();
  if (raw.length > 1048576 || !(await signed(header, raw, secret))) return invalid();
  let event: { id?: string; type: string; livemode?: boolean; data: { object: StripeObject } };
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
  const eventId = await webhookCorrelationId(event, typeof object.id === "string" ? object.id : undefined);
  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")
      await grant(bucket, object, live, eventId);
    if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded")
      await indexInvoicePayment(bucket, object);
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
      if (fullRefund) await handleFullRefund(bucket, object, stripeKey, eventId, live);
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
    const pi = await load<PaymentRef>(bucket, piKey(record.paymentIntentId));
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
  mode: "live" | "test",
  now: number,
): Promise<"active" | "delete" | "skip"> {
  if (alert.livemode !== (mode === "live")) return "skip";
  if (alert.expiresAt && now >= Date.parse(alert.expiresAt) + 1000) return "delete";
  const record = await load<Access>(bucket, tokenKey(alert.token));
  if (!record || record.status !== "active") return "delete";
  if (record.livemode !== (mode === "live")) return "skip";
  if (record.expiresAt && now >= Date.parse(record.expiresAt) + 1000) return "delete";
  if (alert.subscriptionId) {
    const sub = await load<SubscriptionRef>(bucket, subKey(alert.subscriptionId));
    if (sub?.revokedAt) return "delete";
  }
  if (alert.paymentIntentId) {
    const pi = await load<PaymentRef>(bucket, piKey(alert.paymentIntentId));
    if (pi?.refundedAt) return "delete";
  }
  return "active";
}

export async function entitlement(params: URLSearchParams, env: AlertsEnv): Promise<Response> {
  const bucket = env.SKY;
  const { mode } = resolveStripe(env);
  const id = params.get("session_id"),
    token = params.get("token");
  if (id === null ? !token || !uuidPattern.test(token) : token !== null || !sessionPattern.test(id))
    return privateJson({ status: "invalid" }, 400);
  if (!bucket || !mode) return privateJson({ status: "unavailable" }, 503);
  try {
    const record = await load<Access>(bucket, id ? sessionKey(id) : tokenKey(token!));
    if (!record || record.livemode !== (mode === "live"))
      return privateJson({ status: id ? "pending" : "unknown" }, 404);
    const recordMode = record.livemode ? "live" : "test";
    if (record.subscriptionId) {
      const sub = await load<SubscriptionRef>(bucket, subKey(record.subscriptionId));
      if (sub?.revokedAt) return privateJson({ status: "revoked", active: false, mode: recordMode });
      if (sub?.sessionId !== record.sessionId) return privateJson({ status: "pending" }, 503);
    }
    if (record.paymentIntentId) {
      const pi = await load<PaymentRef>(bucket, piKey(record.paymentIntentId));
      if (pi?.refundedAt) return privateJson({ status: "revoked", active: false, mode: recordMode });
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
        mode: recordMode,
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
      mode: recordMode,
      plan: record.plan,
      expiresAt: record.expiresAt,
      token: record.token,
      channel: "Push",
      maskedEndpoint: activeAlert?.maskedEndpoint ?? record.maskedEndpoint,
      pushGone: Boolean(activeAlert && alertState && isSubscriptionGone(alertState, activeAlert)),
    });
  } catch {
    return privateJson({ status: "unavailable" }, 503);
  }
}
