import {
  parseSetupInput,
  privateJson,
  readBoundedJson,
  setupKey,
  stripeMode,
  uuidPattern,
  type AlertsEnv,
  type AlertSetup,
} from "./checkout";
import {
  activeAlertKey,
  alertStateKey,
  isAlertStillEntitled,
  updateEntitlementEndpoint,
  verifyActiveEntitlement,
  type ActiveAlert,
  type AlertState,
} from "./entitlements";
import {
  maskPushEndpoint,
  resolveVapidConfig,
  sendWebPush,
  validatePushSubscription,
  type ResolvedVapid,
} from "./push";
import type { Snapshot } from "./sky";
import { parseGridPin } from "./web/destination.js";
import { locations } from "./web/locations.js";
import { read, sun } from "./web/sky.js";

const cooldownMs = 6 * 3600 * 1000;
const defaultConcurrency = 8;

function pinDisplay(lat: number, lon: number): { label: string; url: string } {
  const match = locations.find((p) => Math.abs(p.lat - lat) < 0.02 && Math.abs(p.lon - lon) < 0.02);
  if (match) return { label: match.name, url: "/?spot=" + match.slug };
  return { label: `${lat.toFixed(2)}, ${lon.toFixed(2)}`, url: "/" };
}

export async function registerPush(
  request: Request,
  bucket: R2Bucket | undefined,
  limiter?: RateLimit,
): Promise<Response> {
  const parsed = await readBoundedJson(request, limiter);
  if (!parsed.ok) return parsed.response;
  const setupInput = await parseSetupInput(parsed.data);
  if (!setupInput)
    return privateJson({ error: "Check your browser push subscription, UK/Nordics pins and alert thresholds." }, 400);
  if (!bucket) return privateJson({ error: "Alert setup is unavailable right now. Try again shortly." }, 503);

  const setupId = crypto.randomUUID();
  const record: AlertSetup = {
    setupId,
    createdAt: new Date(Date.now()).toISOString(),
    ...setupInput,
  };
  try {
    await bucket.put(setupKey(setupId), JSON.stringify(record), {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      httpMetadata: { contentType: "application/json" },
    });
    return privateJson({ setupId, maskedEndpoint: record.maskedEndpoint });
  } catch {
    return privateJson({ error: "Could not save your alert setup right now. Try again shortly." }, 503);
  }
}

export async function sendTestAlert(
  request: Request,
  env: AlertsEnv,
  options?: { fetcher?: typeof fetch; allowedOrigins?: readonly string[]; now?: number },
): Promise<Response> {
  const parsed = await readBoundedJson(request, env.WAITLIST_LIMITER);
  if (!parsed.ok) return parsed.response;
  const token = parsed.data["token"];
  if (typeof token !== "string" || !uuidPattern.test(token))
    return privateJson({ error: "Provide a valid access token." }, 400);

  const mode = stripeMode(env.STRIPE_SECRET_KEY || env.STRIPE_TEST_SECRET_KEY);
  const vapid = await resolveVapidConfig(env);
  if (!env.SKY || !mode || !vapid)
    return privateJson({ error: "Alert delivery is unavailable right now. Try again shortly." }, 503);

  const now = options?.now ?? Date.now();
  let check;
  try {
    check = await verifyActiveEntitlement(env.SKY, token, mode, now);
  } catch {
    return privateJson({ error: "Could not verify your access right now. Try again shortly." }, 503);
  }
  if (!check.ok) {
    const messages = {
      unknown: "Invalid or unpaid access token.",
      revoked: "This alert plan is no longer active.",
      expired: "Your winter pass has expired.",
      inactive: "This alert plan is not active.",
    };
    return privateJson({ error: messages[check.reason] }, check.status);
  }

  const stateObj = await env.SKY.get(alertStateKey(token)).catch(() => null);
  const state = (await stateObj?.json<AlertState>().catch(() => undefined)) ?? {};
  if (state.gone) {
    return privateJson(
      {
        error: "This browser subscription expired. Re-enable browser alerts to reconnect.",
        gone: true,
        maskedEndpoint: check.active.maskedEndpoint,
      },
      410,
    );
  }

  const result = await sendWebPush(
    check.active.subscription,
    {
      title: "ClearSky Aurora test alert",
      body: "Browser alerts are active. You will be notified when aurora, cloud and darkness match your limits.",
      tag: "clearsky-test",
      url: "/",
    },
    vapid,
    { now, fetcher: options?.fetcher, allowedOrigins: options?.allowedOrigins },
  );

  const nextState: AlertState = {
    ...state,
    lastDeliveryStatus: result.status,
    lastDeliveryAt: new Date(now).toISOString(),
  };
  if (result.gone) {
    nextState.gone = true;
    nextState.goneAt = new Date(now).toISOString();
  }
  await env.SKY.put(alertStateKey(token), JSON.stringify(nextState)).catch(() => {});

  if (result.gone) {
    return privateJson(
      {
        error:
          "The push service reported this browser subscription has expired. Re-enable browser alerts to reconnect.",
        gone: true,
        status: result.status,
        maskedEndpoint: check.active.maskedEndpoint,
      },
      410,
    );
  }
  if (!result.ok) {
    return privateJson(
      {
        error: "The push service did not accept the test alert. Try again shortly.",
        status: result.status,
        maskedEndpoint: check.active.maskedEndpoint,
      },
      502,
    );
  }
  return privateJson({ ok: true, status: result.status, maskedEndpoint: check.active.maskedEndpoint });
}

export async function updatePushSubscription(request: Request, env: AlertsEnv): Promise<Response> {
  const parsed = await readBoundedJson(request, env.WAITLIST_LIMITER);
  if (!parsed.ok) return parsed.response;
  const token = parsed.data["token"];
  if (typeof token !== "string" || !uuidPattern.test(token))
    return privateJson({ error: "Provide a valid access token." }, 400);
  const subscription = await validatePushSubscription(parsed.data["subscription"]);
  if (!subscription) return privateJson({ error: "Provide a valid browser push subscription." }, 400);

  const mode = stripeMode(env.STRIPE_SECRET_KEY || env.STRIPE_TEST_SECRET_KEY);
  if (!env.SKY || !mode) return privateJson({ error: "Alert updates are unavailable right now." }, 503);

  let check;
  try {
    check = await verifyActiveEntitlement(env.SKY, token, mode, Date.now());
  } catch {
    return privateJson({ error: "Could not verify your access right now. Try again shortly." }, 503);
  }
  if (!check.ok) return privateJson({ error: "This alert plan is not active." }, check.status);

  const maskedEndpoint = maskPushEndpoint(subscription.endpoint);
  try {
    const updatedAlert: ActiveAlert = { ...check.active, subscription, maskedEndpoint };
    await env.SKY.put(activeAlertKey(token), JSON.stringify(updatedAlert));
    await updateEntitlementEndpoint(env.SKY, check.access, maskedEndpoint);
    const stateObj = await env.SKY.get(alertStateKey(token));
    const priorState = (await stateObj?.json<AlertState>().catch(() => undefined)) ?? {};
    const { gone: _gone, goneAt: _goneAt, ...preserved } = priorState;
    await env.SKY.put(alertStateKey(token), JSON.stringify(preserved));
    return privateJson({ ok: true, maskedEndpoint });
  } catch {
    return privateJson({ error: "Could not update your browser subscription right now." }, 503);
  }
}

export type DispatchOptions = {
  now?: number | undefined;
  mode?: ReturnType<typeof stripeMode>;
  fetcher?: typeof fetch | undefined;
  allowedOrigins?: readonly string[] | undefined;
  concurrency?: number | undefined;
};

export type DispatchSummary = {
  scanned: number;
  sent: number;
  skipped: number;
  gone: number;
  failed: number;
};

export async function dispatchAlerts(
  bucket: R2Bucket,
  snapshot: Snapshot,
  vapid: ResolvedVapid,
  options: DispatchOptions = {},
): Promise<DispatchSummary> {
  const summary: DispatchSummary = { scanned: 0, sent: 0, skipped: 0, gone: 0, failed: 0 };
  if (snapshot.mode !== "live" || !snapshot.field || !snapshot.places.length) return summary;
  const now = options.now ?? Date.now();
  const concurrency = Math.max(1, options.concurrency ?? defaultConcurrency);

  const keys: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const listed = await bucket.list(cursor ? { prefix: "alerts/active/", cursor } : { prefix: "alerts/active/" });
    for (const obj of listed.objects) keys.push(obj.key);
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }

  async function processOne(key: string): Promise<void> {
    summary.scanned++;
    const obj = await bucket.get(key);
    if (!obj) {
      summary.skipped++;
      return;
    }
    let alert: ActiveAlert;
    try {
      alert = await obj.json<ActiveAlert>();
    } catch {
      summary.skipped++;
      return;
    }
    if (!alert || typeof alert.token !== "string" || !Array.isArray(alert.pins)) {
      summary.skipped++;
      return;
    }

    const status = await isAlertStillEntitled(bucket, alert, options.mode, now);
    if (status === "delete") {
      await bucket.delete(activeAlertKey(alert.token)).catch(() => {});
      summary.skipped++;
      return;
    }
    if (status === "skip") {
      summary.skipped++;
      return;
    }

    const stateObj = await bucket.get(alertStateKey(alert.token));
    const state: AlertState = (await stateObj?.json<AlertState>().catch(() => undefined)) ?? {};
    if (state.gone) {
      summary.skipped++;
      return;
    }

    let stateDirty = false;
    let sentAny = false;
    const lastSentByPin: Record<string, number> = { ...state.lastSentByPin };

    for (const pinKey of alert.pins) {
      const parsedPin = parseGridPin(pinKey);
      if (!parsedPin) continue;
      // Evaluate astronomical darkness at actual dispatch time, not snapshot top-of-hour.
      if (sun(parsedPin.lat, parsedPin.lon, now) > -18) continue;
      const reading = read(snapshot, parsedPin.lat, parsedPin.lon, 0, false);
      if (reading.aurora < alert.aurora || reading.cloud > alert.cloud) continue;

      const lastSent = lastSentByPin[pinKey];
      if (typeof lastSent === "number" && now - lastSent < cooldownMs) continue;

      const { label, url } = pinDisplay(parsedPin.lat, parsedPin.lon);
      const result = await sendWebPush(
        alert.subscription,
        {
          title: `Clear-sky aurora alert: ${label}`,
          body: `${Math.round(reading.aurora)}% aurora, ${Math.round(reading.cloud)}% cloud, dark sky now.`,
          tag: `clearsky-${pinKey}`,
          url,
        },
        vapid,
        { now, fetcher: options.fetcher, allowedOrigins: options.allowedOrigins },
      );

      state.lastDeliveryStatus = result.status;
      state.lastDeliveryAt = new Date(now).toISOString();
      stateDirty = true;

      if (result.ok) {
        lastSentByPin[pinKey] = now;
        state.lastSentByPin = lastSentByPin;
        summary.sent++;
        sentAny = true;
      } else if (result.gone) {
        state.gone = true;
        state.goneAt = new Date(now).toISOString();
        summary.gone++;
        break;
      } else {
        // Transient error: do not set cooldown so the next 5-minute tick can retry.
        summary.failed++;
      }
    }

    if (!sentAny && !state.gone) summary.skipped++;
    if (stateDirty) await bucket.put(alertStateKey(alert.token), JSON.stringify(state));
  }

  for (let i = 0; i < keys.length; i += concurrency) {
    await Promise.allSettled(keys.slice(i, i + concurrency).map((key) => processOne(key)));
  }

  return summary;
}
