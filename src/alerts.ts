import {
  parseSetupInput,
  privateJson,
  readBoundedJson,
  resolveStripe,
  setupKey,
  uuidPattern,
  type AlertsEnv,
  type AlertSetup,
} from "./checkout";
import {
  activeAlertKey,
  alertStateKey,
  isAlertStillEntitled,
  isSubscriptionGone,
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
const inFlightTtlMs = 2 * 60 * 1000;
const defaultConcurrency = 8;

function pinDisplay(lat: number, lon: number): { label: string; url: string } {
  const match = locations.find((p) => Math.abs(p.lat - lat) < 0.02 && Math.abs(p.lon - lon) < 0.02);
  if (match) return { label: match.name, url: "/?spot=" + match.slug };
  return { label: `${lat.toFixed(2)}, ${lon.toFixed(2)}`, url: "/" };
}

async function readAlert(bucket: R2Bucket, token: string): Promise<ActiveAlert | null> {
  const obj = await bucket.get(activeAlertKey(token));
  if (!obj) return null;
  try {
    const data = await obj.json<ActiveAlert>();
    return data && typeof data.token === "string" && Array.isArray(data.pins) ? data : null;
  } catch {
    return null;
  }
}

async function updateAlertStateCas<T>(
  bucket: R2Bucket,
  token: string,
  mutator: (state: AlertState) => { write: boolean; next: AlertState; result: T },
): Promise<T> {
  const key = alertStateKey(token);
  for (let attempt = 0; attempt < 5; attempt++) {
    const file = await bucket.get(key);
    const current: AlertState = (await file?.json<AlertState>().catch(() => undefined)) ?? {};
    const { write, next, result } = mutator(current);
    if (!write) return result;
    const saved = await bucket.put(key, JSON.stringify(next), {
      onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
    });
    if (saved !== null) return result;
  }
  throw new Error("Alert state contention");
}

async function recordPushGoneIfVersionMatches(
  bucket: R2Bucket,
  token: string,
  expectedVersion: number,
  status: number,
  now: number,
  claim?: { pinKey: string; claimId: string },
): Promise<boolean> {
  const latestAlert = await readAlert(bucket, token);
  const stillSameVersion = Boolean(latestAlert && (latestAlert.subscriptionVersion ?? 1) === expectedVersion);
  await updateAlertStateCas(bucket, token, (current) => {
    const nextInFlight = { ...current.inFlightByPin };
    if (claim && nextInFlight[claim.pinKey]?.claimId === claim.claimId) delete nextInFlight[claim.pinKey];
    const next: AlertState = {
      ...current,
      lastDeliveryStatus: status,
      lastDeliveryAt: new Date(now).toISOString(),
      ...(Object.keys(nextInFlight).length ? { inFlightByPin: nextInFlight } : {}),
    };
    if (!Object.keys(nextInFlight).length) delete next.inFlightByPin;
    if (stillSameVersion) {
      next.gone = true;
      next.goneAt = new Date(now).toISOString();
      next.goneVersion = expectedVersion;
    }
    return { write: true, next, result: stillSameVersion };
  });
  return stillSameVersion;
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

  const { mode } = resolveStripe(env, request.url);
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

  const expectedVersion = check.active.subscriptionVersion ?? 1;
  const stateObj = await env.SKY.get(alertStateKey(token)).catch(() => null);
  const state = (await stateObj?.json<AlertState>().catch(() => undefined)) ?? {};
  if (isSubscriptionGone(state, check.active)) {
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

  try {
    if (result.gone) {
      await recordPushGoneIfVersionMatches(env.SKY, token, expectedVersion, result.status, now);
    } else {
      await updateAlertStateCas(env.SKY, token, (current) => ({
        write: true,
        next: {
          ...current,
          lastDeliveryStatus: result.status,
          lastDeliveryAt: new Date(now).toISOString(),
        },
        result: undefined,
      }));
    }
  } catch {
    console.error(JSON.stringify({ event: "alerts.test.state_write_failed" }));
  }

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

  const { mode } = resolveStripe(env, request.url);
  if (!env.SKY || !mode) return privateJson({ error: "Alert updates are unavailable right now." }, 503);

  let check;
  try {
    check = await verifyActiveEntitlement(env.SKY, token, mode, Date.now());
  } catch {
    return privateJson({ error: "Could not verify your access right now. Try again shortly." }, 503);
  }
  if (!check.ok) return privateJson({ error: "This alert plan is not active." }, check.status);

  const maskedEndpoint = maskPushEndpoint(subscription.endpoint);
  const nextVersion = (check.active.subscriptionVersion ?? 1) + 1;
  try {
    const updatedAlert: ActiveAlert = {
      ...check.active,
      subscription,
      subscriptionVersion: nextVersion,
      maskedEndpoint,
      updatedAt: new Date(Date.now()).toISOString(),
    };
    await env.SKY.put(activeAlertKey(token), JSON.stringify(updatedAlert));
    await updateEntitlementEndpoint(env.SKY, check.access, maskedEndpoint);
    await updateAlertStateCas(env.SKY, token, (current) => {
      const { gone: _gone, goneAt: _goneAt, goneVersion: _goneVersion, ...preserved } = current;
      return { write: true, next: preserved, result: undefined };
    });
    return privateJson({ ok: true, maskedEndpoint });
  } catch {
    return privateJson({ error: "Could not update your browser subscription right now." }, 503);
  }
}

export type DispatchOptions = {
  now?: number | undefined;
  mode: "live" | "test";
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
  options: DispatchOptions,
): Promise<DispatchSummary> {
  const summary: DispatchSummary = { scanned: 0, sent: 0, skipped: 0, gone: 0, failed: 0 };
  if (
    (options.mode !== "live" && options.mode !== "test") ||
    snapshot.mode !== "live" ||
    !snapshot.field ||
    !snapshot.places.length
  )
    return summary;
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

    const initialStatus = await isAlertStillEntitled(bucket, alert, options.mode, now);
    if (initialStatus === "delete") {
      await bucket.delete(activeAlertKey(alert.token)).catch(() => {});
      summary.skipped++;
      return;
    }
    if (initialStatus === "skip") {
      summary.skipped++;
      return;
    }

    let sentAny = false;
    let markedGone = false;
    let failedAny = false;

    for (const pinKey of alert.pins) {
      const parsedPin = parseGridPin(pinKey);
      if (!parsedPin) continue;
      // Evaluate astronomical darkness at actual dispatch time, not snapshot top-of-hour.
      if (sun(parsedPin.lat, parsedPin.lon, now) > -18) continue;
      const reading = read(snapshot, parsedPin.lat, parsedPin.lon, 0, false);
      if (reading.aurora < alert.aurora || reading.cloud > alert.cloud) continue;

      // Re-verify active alert & entitlement immediately before each pin send so mid-batch revocations halt delivery.
      const currentAlert = await readAlert(bucket, alert.token);
      if (!currentAlert) break;
      const currentStatus = await isAlertStillEntitled(bucket, currentAlert, options.mode, now);
      if (currentStatus === "delete") {
        await bucket.delete(activeAlertKey(alert.token)).catch(() => {});
        break;
      }
      if (currentStatus === "skip") break;

      const subscriptionVersion = currentAlert.subscriptionVersion ?? 1;
      const claimId = crypto.randomUUID();
      const claimOutcome = await updateAlertStateCas<"claimed" | "gone" | "cooldown" | "inflight">(
        bucket,
        alert.token,
        (current) => {
          if (isSubscriptionGone(current, currentAlert)) return { write: false, next: current, result: "gone" };
          const lastSent = current.lastSentByPin?.[pinKey];
          if (typeof lastSent === "number" && now - lastSent < cooldownMs)
            return { write: false, next: current, result: "cooldown" };
          const existingClaim = current.inFlightByPin?.[pinKey];
          if (existingClaim && now - existingClaim.claimedAt < inFlightTtlMs)
            return { write: false, next: current, result: "inflight" };
          return {
            write: true,
            next: {
              ...current,
              inFlightByPin: {
                ...current.inFlightByPin,
                [pinKey]: { claimedAt: now, claimId },
              },
            },
            result: "claimed",
          };
        },
      );

      if (claimOutcome === "gone") {
        markedGone = true;
        break;
      }
      if (claimOutcome !== "claimed") continue;

      const { label, url } = pinDisplay(parsedPin.lat, parsedPin.lon);
      const result = await sendWebPush(
        currentAlert.subscription,
        {
          title: `Clear-sky aurora alert: ${label}`,
          body: `${Math.round(reading.aurora)}% aurora, ${Math.round(reading.cloud)}% cloud, dark sky now.`,
          tag: `clearsky-${pinKey}`,
          url,
        },
        vapid,
        { now, fetcher: options.fetcher, allowedOrigins: options.allowedOrigins },
      );

      if (result.ok) {
        await updateAlertStateCas(bucket, alert.token, (current) => {
          const nextInFlight = { ...current.inFlightByPin };
          if (nextInFlight[pinKey]?.claimId === claimId) delete nextInFlight[pinKey];
          const next: AlertState = {
            ...current,
            lastSentByPin: { ...current.lastSentByPin, [pinKey]: now },
            lastDeliveryStatus: result.status,
            lastDeliveryAt: new Date(now).toISOString(),
            ...(Object.keys(nextInFlight).length ? { inFlightByPin: nextInFlight } : {}),
          };
          if (!Object.keys(nextInFlight).length) delete next.inFlightByPin;
          return { write: true, next, result: undefined };
        });
        summary.sent++;
        sentAny = true;
      } else if (result.gone) {
        const applied = await recordPushGoneIfVersionMatches(
          bucket,
          alert.token,
          subscriptionVersion,
          result.status,
          now,
          { pinKey, claimId },
        );
        if (applied) {
          summary.gone++;
          markedGone = true;
          break;
        }
        summary.failed++;
        failedAny = true;
      } else {
        // Transient error: clear in-flight claim without setting cooldown so the next 5-minute tick can retry.
        await updateAlertStateCas(bucket, alert.token, (current) => {
          const nextInFlight = { ...current.inFlightByPin };
          if (nextInFlight[pinKey]?.claimId === claimId) delete nextInFlight[pinKey];
          const next: AlertState = {
            ...current,
            lastDeliveryStatus: result.status,
            lastDeliveryAt: new Date(now).toISOString(),
            ...(Object.keys(nextInFlight).length ? { inFlightByPin: nextInFlight } : {}),
          };
          if (!Object.keys(nextInFlight).length) delete next.inFlightByPin;
          return { write: true, next, result: undefined };
        });
        summary.failed++;
        failedAny = true;
      }
    }

    if (!sentAny && !markedGone && !failedAny) summary.skipped++;
  }

  for (let i = 0; i < keys.length; i += concurrency) {
    const outcomes = await Promise.allSettled(keys.slice(i, i + concurrency).map((key) => processOne(key)));
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        summary.failed++;
        console.error(
          JSON.stringify({
            event: "alerts.dispatch.subscriber_error",
            error: outcome.reason instanceof Error ? outcome.reason.name : "Error",
          }),
        );
      }
    }
  }

  return summary;
}
