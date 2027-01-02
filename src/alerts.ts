import {
  parseSetupInput,
  privateJson,
  readBoundedJson,
  readiness,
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
  subscriptionVersionOf,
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

async function readAlert(bucket: R2Bucket, token: string): Promise<ActiveAlert | null> {
  const obj = await bucket.get(activeAlertKey(token));
  if (!obj) return null;
  const data = await obj.json<unknown>();
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    typeof (data as ActiveAlert).token !== "string" ||
    !Array.isArray((data as ActiveAlert).pins)
  ) {
    throw new Error("Invalid active alert");
  }
  return data as ActiveAlert;
}

async function readAlertState(
  bucket: R2Bucket,
  token: string,
): Promise<{ file: R2ObjectBody | null; state: AlertState }> {
  const file = await bucket.get(alertStateKey(token));
  if (!file) return { file: null, state: {} };
  const parsed = await file.json<unknown>();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid alert state");
  }
  return { file, state: parsed as AlertState };
}

async function updateAlertStateCas<T>(
  bucket: R2Bucket,
  token: string,
  mutator: (state: AlertState) => { write: boolean; next: AlertState; result: T },
  options?: { retries?: number; retryDelayMs?: number },
): Promise<T> {
  const key = alertStateKey(token);
  const maxAttempts = options?.retries ?? 5;
  const baseDelayMs = options?.retryDelayMs ?? 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { file, state } = await readAlertState(bucket, token);
      const { write, next, result } = mutator(state);
      if (!write) return result;
      const saved = await bucket.put(key, JSON.stringify(next), {
        onlyIf: file ? { etagMatches: file.etag } : new Headers({ "If-None-Match": "*" }),
      });
      if (saved !== null) return result;
    } catch (err) {
      // Fail closed immediately on malformed state JSON; retry transient R2 write errors when backoff is enabled.
      if (err instanceof SyntaxError || (err instanceof Error && err.message === "Invalid alert state")) throw err;
      if (attempt === maxAttempts - 1 || baseDelayMs <= 0) throw err;
    }
    if (baseDelayMs > 0 && attempt < maxAttempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * (attempt + 1)));
    }
  }
  throw new Error("Alert state contention");
}

async function recordPushGoneIfVersionMatches(
  bucket: R2Bucket,
  token: string,
  expectedVersion: string,
  status: number,
  now: number,
): Promise<boolean> {
  const latestAlert = await readAlert(bucket, token);
  const stillSameVersion = Boolean(latestAlert && subscriptionVersionOf(latestAlert) === expectedVersion);
  await updateAlertStateCas(
    bucket,
    token,
    (current) => {
      const next: AlertState = {
        ...current,
        lastDeliveryStatus: status,
        lastDeliveryAt: new Date(now).toISOString(),
      };
      if (stillSameVersion) {
        next.gone = true;
        next.goneAt = new Date(now).toISOString();
        next.goneVersion = expectedVersion;
      }
      return { write: true, next, result: stillSameVersion };
    },
    { retries: 4, retryDelayMs: 25 },
  );
  return stillSameVersion;
}

export async function registerPush(request: Request, env: AlertsEnv): Promise<Response> {
  const parsed = await readBoundedJson(request, env.WAITLIST_LIMITER);
  if (!parsed.ok) return parsed.response;
  const setupInput = await parseSetupInput(parsed.data);
  if (!setupInput)
    return privateJson({ error: "Check your browser push subscription, UK/Nordics pins and alert thresholds." }, 400);
  if (!env.SKY) return privateJson({ error: "Alert setup is unavailable right now. Try again shortly." }, 503);

  const state = await readiness(env);
  const setupId = crypto.randomUUID();
  const record: AlertSetup = {
    setupId,
    createdAt: new Date(Date.now()).toISOString(),
    ...setupInput,
    ...(state.vapid ? { vapidPublicKey: state.vapid.config.publicKey } : {}),
    ...(state.mode ? { mode: state.mode } : {}),
  };
  try {
    await env.SKY.put(setupKey(setupId), JSON.stringify(record), {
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

  const { mode } = resolveStripe(env);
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

  const expectedVersion = subscriptionVersionOf(check.active);
  let state: AlertState;
  try {
    state = (await readAlertState(env.SKY, token)).state;
  } catch {
    return privateJson({ error: "Could not read alert delivery state right now. Try again shortly." }, 503);
  }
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

  const { mode } = resolveStripe(env);
  if (!env.SKY || !mode) return privateJson({ error: "Alert updates are unavailable right now." }, 503);

  let check;
  try {
    check = await verifyActiveEntitlement(env.SKY, token, mode, Date.now());
  } catch {
    return privateJson({ error: "Could not verify your access right now. Try again shortly." }, 503);
  }
  if (!check.ok) return privateJson({ error: "This alert plan is not active." }, check.status);

  const maskedEndpoint = maskPushEndpoint(subscription.endpoint);
  const alertKey = activeAlertKey(token);
  try {
    let nextVersion: string | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const currentFile = await env.SKY.get(alertKey);
      if (!currentFile) return privateJson({ error: "This alert plan is not active." }, 403);
      const currentActive = await currentFile.json<ActiveAlert>();
      const candidateVersion = crypto.randomUUID();
      const updatedAlert: ActiveAlert = {
        ...currentActive,
        subscription,
        subscriptionVersion: candidateVersion,
        maskedEndpoint,
        updatedAt: new Date(Date.now()).toISOString(),
      };
      const saved = await env.SKY.put(alertKey, JSON.stringify(updatedAlert), {
        onlyIf: { etagMatches: currentFile.etag },
      });
      if (saved !== null) {
        nextVersion = candidateVersion;
        break;
      }
    }
    if (!nextVersion) {
      return privateJson({ error: "Your browser subscription changed concurrently. Try again." }, 409);
    }
    await updateEntitlementEndpoint(env.SKY, check.access, maskedEndpoint);
    await updateAlertStateCas(
      env.SKY,
      token,
      (current) => {
        // Only clear gone flags belonging to older subscription generations.
        if (current.gone && current.goneVersion !== undefined && String(current.goneVersion) === nextVersion) {
          return { write: false, next: current, result: undefined };
        }
        const { gone: _gone, goneAt: _goneAt, goneVersion: _goneVersion, ...preserved } = current;
        return { write: true, next: preserved, result: undefined };
      },
      { retries: 4, retryDelayMs: 25 },
    );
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
  cleanupRetryDelayMs?: number | undefined;
};

export type DispatchSummary = {
  scanned: number;
  sent: number;
  skipped: number;
  gone: number;
  failed: number;
};

type EligiblePin = {
  pinKey: string;
  lat: number;
  lon: number;
  aurora: number;
  cloud: number;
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
  const cleanupRetryDelayMs = options.cleanupRetryDelayMs ?? 25;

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

    const eligible: EligiblePin[] = [];
    for (const pinKey of alert.pins) {
      const parsedPin = parseGridPin(pinKey);
      if (!parsedPin) continue;
      // Evaluate astronomical darkness at actual dispatch time, not snapshot top-of-hour.
      if (sun(parsedPin.lat, parsedPin.lon, now) > -18) continue;
      const reading = read(snapshot, parsedPin.lat, parsedPin.lon, 0, false);
      if (reading.aurora < alert.aurora || reading.cloud > alert.cloud) continue;
      eligible.push({ pinKey, lat: parsedPin.lat, lon: parsedPin.lon, aurora: reading.aurora, cloud: reading.cloud });
    }
    if (!eligible.length) {
      summary.skipped++;
      return;
    }

    // Claim all matching non-cooldown pins in ONE conditional R2 write using the 6h cooldown timestamp directly,
    // so successful 2xx sends need zero follow-up R2 writes and stay within R2's 1-write/sec-per-key limit.
    const claim = await updateAlertStateCas<{ status: "claimed" | "gone" | "cooldown"; pins: EligiblePin[] }>(
      bucket,
      alert.token,
      (current) => {
        if (isSubscriptionGone(current, alert))
          return { write: false, next: current, result: { status: "gone", pins: [] } };
        const claimed: EligiblePin[] = [];
        const nextLastSent: Record<string, number> = { ...current.lastSentByPin };
        for (const pin of eligible) {
          const lastSent = nextLastSent[pin.pinKey];
          if (typeof lastSent === "number" && now - lastSent < cooldownMs) continue;
          nextLastSent[pin.pinKey] = now;
          claimed.push(pin);
        }
        if (!claimed.length) return { write: false, next: current, result: { status: "cooldown", pins: [] } };
        return {
          write: true,
          next: {
            ...current,
            lastSentByPin: nextLastSent,
            lastDeliveryAt: new Date(now).toISOString(),
          },
          result: { status: "claimed", pins: claimed },
        };
      },
    );

    if (claim.status !== "claimed") {
      summary.skipped++;
      return;
    }

    let sentAny = false;
    let markedGone = false;
    let failedAny = false;
    const transientFailedPins: string[] = [];
    let lastFailureStatus: number | undefined;
    let goneInfo: { version: string; status: number; pinIndex: number } | null = null;

    for (let idx = 0; idx < claim.pins.length; idx++) {
      const pin = claim.pins[idx]!;
      // Re-verify active alert & entitlement immediately before each push so revocations landing during
      // the single claim write or an earlier pin halt delivery before transport.
      const currentAlert = await readAlert(bucket, alert.token);
      if (!currentAlert) break;
      const currentStatus = await isAlertStillEntitled(bucket, currentAlert, options.mode, now);
      if (currentStatus === "delete") {
        await bucket.delete(activeAlertKey(alert.token)).catch(() => {});
        break;
      }
      if (currentStatus === "skip") break;

      const currentVersion = subscriptionVersionOf(currentAlert);
      const { label, url } = pinDisplay(pin.lat, pin.lon);
      const result = await sendWebPush(
        currentAlert.subscription,
        {
          title: `Clear-sky aurora alert: ${label}`,
          body: `${Math.round(pin.aurora)}% aurora, ${Math.round(pin.cloud)}% cloud, dark sky now.`,
          tag: `clearsky-${pin.pinKey}`,
          url,
        },
        vapid,
        { now, fetcher: options.fetcher, allowedOrigins: options.allowedOrigins },
      );

      if (result.ok) {
        summary.sent++;
        sentAny = true;
      } else if (result.gone) {
        goneInfo = { version: currentVersion, status: result.status, pinIndex: idx };
        break;
      } else {
        transientFailedPins.push(pin.pinKey);
        lastFailureStatus = result.status;
        summary.failed++;
        failedAny = true;
      }
    }

    // Only perform a follow-up R2 write when releasing transiently failed pins or recording a version-matched 404/410.
    if (transientFailedPins.length > 0 || goneInfo !== null) {
      try {
        let markGone = false;
        const pinsToRelease = [...transientFailedPins];
        if (goneInfo) {
          const latestAlert = await readAlert(bucket, alert.token);
          markGone = Boolean(latestAlert && subscriptionVersionOf(latestAlert) === goneInfo.version);
          if (!markGone) {
            // Stale 410 after reconnect: release cooldown for this and remaining unsent pins so the new endpoint retries.
            for (const unsent of claim.pins.slice(goneInfo.pinIndex)) pinsToRelease.push(unsent.pinKey);
            summary.failed++;
            failedAny = true;
          }
        }
        const statusToRecord = goneInfo ? goneInfo.status : lastFailureStatus;
        await updateAlertStateCas(
          bucket,
          alert.token,
          (current) => {
            const nextLastSent: Record<string, number> = { ...current.lastSentByPin };
            for (const pinKey of pinsToRelease) {
              if (nextLastSent[pinKey] === now) delete nextLastSent[pinKey];
            }
            const next: AlertState = {
              ...current,
              lastDeliveryAt: new Date(now).toISOString(),
              ...(statusToRecord !== undefined ? { lastDeliveryStatus: statusToRecord } : {}),
              ...(Object.keys(nextLastSent).length ? { lastSentByPin: nextLastSent } : {}),
            };
            if (!Object.keys(nextLastSent).length) delete next.lastSentByPin;
            if (markGone && goneInfo) {
              next.gone = true;
              next.goneAt = new Date(now).toISOString();
              next.goneVersion = goneInfo.version;
            }
            return { write: true, next, result: undefined };
          },
          { retries: 4, retryDelayMs: cleanupRetryDelayMs },
        );
        if (markGone) {
          summary.gone++;
          markedGone = true;
        }
      } catch (err) {
        summary.failed++;
        failedAny = true;
        console.error(
          JSON.stringify({
            event: "alerts.dispatch.state_cleanup_failed",
            error: err instanceof Error ? err.name : "Error",
          }),
        );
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
