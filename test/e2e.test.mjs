import test from "node:test";
import assert from "node:assert/strict";
import worker, { dispatchAlerts } from "../.cloudflare/output/v1/workers/default/bundle/index.js";
import {
  DEFAULT_VAPID_SUBJECT,
  createVapidJwt,
  decodeBase64Url,
  encodeBase64Url,
  encryptWebPush,
  isAllowedPushEndpoint,
  maskPushEndpoint,
  resolveVapidConfig,
  sendWebPush,
} from "../src/push.ts";

await test("GET / returns 200 HTML", async () => {
  const res = await worker.fetch(new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/"), {});
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /ClearSky Aurora/);
});

await test("HEAD / returns 200", async () => {
  const res = await worker.fetch(
    new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/", { method: "HEAD" }),
    {},
  );
  assert.equal(res.status, 200);
});

await test("GET /health returns ok JSON", async () => {
  const res = await worker.fetch(new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/health"), {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

import * as fc from "fast-check";
import { read, sun, tonight, effectiveCloud, outlook, linkedHour, H } from "../src/web/sky.js";
const origin = "https://example.test";
const get = (path, env = {}) => worker.fetch(new Request(origin + path), env);
const post = (body, env = {}, path = "/api/checkout", headers = {}) =>
  worker.fetch(
    new Request(origin + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  );
await test("the map and checkout returns serve working entry points", async () => {
  for (const path of ["/", "/checkout/cancel", "/checkout/success"]) {
    const page = await (await get(path)).text();
    assert.match(page, /src="\/app.js"/);
    assert.match(page, /MET Norway/);
    assert.doesNotMatch(page, /cloud cover/i);
    assert.match(page, /Cloud opacity/);
    assert.match(page, /estimate cloud opacity between forecast sites/);
    assert.match(page, /id="payment"/);
    assert.match(page, /id="deliveryAddress"/);
    assert.match(page, /id="enablePush"/);
    assert.match(page, /id="sendTest"/);
    assert.doesNotMatch(page, /id="waitlist"|\/api\/waitlist|capshock/i);
    assert.doesNotMatch(page, /id="alerts"[^>]*class="[^"]*\bprimary\b/);
  }
  for (const path of ["/app.js", "/map.js", "/sky.js", "/destination.js", "/style.css", "/coast.json"]) {
    const res = await get(path);
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /\b(?:PHOTO|MONO|SANS|RELIEF)\b/);
  }
  const sw = await get("/sw.js");
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(sw.headers.get("cache-control"), "no-cache");
  const swText = await sw.text();
  assert.match(swText, /showNotification/);
  assert.match(swText, /notificationclick/);
  assert.equal((await get("/missing")).status, 404);
});
await test("unreachable upstreams give deterministic, visibly marked demo readings", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("offline");
  });
  const first = await (await get("/api/live")).json();
  assert.equal(first.mode, "demo");
  assert.equal(first.observed, null);
  assert.equal(first.places[0].cloud.length, 49);
  assert.deepEqual(await (await get("/api/grid")).json(), first);
});
const start = Date.UTC(2026, 11, 28, 22);
const pin = { lat: 57, lon: -3 };
function forecast(probability, cloud) {
  return { start, field: Array(81 * 39).fill(probability), places: [{ ...pin, cloud: Array(49).fill(cloud) }] };
}
await test("the UK outlook distinguishes darkness, cloud and aurora independently", () => {
  const quiet = forecast(0, 25);
  assert.equal(outlook(quiet, quiet.places).label, "Clear skies, no aurora expected");
  const cloudy = forecast(70, 26);
  assert.equal(outlook(cloudy, cloudy.places).label, "Cloud all night");
  const summer = { ...forecast(90, 0), start: Date.UTC(2026, 5, 21) };
  assert.equal(outlook(summer, summer.places).label, "No full darkness");
  const opening = forecast(45, 99);
  opening.places[0].cloud[24] = 25;
  const result = outlook(opening, opening.places);
  assert.equal(result.label, "Aurora possible");
  assert.equal(result.clear.time, start + 24 * H);
  assert.equal(result.pin, opening.places[0]);
});
await test("darkness and cloud cannot increase the chance of seeing aurora", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 100 }),
      fc.integer({ min: 0, max: 100 }),
      fc.integer({ min: 0, max: 48 }),
      (aurora, cloud, h) => {
        const r = read(forecast(aurora, cloud), 57, -3, h, false);
        assert.ok(r.visible >= 0 && r.visible <= aurora);
        assert.equal(r.visible, aurora * (1 - cloud / 100) * r.dark);
      },
    ),
  );
  assert.equal(read(forecast(100, 0), 57, -3, 14, false).visible, 0);
  assert.equal(read(forecast(100, 0), 57, -3, 0, false).visible, 100);
  assert.ok(tonight(forecast(40, 25), pin, start).clear);
  assert.equal(tonight(forecast(40, 26), pin, start).clear, undefined);
});
await test("effective cloud opacity weights layers and falls back to total cloud", () => {
  assert.equal(effectiveCloud(100, 0, 0, 100), 25);
  assert.equal(effectiveCloud(100, 0, 100, 0), 65);
  assert.equal(effectiveCloud(100, 100, 0, 0), 95);
  assert.equal(effectiveCloud(0, 100, 100, 100), 0);
  assert.equal(effectiveCloud(35, 100, 100, 100), 35);
  assert.equal(effectiveCloud(54, 20, undefined, 5), 54);
  assert.equal(effectiveCloud(73), 73);
  assert.equal(effectiveCloud(undefined, 0, 100, 100), 100 * (1 - 0.35 * 0.75));
  assert.ok(Math.abs(effectiveCloud(100, 20, 30, 40) - (1 - 0.81 * 0.805 * 0.9) * 100) < 1e-10);
  const data = forecast(40, 100);
  for (const [key, value] of [
    ["cloudLow", 0],
    ["cloudMid", 0],
    ["cloudHigh", 100],
  ]) {
    data.places[0][key] = Array(49).fill(value);
  }
  assert.equal(read(data, 57, -3, 0, false).visible, 30);
  assert.ok(tonight(data, pin, start).clear);
});
await test("scheduled ingestion archives quarter-hour snapshots, retains hourly frames and trims after 72h", async (t) => {
  let now = start;
  t.mock.method(Date, "now", () => now);
  const store = new Map();
  const SKY = {
    async get(key) {
      const entry = store.get(key);
      return entry ? { ...entry, json: async () => JSON.parse(entry.body) } : null;
    },
    async put(key, body, options) {
      store.set(key, { uploaded: new Date(now), body, customMetadata: options?.customMetadata });
    },
  };
  const oldest = start - 72 * H;
  const retain = start - 71 * H;
  const legacy = { ...forecast(20, 50), mode: "live" };
  const history = async () => (await get("/api/history", { SKY })).json();
  assert.deepEqual(await history(), {});
  await SKY.put(
    "history.json",
    JSON.stringify({
      [retain]: { ...legacy, start: retain },
      [oldest - H]: { ...legacy, start: oldest - H },
      [oldest]: { ...legacy, start: oldest },
    }),
  );
  let count = 0;
  let outage = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (outage) throw Error("offline");
    const time = new Date(now).toISOString();
    if (url.includes("ovation"))
      return Response.json({
        "Observation Time": time,
        "Forecast Time": new Date(now + 46 * 60000).toISOString(),
        coordinates: Array.from({ length: 81 * 39 }, (_, i) => [
          ((i % 81) - 35 + 360) % 360,
          40 + Math.floor(i / 81),
          42,
        ]),
      });
    if (url.includes("planetary")) return Response.json([{ estimated_kp: 4, time_tag: time }]);
    if (url.includes("rtsw_mag")) return Response.json([{ time_tag: time, bz_gsm: -3, source: "ACE" }]);
    if (url.includes("rtsw_wind"))
      return Response.json([{ time_tag: time, proton_speed: 395, proton_density: 3.5, source: "DSCOVR" }]);
    assert.match(url, /\/complete\?/);
    assert.match(options.headers["User-Agent"], /^ClearSkyAurora\//);
    count++;
    return Response.json({
      properties: {
        meta: { updated_at: time },
        timeseries: Array.from({ length: 49 }, (_, h) => ({
          time: new Date(start + h * H).toISOString(),
          data: {
            instant: {
              details: {
                cloud_area_fraction: h,
                cloud_area_fraction_low: h / 2,
                cloud_area_fraction_medium: h / 4,
                cloud_area_fraction_high: h / 8,
              },
            },
          },
        })),
      },
    });
  });
  const run = () => worker.scheduled({}, { SKY });
  await run();
  assert.deepEqual(Object.keys(await history()).map(Number), [oldest, retain, start]);
  const before = store.get("history.json");
  now += 14 * 60000;
  await run();
  assert.equal(store.get("history.json"), before, "a second capture in the same bucket should not rewrite history");
  now += 60000;
  await run();
  assert.equal(count, 120);
  const data = await (await get("/api/live", { SKY })).json();
  assert.equal(data.mode, "live");
  assert.equal(data.forecast, new Date(now + 46 * 60000).toISOString());
  assert.equal(data.places.length, 120);
  assert.equal(data.places[0].cloudLow.length, 49);
  assert.equal(data.places[0].cloudLow[25], 13);
  assert.equal(data.places[0].cloudMid[25], 6);
  assert.equal(data.places[0].cloudHigh[25], 3);
  assert.equal(read(data, 57, -3, 0, false).aurora, 42);
  const frames = await history();
  assert.deepEqual(Object.keys(frames).map(Number), [retain, start, now]);
  assert.equal(frames[now].start, now);
  assert.deepEqual(frames[start].places[0].cloud, [0]);
  assert.deepEqual(frames[start].places[0].cloudLow, [0]);
  assert.equal(frames[now].bz, -3);
  assert.equal(frames[now].bzObserved, now);
  assert.equal(frames[now].speed, 395);
  assert.equal(frames[now].density, 3.5);
  assert.equal(frames[now].windObserved, now);
  assert.equal(frames[now].source, "DSCOVR");
  assert.equal(frames[now].bzSource, "ACE");
  const replay = { ...data, start: start + H, history: frames };
  assert.equal(read(replay, 57, -3, -1, true).aurora, 42);
  assert.throws(() => read(replay, 57, -3, -0.5, true), /No observation/);
  // A deep link between scheduled snapshots can use the same live fallback as a local report.
  const map = await (await get("/?spot=shetland")).text();
  assert.match(map, /id="verdict"[^>]*>Aurora possible/);
  assert.match(map, /id="aVal">42%/);
  outage = true;
  now += 30 * 60000;
  await run();
  assert.deepEqual(await history(), frames, "a feed outage must leave a gap");
});
import { createECDH, createHmac } from "node:crypto";

async function makeVapidFixture() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKeyBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    pair,
    publicKey: encodeBase64Url(publicKeyBytes),
    pkcs8PrivateKey: encodeBase64Url(pkcs8Bytes),
    jwkJson: JSON.stringify(jwk),
    jwkBase64Url: encodeBase64Url(new TextEncoder().encode(JSON.stringify(jwk))),
    rawScalarPrivateKey: jwk.d,
  };
}

async function makePushSubscriber(endpoint = "https://fcm.googleapis.com/fcm/send/subscriber-4f8a") {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKeyBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    pair,
    publicKeyBytes,
    authBytes,
    subscription: {
      endpoint,
      keys: {
        p256dh: encodeBase64Url(publicKeyBytes),
        auth: encodeBase64Url(authBytes),
      },
    },
  };
}

async function decryptRfc8291(encryptedBytes, subscriber) {
  const bytes = encryptedBytes instanceof Uint8Array ? encryptedBytes : new Uint8Array(encryptedBytes);
  assert.ok(bytes.byteLength > 86, "encrypted payload must include 86-byte aes128gcm header");
  const salt = bytes.slice(0, 16);
  const rs = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16, false);
  assert.equal(rs, 4096);
  const idlen = bytes[20];
  assert.equal(idlen, 65);
  const serverPublicKeyBytes = bytes.slice(21, 86);
  assert.equal(serverPublicKeyBytes[0], 0x04);
  const ciphertext = bytes.slice(86);

  const serverPublicKey = await crypto.subtle.importKey(
    "raw",
    serverPublicKeyBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: serverPublicKey }, subscriber.pair.privateKey, 256),
  );
  const enc = new TextEncoder();
  const keyInfo = new Uint8Array(14 + 65 + 65);
  keyInfo.set(enc.encode("WebPush: info\0"), 0);
  keyInfo.set(subscriber.publicKeyBytes, 14);
  keyInfo.set(serverPublicKeyBytes, 14 + 65);

  const ecdhKey = await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, ["deriveBits"]);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: subscriber.authBytes, info: keyInfo },
      ecdhKey,
      256,
    ),
  );
  const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const cekBits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("Content-Encoding: aes128gcm\0") },
    ikmKey,
    128,
  );
  const nonceBits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("Content-Encoding: nonce\0") },
    ikmKey,
    96,
  );
  const aesKey = await crypto.subtle.importKey("raw", cekBits, "AES-GCM", false, ["decrypt"]);
  const plainWithPad = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonceBits, tagLength: 128 }, aesKey, ciphertext),
  );
  // Strip trailing 0x00 padding then verify final record delimiter 0x02.
  let end = plainWithPad.length - 1;
  while (end >= 0 && plainWithPad[end] === 0x00) end--;
  assert.equal(plainWithPad[end], 0x02, "RFC 8188 final record delimiter must be 0x02");
  return JSON.parse(new TextDecoder().decode(plainWithPad.slice(0, end)));
}

async function verifyVapidAuthorization(authHeader, expectedOrigin, expectedSubject, vapidFixture, nowMs) {
  const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader ?? "");
  assert.ok(match, "Authorization header must follow RFC 8292 vapid scheme: " + authHeader);
  const [, jwt, keyParam] = match;
  assert.equal(keyParam, vapidFixture.publicKey);
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const header = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1])));
  const sigBytes = decodeBase64Url(parts[2]);
  assert.deepEqual(header, { typ: "JWT", alg: "ES256" });
  assert.equal(claims.aud, expectedOrigin);
  assert.equal(claims.sub, expectedSubject);
  assert.equal(claims.exp - Math.floor(nowMs / 1000), 43200);
  assert.equal(sigBytes.byteLength, 64);
  const verified = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    vapidFixture.pair.publicKey,
    sigBytes,
    new TextEncoder().encode(parts[0] + "." + parts[1]),
  );
  assert.equal(verified, true, "VAPID ES256 JWT signature must verify with VAPID public key");
}

function makeMemoryR2(pageSize = 100) {
  const store = new Map();
  let listCalls = 0;
  const bucket = {
    async get(key) {
      const entry = store.get(key);
      return entry
        ? {
            etag: entry.etag,
            uploaded: entry.uploaded ?? new Date(Date.now()),
            customMetadata: entry.customMetadata,
            body: entry.value,
            json: async () => JSON.parse(entry.value),
          }
        : null;
    },
    async head(key) {
      const entry = store.get(key);
      return entry ? { etag: entry.etag } : null;
    },
    async put(key, value, options = {}) {
      const old = store.get(key);
      const { onlyIf } = options;
      if (
        (onlyIf instanceof Headers && onlyIf.get("if-none-match") === "*" && old) ||
        (onlyIf?.etagMatches && old?.etag !== onlyIf.etagMatches)
      )
        return null;
      const entry = {
        etag: crypto.randomUUID(),
        value,
        uploaded: new Date(Date.now()),
        customMetadata: options.customMetadata,
        httpMetadata: options.httpMetadata,
      };
      store.set(key, entry);
      return entry;
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "", cursor } = {}) {
      listCalls++;
      const matching = [...store.keys()].filter((k) => k.startsWith(prefix)).sort((a, b) => a.localeCompare(b));
      const offset = cursor ? Number(cursor) : 0;
      const slice = matching.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      const truncated = nextOffset < matching.length;
      return {
        objects: slice.map((key) => ({ key })),
        truncated,
        cursor: truncated ? String(nextOffset) : undefined,
      };
    },
  };
  return { bucket, store, getListCalls: () => listCalls };
}

await test("RFC 8291 aes128gcm encryption roundtrip, RFC 8292 VAPID ES256 JWT verification, and key formats", async () => {
  const vapidFixture = await makeVapidFixture();
  const otherVapid = await makeVapidFixture();
  const subscriber = await makePushSubscriber();

  // All supported private key formats import cleanly; mismatched keypair is rejected.
  for (const privateKey of [
    vapidFixture.pkcs8PrivateKey,
    vapidFixture.jwkJson,
    vapidFixture.jwkBase64Url,
    vapidFixture.rawScalarPrivateKey,
  ]) {
    const resolved = await resolveVapidConfig({
      VAPID_PUBLIC_KEY: vapidFixture.publicKey,
      VAPID_PRIVATE_KEY: privateKey,
    });
    assert.ok(resolved, "valid VAPID private key format must resolve");
    assert.equal(resolved.config.subject, DEFAULT_VAPID_SUBJECT);
  }
  assert.equal(
    await resolveVapidConfig({
      VAPID_PUBLIC_KEY: vapidFixture.publicKey,
      VAPID_PRIVATE_KEY: otherVapid.pkcs8PrivateKey,
    }),
    null,
    "mismatched VAPID public/private keypair must be rejected",
  );

  // Raw 32-byte P-256 private scalar starting with 0x7b ('{') must NOT be misclassified as JWK JSON.
  const scalar0x7b = new Uint8Array(32);
  scalar0x7b[0] = 0x7b;
  for (let i = 1; i < 32; i++) scalar0x7b[i] = i + 1;
  const ecdh0x7b = createECDH("prime256v1");
  ecdh0x7b.setPrivateKey(scalar0x7b);
  const pub0x7bBytes = new Uint8Array(ecdh0x7b.getPublicKey());
  assert.equal(pub0x7bBytes.byteLength, 65);
  assert.equal(pub0x7bBytes[0], 0x04);
  const resolved0x7b = await resolveVapidConfig({
    VAPID_PUBLIC_KEY: encodeBase64Url(pub0x7bBytes),
    VAPID_PRIVATE_KEY: encodeBase64Url(scalar0x7b),
  });
  assert.ok(resolved0x7b, "32-byte raw VAPID scalar starting with 0x7b must resolve cleanly");
  const verify0x7bKey = await crypto.subtle.importKey(
    "raw",
    pub0x7bBytes,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const jwt0x7b = await createVapidJwt(
    "https://fcm.googleapis.com",
    DEFAULT_VAPID_SUBJECT,
    resolved0x7b.signingKey,
    start,
  );
  await verifyVapidAuthorization(
    `vapid t=${jwt0x7b}, k=${encodeBase64Url(pub0x7bBytes)}`,
    "https://fcm.googleapis.com",
    DEFAULT_VAPID_SUBJECT,
    { publicKey: encodeBase64Url(pub0x7bBytes), pair: { publicKey: verify0x7bKey } },
    start,
  );

  // Direct RFC 8291 roundtrip
  const payload = {
    title: "Clear-sky aurora alert: Cairngorms",
    body: "52% aurora, 10% cloud, dark sky now.",
    tag: "clearsky-57.07,-3.66",
    url: "/?spot=cairngorms",
  };
  const encrypted = await encryptWebPush(payload, subscriber.subscription);
  assert.deepEqual(await decryptRfc8291(encrypted, subscriber), payload);

  // Direct RFC 8292 JWT verification + sendWebPush transport headers & wire decryption
  const resolved = await resolveVapidConfig({
    VAPID_PUBLIC_KEY: vapidFixture.publicKey,
    VAPID_PRIVATE_KEY: vapidFixture.pkcs8PrivateKey,
    VAPID_SUBJECT: "mailto:alerts@clearsky-aurora.uk",
  });
  const directJwt = await createVapidJwt(
    "https://fcm.googleapis.com",
    "mailto:alerts@clearsky-aurora.uk",
    resolved.signingKey,
    start,
  );
  await verifyVapidAuthorization(
    `vapid t=${directJwt}, k=${vapidFixture.publicKey}`,
    "https://fcm.googleapis.com",
    "mailto:alerts@clearsky-aurora.uk",
    vapidFixture,
    start,
  );

  const wireCalls = [];
  const sendRes = await sendWebPush(subscriber.subscription, payload, resolved, {
    now: start,
    fetcher: async (url, init) => {
      wireCalls.push({ url, init });
      return new Response(null, { status: 201 });
    },
  });
  assert.deepEqual(sendRes, { ok: true, status: 201, gone: false, retryable: false });
  assert.equal(wireCalls.length, 1);
  assert.equal(wireCalls[0].url, subscriber.subscription.endpoint);
  assert.equal(wireCalls[0].init.method, "POST");
  assert.equal(wireCalls[0].init.redirect, "error");
  assert.equal(wireCalls[0].init.headers["Content-Encoding"], "aes128gcm");
  assert.equal(wireCalls[0].init.headers["Content-Type"], "application/octet-stream");
  assert.equal(wireCalls[0].init.headers["TTL"], "3600");
  await verifyVapidAuthorization(
    wireCalls[0].init.headers["Authorization"],
    "https://fcm.googleapis.com",
    "mailto:alerts@clearsky-aurora.uk",
    vapidFixture,
    start,
  );
  assert.deepEqual(await decryptRfc8291(wireCalls[0].init.body, subscriber), payload);
  assert.equal(maskPushEndpoint(subscriber.subscription.endpoint), "fcm.googleapis.com (…4f8a)");

  // Strict push origin allowlist blocks SSRF targets and accepts official browser push services.
  for (const good of [
    "https://fcm.googleapis.com/fcm/send/abc1234",
    "https://updates.push.services.mozilla.com/wpush/v2/abc1234",
    "https://push.services.mozilla.com/wpush/v2/abc1234",
    "https://web.push.apple.com/QAbc1234",
    "https://wns2-par02p.notify.windows.com/w/?token=abc1234",
  ]) {
    assert.ok(isAllowedPushEndpoint(good), "official push host must be allowed: " + good);
  }
  for (const bad of [
    "https://evil.example/push",
    "https://127.0.0.1/push",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/push",
    "https://[::1]/push",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://evilpush.apple.com/abc",
    "https://fcm.googleapis.com./fcm/send/abc",
    "https://fcm.googleapis.com/" + "a".repeat(500),
  ]) {
    assert.equal(isAllowedPushEndpoint(bad), null, "unsafe push host must be rejected: " + bad);
  }
  // sendWebPush refuses non-allowlisted endpoint without hitting network.
  let blockedFetches = 0;
  const ssrfRes = await sendWebPush(
    { ...subscriber.subscription, endpoint: "https://169.254.169.254/latest/meta-data" },
    payload,
    resolved,
    {
      fetcher: async () => {
        blockedFetches++;
        return new Response(null, { status: 200 });
      },
    },
  );
  assert.equal(ssrfRes.ok, false);
  assert.equal(blockedFetches, 0);
});

async function payments(extraEnv = {}) {
  const vapid = await makeVapidFixture();
  const { bucket, store, getListCalls } = makeMemoryR2(2);
  const env = {
    STRIPE_TEST_SECRET_KEY: "sk_test_" + crypto.randomUUID(),
    STRIPE_WEBHOOK_SECRET: crypto.randomUUID(),
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.pkcs8PrivateKey,
    SKY: bucket,
    ...extraEnv,
  };
  const send = (type, object, { id, age = 0, bad = false, missing = false, livemode = false } = {}) => {
    const eventId = id ?? "evt_" + crypto.randomUUID().replaceAll("-", "");
    const body = JSON.stringify({ id: eventId, type, livemode, data: { object } }, null, 2);
    const timestamp = Math.floor(Date.now() / 1000) - age;
    const signature = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET)
      .update(timestamp + "." + body)
      .digest("hex");
    const headers = missing
      ? {}
      : { "Stripe-Signature": "t=" + timestamp + ",v1=" + "0".repeat(64) + ",v1=" + signature };
    return worker.fetch(
      new Request(origin + "/api/stripe/webhook", { method: "POST", body: bad ? body + " " : body, headers }),
      env,
    );
  };
  const lookup = async (query) => {
    const response = await get("/api/entitlement?" + query, env);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const value = await response.json();
    assert.ok(!("settings" in value));
    return value;
  };
  const register = async (subscriber, { pins = ["57.07,-3.66"], aurora = 30, cloud = 25 } = {}) => {
    const res = await post(
      { subscription: subscriber.subscription, pins, aurora, cloud },
      env,
      "/api/alerts/register-push",
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(!JSON.stringify(data).includes(subscriber.subscription.endpoint));
    return data;
  };
  return { env, store, vapid, send, lookup, register, getListCalls };
}

await test("honest readiness gate, SSRF, out-of-grid pins, legacy channels, same-origin and rate limits", async (t) => {
  t.mock.method(Date, "now", () => start);
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error("must not call Stripe or push service");
  });
  const { env, register } = await payments();
  const sub = await makePushSubscriber();
  const { setupId } = await register(sub);

  // Readiness config returns public VAPID key only, never private key.
  const cfgRes = await get("/api/alerts/config", env);
  assert.equal(cfgRes.status, 200);
  assert.match(cfgRes.headers.get("cache-control"), /no-store/);
  const cfg = await cfgRes.json();
  assert.deepEqual(cfg, { mode: "test", ready: true, vapidPublicKey: env.VAPID_PUBLIC_KEY });
  assert.ok(!JSON.stringify(cfg).includes(env.VAPID_PRIVATE_KEY));

  // Missing ANY required piece refuses checkout with 503 in BOTH test mode AND live mode!
  for (const omit of [
    "VAPID_PUBLIC_KEY",
    "VAPID_PRIVATE_KEY",
    "SKY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_TEST_SECRET_KEY",
  ]) {
    const broken = { ...env };
    delete broken[omit];
    const brokenCfg = await (await get("/api/alerts/config", broken)).json();
    assert.equal(brokenCfg.ready, false, "config.ready must be false when missing " + omit);
    assert.equal(brokenCfg.vapidPublicKey, null);
    assert.equal(
      (await post({ plan: "season_pass", setupId }, broken)).status,
      503,
      "test checkout must return 503 when missing " + omit,
    );
  }
  const liveEnv = { ...env, STRIPE_SECRET_KEY: "sk_live_" + crypto.randomUUID() };
  delete liveEnv.STRIPE_TEST_SECRET_KEY;
  assert.equal((await (await get("/api/alerts/config", liveEnv)).json()).mode, "live");
  for (const omit of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SKY", "STRIPE_WEBHOOK_SECRET"]) {
    const brokenLive = { ...liveEnv };
    delete brokenLive[omit];
    assert.equal((await (await get("/api/alerts/config", brokenLive)).json()).ready, false);
    assert.equal(
      (await post({ plan: "season_pass", setupId }, brokenLive)).status,
      503,
      "live checkout must return 503 when missing " + omit,
    );
  }
  // Live STRIPE_SECRET_KEY works on clearsky-aurora.matthewjohnston89.workers.dev (solo AND when STRIPE_TEST_SECRET_KEY is also set).
  const workersDevLiveConfig = await worker.fetch(
    new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/api/alerts/config"),
    liveEnv,
  );
  assert.deepEqual(await workersDevLiveConfig.json(), {
    mode: "live",
    ready: true,
    vapidPublicKey: env.VAPID_PUBLIC_KEY,
  });
  const bothKeysEnv = { ...env, STRIPE_SECRET_KEY: "sk_live_" + crypto.randomUUID() };
  assert.deepEqual(
    await (
      await worker.fetch(
        new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/api/alerts/config"),
        bothKeysEnv,
      )
    ).json(),
    { mode: "live", ready: true, vapidPublicKey: env.VAPID_PUBLIC_KEY },
  );
  // Stale setup returns 409 when billing mode changed (test setup submitted to live env) or VAPID key rotated.
  const modeMismatchRes = await post({ plan: "season_pass", setupId }, bothKeysEnv);
  assert.equal(modeMismatchRes.status, 409);
  assert.equal((await modeMismatchRes.json()).code, "setup_stale");
  const rotatedVapid = await makeVapidFixture();
  const rotatedEnv = {
    ...env,
    VAPID_PUBLIC_KEY: rotatedVapid.publicKey,
    VAPID_PRIVATE_KEY: rotatedVapid.pkcs8PrivateKey,
  };
  const vapidMismatchRes = await post({ plan: "season_pass", setupId }, rotatedEnv);
  assert.equal(vapidMismatchRes.status, 409);
  assert.equal((await vapidMismatchRes.json()).code, "setup_stale");

  // STRIPE_TEST_SECRET_KEY rejects non-test keys and invalid STRIPE_SECRET_KEY fails closed.
  const badTestKeyEnv = { ...env, STRIPE_TEST_SECRET_KEY: "sk_live_" + crypto.randomUUID() };
  assert.equal((await (await get("/api/alerts/config", badTestKeyEnv)).json()).ready, false);
  assert.equal((await post({ plan: "season_pass", setupId }, badTestKeyEnv)).status, 503);
  const badLiveKeyEnv = { ...env, STRIPE_SECRET_KEY: "invalid_key" };
  assert.equal((await (await get("/api/alerts/config", badLiveKeyEnv)).json()).ready, false);
  assert.equal((await post({ plan: "season_pass", setupId }, badLiveKeyEnv)).status, 503);

  // Rejects legacy channels, bad plans, bad setupId, out-of-grid pins, and SSRF push origins.
  for (const badCheckout of [
    { plan: "other", setupId },
    { plan: "season_pass", setupId: "not-a-uuid" },
    { plan: "season_pass", setupId: crypto.randomUUID() },
    { plan: "season_pass", setupId, channel: "Email", destination: "person@example.test" },
    { plan: "season_pass", setupId, channel: "Pushover", destination: "x".repeat(30) },
    { plan: "season_pass", setupId, channel: "Telegram", destination: "@sky" },
    { plan: "season_pass", setupId, channel: "Webhook", destination: "https://example.test/hook" },
  ]) {
    assert.equal((await post(badCheckout, env)).status, 400);
  }

  for (const badSetup of [
    {
      subscription: { ...sub.subscription, endpoint: "https://evil.example/push" },
      pins: ["57,-3"],
      aurora: 30,
      cloud: 25,
    },
    {
      subscription: { ...sub.subscription, endpoint: "https://127.0.0.1/push" },
      pins: ["57,-3"],
      aurora: 30,
      cloud: 25,
    },
    {
      subscription: { ...sub.subscription, keys: { ...sub.subscription.keys, p256dh: "AAAA" } },
      pins: ["57,-3"],
      aurora: 30,
      cloud: 25,
    },
    {
      subscription: { ...sub.subscription, keys: { ...sub.subscription.keys, auth: "AAAA" } },
      pins: ["57,-3"],
      aurora: 30,
      cloud: 25,
    },
    { subscription: sub.subscription, pins: ["39.9,0"], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: ["78.1,0"], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: ["55,-35.1"], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: ["55,45.1"], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: ["95,3"], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: [], aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: Array(6).fill("57,-3"), aurora: 30, cloud: 25 },
    { subscription: sub.subscription, pins: ["57,-3"], aurora: 101, cloud: 25 },
    { subscription: sub.subscription, pins: ["57,-3"], aurora: 30, cloud: 26 },
  ]) {
    assert.equal((await post(badSetup, env, "/api/alerts/register-push")).status, 400);
  }

  // Cross-origin, cross-site, oversized body, wrong content-type, wrong method, and rate limit guards.
  assert.equal(
    (await worker.fetch(new Request(origin + "/api/alerts/register-push", { method: "GET" }), env)).status,
    405,
  );
  assert.equal((await worker.fetch(new Request(origin + "/api/alerts/test", { method: "GET" }), env)).status, 405);
  assert.equal(
    (await worker.fetch(new Request(origin + "/api/alerts/update-push", { method: "GET" }), env)).status,
    405,
  );
  assert.equal((await worker.fetch(new Request(origin + "/api/checkout", { method: "GET" }), env)).status, 405);
  assert.equal(
    (await post({ plan: "season_pass", setupId }, env, "/api/checkout", { Origin: "https://evil.example" })).status,
    403,
  );
  assert.equal(
    (await post({ plan: "season_pass", setupId }, env, "/api/checkout", { "Sec-Fetch-Site": "cross-site" })).status,
    403,
  );
  assert.equal(
    (await post({ plan: "season_pass", setupId }, env, "/api/checkout", { "Content-Type": "text/plain" })).status,
    415,
  );
  assert.equal((await post({ plan: "season_pass", setupId, pad: "x".repeat(4200) }, env)).status, 413);

  // Unpaid or unknown tokens rejected on POST /api/alerts/test and POST /api/alerts/update-push.
  assert.equal((await post({ token: "not-a-uuid" }, env, "/api/alerts/test")).status, 400);
  assert.equal((await post({ token: crypto.randomUUID() }, env, "/api/alerts/test")).status, 401);
  assert.equal(
    (await post({ token: crypto.randomUUID(), subscription: sub.subscription }, env, "/api/alerts/update-push")).status,
    401,
  );

  // Rate limit enforces 429 + Retry-After.
  let hits = 0;
  const limitedEnv = {
    ...env,
    WAITLIST_LIMITER: {
      async limit() {
        hits++;
        return { success: hits <= 1 };
      },
    },
  };
  assert.equal(
    (
      await post(
        { subscription: sub.subscription, pins: ["57,-3"], aurora: 30, cloud: 25 },
        limitedEnv,
        "/api/alerts/register-push",
      )
    ).status,
    200,
  );
  const throttled = await post(
    { subscription: sub.subscription, pins: ["57,-3"], aurora: 30, cloud: 25 },
    limitedEnv,
    "/api/alerts/register-push",
  );
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "60");
  assert.equal((await post({ token: crypto.randomUUID() }, limitedEnv, "/api/alerts/test")).status, 429);
  assert.equal(
    (await post({ token: crypto.randomUUID(), subscription: sub.subscription }, limitedEnv, "/api/alerts/update-push"))
      .status,
    429,
  );

  // Undefined Stripe mode rejects webhook (400) and entitlement lookup (503).
  const noStripeEnv = { ...env };
  delete noStripeEnv.STRIPE_TEST_SECRET_KEY;
  assert.equal((await get("/api/entitlement?token=" + crypto.randomUUID(), noStripeEnv)).status, 503);
  const ts = Math.floor(Date.now() / 1000);
  const rawBody = JSON.stringify({
    type: "checkout.session.completed",
    livemode: false,
    data: { object: { id: "cs_test_1" } },
  });
  const sig = createHmac("sha256", noStripeEnv.STRIPE_WEBHOOK_SECRET).update(`${ts}.${rawBody}`).digest("hex");
  const modeMissingWebhook = await worker.fetch(
    new Request(origin + "/api/stripe/webhook", {
      method: "POST",
      headers: { "Stripe-Signature": `t=${ts},v1=${sig}` },
      body: rawBody,
    }),
    noStripeEnv,
  );
  assert.equal(modeMissingWebhook.status, 400);
  assert.equal(network.mock.callCount(), 0);
});

await test("paid unlock in Stripe test mode, opaque checkout metadata, real test alert, 410 reconnect and revocations", async (t) => {
  let now = start;
  t.mock.method(Date, "now", () => now);
  const { env, store, vapid, send, lookup, register } = await payments();
  const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/paid-user-9a2f");
  const { setupId, maskedEndpoint } = await register(sub, { pins: ["57.07,-3.66"], aurora: 30, cloud: 25 });
  assert.equal(maskedEndpoint, "fcm.googleapis.com (…9a2f)");

  // 1. Checkout sends Idempotency-Key and ONLY opaque setup_id + plan metadata to Stripe.
  const stripeCalls = [];
  const pushCalls = [];
  let pushStatus = 201;
  const stripeResponses = [
    Response.json({ url: "https://checkout.stripe.com/test-season", livemode: false }),
    Response.json({ url: "https://checkout.stripe.com/test-monthly", livemode: false }),
    Response.json({ url: "https://checkout.stripe.com/wrong-mode", livemode: true }),
    Response.json({ url: origin, livemode: false }),
    new Response("private stripe failure", { status: 500 }),
  ];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const href = String(url);
    if (href.startsWith("https://api.stripe.com/")) {
      if (options?.method === "GET") return new Response(null, { status: 404 });
      stripeCalls.push({ url, options });
      return stripeResponses.shift();
    }
    pushCalls.push({ url, options });
    return new Response(null, { status: pushStatus });
  });

  for (const [plan, amount, mode, expectedUrl] of [
    ["season_pass", "900", "payment", "https://checkout.stripe.com/test-season"],
    ["monthly_alerts", "500", "subscription", "https://checkout.stripe.com/test-monthly"],
  ]) {
    const res = await post({ plan, setupId }, env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { url: expectedUrl });
    const call = stripeCalls.at(-1);
    assert.equal(call.url, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(call.options.headers["Idempotency-Key"], `checkout-${setupId}-${plan}`);
    const body = call.options.body;
    assert.equal(body.get("line_items[0][price_data][unit_amount]"), amount);
    assert.equal(body.get("line_items[0][price_data][currency]"), "gbp");
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), mode === "subscription" ? "month" : null);
    assert.equal(body.get("mode"), mode);
    assert.equal(body.get("expires_at"), null, "expires_at must not be sent more than 24h before season end");
    assert.equal(body.get("metadata[plan]"), plan);
    assert.equal(body.get("metadata[setup_id]"), setupId);
    assert.equal(body.get("metadata[pins]"), null);
    assert.equal(body.get("metadata[destination]"), null);
    assert.equal(body.get("metadata[channel]"), null);
    assert.ok(!body.toString().includes(sub.subscription.endpoint));
    assert.ok(!body.toString().includes(sub.subscription.keys.p256dh));
  }
  for (let i = 0; i < 3; i++) {
    const badRes = await post({ plan: "season_pass", setupId }, env);
    assert.equal(badRes.status, 502);
    assert.doesNotMatch(await badRes.text(), /private stripe failure/);
  }

  // 2. Signed checkout.session.completed webhook unlocks entitlement & active alert.
  const seasonSession = {
    id: "cs_test_season_1",
    metadata: { plan: "season_pass", setup_id: setupId },
    currency: "gbp",
    amount_total: 900,
    mode: "payment",
    payment_status: "paid",
    payment_intent: "pi_test_season_1",
  };
  assert.equal((await lookup("session_id=" + seasonSession.id)).status, "pending");
  const concurrent = await Promise.all([
    send("checkout.session.completed", seasonSession, { age: 300 }),
    send("checkout.session.completed", seasonSession),
  ]);
  assert.deepEqual(
    concurrent.map((r) => r.status),
    [200, 200],
  );
  const access = await lookup("session_id=" + seasonSession.id);
  assert.equal(access.active, true);
  assert.equal(access.mode, "test");
  assert.equal(access.plan, "season_pass");
  assert.equal(access.channel, "Push");
  assert.equal(access.maskedEndpoint, "fcm.googleapis.com (…9a2f)");
  assert.equal(access.pushGone, false);
  assert.equal(access.expiresAt, "2027-04-30T23:59:59Z");
  assert.ok(!JSON.stringify(access).includes(sub.subscription.endpoint));
  assert.ok(store.has("alerts/active/" + access.token + ".json"));
  assert.deepEqual(await lookup("token=" + access.token), access);

  // 3. POST /api/alerts/test delivers a real RFC 8291 encrypted push with valid RFC 8292 VAPID JWT.
  const testRes = await post({ token: access.token }, env, "/api/alerts/test");
  assert.equal(testRes.status, 200);
  assert.deepEqual(await testRes.json(), { ok: true, status: 201, maskedEndpoint: "fcm.googleapis.com (…9a2f)" });
  assert.equal(pushCalls.length, 1);
  await verifyVapidAuthorization(
    pushCalls[0].options.headers["Authorization"],
    "https://fcm.googleapis.com",
    DEFAULT_VAPID_SUBJECT,
    vapid,
    now,
  );
  const decryptedTest = await decryptRfc8291(pushCalls[0].options.body, sub);
  assert.match(decryptedTest.title, /test alert/i);

  // 4. Push 410 marks subscription gone; subsequent test fails with 410 without network call; update-push restores it.
  pushStatus = 410;
  const goneRes = await post({ token: access.token }, env, "/api/alerts/test");
  assert.equal(goneRes.status, 410);
  assert.equal((await goneRes.json()).gone, true);
  assert.equal(pushCalls.length, 2);
  const cachedGoneRes = await post({ token: access.token }, env, "/api/alerts/test");
  assert.equal(cachedGoneRes.status, 410);
  assert.equal(pushCalls.length, 2, "gone subscription must not retry push endpoint");
  assert.equal((await lookup("token=" + access.token)).pushGone, true);

  // Replaying checkout.session.completed must NOT resurrect the gone push state.
  assert.equal((await send("checkout.session.completed", seasonSession)).status, 200);
  assert.equal((await lookup("token=" + access.token)).pushGone, true);

  // Update push subscription clears gone and restores delivery.
  const newSub = await makePushSubscriber("https://updates.push.services.mozilla.com/wpush/v2/reconnected-7c1e");
  const updateRes = await post(
    { token: access.token, subscription: newSub.subscription },
    env,
    "/api/alerts/update-push",
  );
  assert.equal(updateRes.status, 200);
  assert.deepEqual(await updateRes.json(), { ok: true, maskedEndpoint: "updates.push.services.mozilla.com (…7c1e)" });
  assert.equal((await lookup("token=" + access.token)).maskedEndpoint, "updates.push.services.mozilla.com (…7c1e)");
  assert.equal((await lookup("token=" + access.token)).pushGone, false);
  pushStatus = 201;
  const afterUpdateTest = await post({ token: access.token }, env, "/api/alerts/test");
  assert.equal(afterUpdateTest.status, 200);
  assert.equal(pushCalls.length, 3);
  assert.equal(pushCalls[2].url, newSub.subscription.endpoint);
  assert.match((await decryptRfc8291(pushCalls[2].options.body, newSub)).title, /test alert/i);

  // 5. Partial refund does NOT revoke; full charge.refunded revokes entitlement, deletes active alert, blocks test alert.
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_partial",
        payment_intent: "pi_test_season_1",
        amount: 900,
        amount_refunded: 200,
        refunded: false,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + access.token)).active, true);

  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_full",
        payment_intent: "pi_test_season_1",
        amount: 900,
        amount_refunded: 900,
        refunded: true,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + access.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + access.token + ".json"), false);
  assert.equal((await post({ token: access.token }, env, "/api/alerts/test")).status, 403);
  // Replaying checkout.session.completed after refund must NOT resurrect entitlement or active alert.
  assert.equal((await send("checkout.session.completed", seasonSession)).status, 200);
  assert.equal((await lookup("token=" + access.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + access.token + ".json"), false);

  // 6. Monthly subscription: delayed payment partial-write recovery, subscription.updated (canceled), subscription.deleted, and early tombstones.
  const monthlySession = {
    id: "cs_test_monthly_1",
    metadata: { plan: "monthly_alerts", setup_id: setupId },
    currency: "gbp",
    amount_total: 500,
    mode: "subscription",
    payment_status: "paid",
    subscription: "sub_test_monthly_1",
  };
  const origPut = env.SKY.put.bind(env.SKY);
  env.SKY.put = async (key, ...args) => {
    if (key.startsWith("alerts/active/")) throw Error("interrupted");
    return origPut(key, ...args);
  };
  assert.equal((await send("checkout.session.async_payment_succeeded", monthlySession)).status, 503);
  assert.equal((await lookup("session_id=" + monthlySession.id)).status, "pending");
  env.SKY.put = origPut;
  assert.equal((await send("checkout.session.async_payment_succeeded", monthlySession)).status, 200);
  const monthlyAccess = await lookup("session_id=" + monthlySession.id);
  assert.equal(monthlyAccess.active, true);
  assert.equal(monthlyAccess.plan, "monthly_alerts");
  assert.ok(store.has("alerts/active/" + monthlyAccess.token + ".json"));

  // Active subscription.updated keeps entitlement active; canceled revokes it.
  assert.equal(
    (await send("customer.subscription.updated", { id: "sub_test_monthly_1", status: "active" })).status,
    200,
  );
  assert.equal((await lookup("token=" + monthlyAccess.token)).active, true);
  assert.equal(
    (await send("customer.subscription.updated", { id: "sub_test_monthly_1", status: "canceled" })).status,
    200,
  );
  assert.equal((await lookup("token=" + monthlyAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + monthlyAccess.token + ".json"), false);
  assert.equal((await post({ token: monthlyAccess.token }, env, "/api/alerts/test")).status, 403);
  assert.equal((await send("checkout.session.async_payment_succeeded", monthlySession)).status, 200);
  assert.equal((await lookup("token=" + monthlyAccess.token)).status, "revoked");

  // Out-of-order early deletion & early refund tombstones prevent later activation.
  await send("customer.subscription.deleted", { id: "sub_test_early" });
  await send("checkout.session.completed", {
    ...monthlySession,
    id: "cs_test_early_sub",
    subscription: "sub_test_early",
  });
  assert.equal((await lookup("session_id=cs_test_early_sub")).status, "revoked");

  const earlyRefundEventId = "evt_test_early_refund_1";
  assert.equal(
    (
      await send(
        "charge.refunded",
        { id: "ch_early", payment_intent: "pi_test_early", refunded: true },
        { id: earlyRefundEventId },
      )
    ).status,
    503,
    "unresolved early refund must persist reconciliation record and return retryable 503",
  );
  assert.ok(store.has("reconcile/refund/" + earlyRefundEventId + ".json"));
  await send("checkout.session.completed", {
    ...seasonSession,
    id: "cs_test_early_refund",
    payment_intent: "pi_test_early",
  });
  assert.equal((await lookup("session_id=cs_test_early_refund")).status, "revoked");
  // Retrying charge.refunded now matches locally and returns 200.
  assert.equal(
    (
      await send(
        "charge.refunded",
        { id: "ch_early", payment_intent: "pi_test_early", refunded: true },
        { id: earlyRefundEventId },
      )
    ).status,
    200,
  );

  // Negative webhook payloads grant nothing (unpaid, wrong amount, wrong currency, wrong mode, wrong plan).
  const storeKeysBeforeNegative = store.size;
  for (const override of [
    { id: "cs_test_neg_1", payment_status: "unpaid" },
    { id: "cs_test_neg_2", amount_total: 1 },
    { id: "cs_test_neg_3", currency: "usd" },
    { id: "cs_test_neg_4", mode: "subscription" },
    { id: "cs_test_neg_5", metadata: { plan: "other", setup_id: setupId } },
  ]) {
    assert.equal((await send("checkout.session.completed", { ...seasonSession, ...override })).status, 200);
  }
  assert.equal(store.size, storeKeysBeforeNegative);

  // Paid webhook referencing a missing setup returns retryable 503 and redacts Checkout Session ID from logs.
  const warnLogs = [];
  t.mock.method(console, "warn", (...args) => warnLogs.push(args.join(" ")));
  const missingSetupEventId = "evt_test_missing_setup_1";
  assert.equal(
    (
      await send(
        "checkout.session.completed",
        {
          ...seasonSession,
          id: "cs_test_missing_setup",
          metadata: { plan: "season_pass", setup_id: crypto.randomUUID() },
        },
        { id: missingSetupEventId },
      )
    ).status,
    503,
  );
  const missingWarn = warnLogs.find((line) => line.includes("stripe.webhook.missing_setup"));
  assert.ok(missingWarn && missingWarn.includes(missingSetupEventId));
  assert.ok(!missingWarn.includes("cs_test_missing_setup"), "must never log full Checkout Session ID");

  // Mode mismatch rejects lookup & unsigned/stale webhooks grant nothing.
  for (const options of [{ missing: true }, { bad: true }, { age: 301 }, { age: -301 }, { livemode: true }])
    assert.equal((await send("checkout.session.completed", seasonSession, options)).status, 400);

  // Winter season pass sends fixed SEASON_END_UNIX only in final 24h (identical across retries), closes within 30m,
  // and records deduplicated reconciliation on late completion without logging Checkout Session ID.
  const passEndSec = Math.floor(Date.parse("2027-04-30T23:59:59Z") / 1000);
  now = (passEndSec - 7200) * 1000;
  stripeResponses.push(
    Response.json({ url: "https://checkout.stripe.com/capped-1", livemode: false }),
    Response.json({ url: "https://checkout.stripe.com/capped-2", livemode: false }),
  );
  assert.equal((await post({ plan: "season_pass", setupId }, env)).status, 200);
  const firstFinal24hExpiry = stripeCalls.at(-1).options.body.get("expires_at");
  assert.equal(firstFinal24hExpiry, String(passEndSec));
  now = (passEndSec - 6600) * 1000;
  assert.equal((await post({ plan: "season_pass", setupId }, env)).status, 200);
  assert.equal(
    stripeCalls.at(-1).options.body.get("expires_at"),
    firstFinal24hExpiry,
    "retry under same Idempotency-Key must send identical fixed expires_at",
  );
  now = (passEndSec - 1799) * 1000;
  assert.equal((await post({ plan: "season_pass", setupId }, env)).status, 400);
  // Late-completed season pass webhook records deduplicated reconciliation + expired entitlement without alerts/active.
  now = Date.parse("2027-05-01T00:00:05Z");
  const lateSession = {
    id: "cs_test_late_season",
    metadata: { plan: "season_pass", setup_id: setupId },
    currency: "gbp",
    amount_total: 900,
    mode: "payment",
    payment_status: "paid",
  };
  const lateEventId = "evt_test_late_season_1";
  assert.equal((await send("checkout.session.async_payment_succeeded", lateSession, { id: lateEventId })).status, 200);
  assert.equal((await send("checkout.session.async_payment_succeeded", lateSession, { id: lateEventId })).status, 200);
  const lateAccess = await lookup("session_id=" + lateSession.id);
  assert.equal(lateAccess.status, "expired");
  assert.equal(lateAccess.active, false);
  assert.equal(lateAccess.mode, "test");
  const lateSessionRecord = JSON.parse(store.get("entitlements/session-" + lateSession.id + ".json").value);
  assert.equal(store.has("alerts/active/" + lateSessionRecord.token + ".json"), false);
  assert.ok(store.has("reconcile/late-season/" + lateEventId + ".json"));
  const lateWarn = warnLogs.find((line) => line.includes("stripe.webhook.late_season_pass"));
  assert.ok(lateWarn && lateWarn.includes(lateEventId));
  assert.ok(!lateWarn.includes("cs_test_late_season"), "must never log full Checkout Session ID");

  // Season pass expiry boundary (2027-04-30T23:59:59Z + 1s) & subscription.updated unpaid status
  now = start;
  const expSession = {
    id: "cs_test_expiry_1",
    metadata: { plan: "season_pass", setup_id: setupId },
    currency: "gbp",
    amount_total: 900,
    mode: "payment",
    payment_status: "paid",
  };
  await send("checkout.session.completed", expSession);
  const expAccess = await lookup("session_id=" + expSession.id);
  now = Date.parse("2027-05-01T00:00:00Z") - 1;
  assert.equal((await lookup("token=" + expAccess.token)).active, true);
  now++;
  assert.equal((await lookup("token=" + expAccess.token)).status, "expired");
  assert.equal((await post({ token: expAccess.token }, env, "/api/alerts/test")).status, 403);

  now = start;
  const unpaidSession = {
    ...monthlySession,
    id: "cs_test_unpaid_upd",
    subscription: "sub_test_unpaid_upd",
  };
  await send("checkout.session.completed", unpaidSession);
  const unpaidAccess = await lookup("session_id=" + unpaidSession.id);
  assert.equal(unpaidAccess.active, true);
  assert.equal(
    (await send("customer.subscription.updated", { id: "sub_test_unpaid_upd", status: "unpaid" })).status,
    200,
  );
  assert.equal((await lookup("token=" + unpaidAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + unpaidAccess.token + ".json"), false);
});

await test("monthly subscription full refunds (first payment, renewal, Stripe API fallback, early refund & replay) revoke access", async (t) => {
  const now = start;
  t.mock.method(Date, "now", () => now);
  const { store, send, lookup, register } = await payments();
  const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/monthly-ref-5a5a");
  const { setupId } = await register(sub, { pins: ["57.07,-3.66"], aurora: 30, cloud: 25 });

  // 1) First-payment refund linked via invoice.paid (Checkout session has payment_intent: null).
  const firstMonthly = {
    id: "cs_test_m_first",
    metadata: { plan: "monthly_alerts", setup_id: setupId },
    currency: "gbp",
    amount_total: 500,
    mode: "subscription",
    payment_status: "paid",
    payment_intent: null,
    subscription: "sub_test_m_first",
    invoice: "in_test_m_first",
  };
  assert.equal((await send("checkout.session.completed", firstMonthly)).status, 200);
  const firstAccess = await lookup("session_id=" + firstMonthly.id);
  assert.equal(firstAccess.active, true);
  assert.equal(
    (
      await send("invoice.paid", {
        id: "in_test_m_first",
        parent: { subscription_details: { subscription: "sub_test_m_first" } },
        payments: { data: [{ payment: { payment_intent: "pi_test_m_first", charge: "ch_test_m_first" } }] },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_m_first",
        payment_intent: "pi_test_m_first",
        amount: 500,
        amount_refunded: 500,
        refunded: true,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + firstAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + firstAccess.token + ".json"), false);
  // Replaying checkout.session.completed or invoice.paid must NOT resurrect access.
  assert.equal((await send("checkout.session.completed", firstMonthly)).status, 200);
  assert.equal((await lookup("token=" + firstAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + firstAccess.token + ".json"), false);

  // 2) Renewal payment refund linked via invoice.payment_succeeded.
  const renewMonthly = {
    ...firstMonthly,
    id: "cs_test_m_renew",
    subscription: "sub_test_m_renew",
    invoice: "in_test_m_init",
  };
  assert.equal((await send("checkout.session.completed", renewMonthly)).status, 200);
  const renewAccess = await lookup("session_id=" + renewMonthly.id);
  assert.equal(
    (
      await send("invoice.payment_succeeded", {
        id: "in_test_m_renewal_2",
        subscription: "sub_test_m_renew",
        payment_intent: "pi_test_m_renewal_2",
        charge: "ch_test_m_renewal_2",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_m_renewal_2",
        payment_intent: "pi_test_m_renewal_2",
        refunded: true,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + renewAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + renewAccess.token + ".json"), false);

  // 3) Missed invoice webhook: charge.refunded resolves subscription via valid Stripe API endpoints (and returns 503 on transient failure).
  const apiMonthly = {
    ...firstMonthly,
    id: "cs_test_m_api",
    subscription: "sub_test_m_api",
    invoice: null,
  };
  assert.equal((await send("checkout.session.completed", apiMonthly)).status, 200);
  const apiAccess = await lookup("session_id=" + apiMonthly.id);
  const stripeLookupUrls = [];
  let stripeLookupDown = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    stripeLookupUrls.push(href);
    if (stripeLookupDown) return new Response("upstream error", { status: 503 });
    const parsed = new URL(href);
    if (parsed.pathname === "/v1/invoice_payments") {
      // Stripe /v1/invoice_payments only accepts payment[type]=payment_intent & payment[payment_intent], never charge.
      assert.equal(parsed.searchParams.get("payment[type]"), "payment_intent");
      assert.equal(parsed.searchParams.get("payment[charge]"), null);
      if (parsed.searchParams.get("payment[payment_intent]") === "pi_test_m_api") {
        return Response.json({ data: [{ invoice: "in_test_m_api_lookup" }] });
      }
      return Response.json({ data: [] });
    }
    if (parsed.pathname === "/v1/charges/ch_test_m_chonly") {
      return Response.json({ id: "ch_test_m_chonly", invoice: "in_test_m_local_linked" });
    }
    if (parsed.pathname === "/v1/charges/ch_test_m_unres") {
      return Response.json({ id: "ch_test_m_unres", invoice: "in_test_m_404" });
    }
    if (parsed.pathname === "/v1/invoices/in_test_m_api_lookup") {
      return Response.json({
        id: "in_test_m_api_lookup",
        parent: { subscription_details: { subscription: "sub_test_m_api" } },
      });
    }
    return new Response(null, { status: 404 });
  });
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_m_api",
        payment_intent: "pi_test_m_api",
        refunded: true,
      })
    ).status,
    503,
    "transient Stripe invoice lookup failure must return 503 for retry",
  );
  assert.equal((await lookup("token=" + apiAccess.token)).active, true);
  stripeLookupDown = false;
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_m_api",
        payment_intent: "pi_test_m_api",
        refunded: true,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + apiAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + apiAccess.token + ".json"), false);
  assert.ok(
    stripeLookupUrls.some((u) =>
      u.includes("/v1/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=pi_test_m_api&limit=1"),
    ),
  );

  // 3b) Charge-only refund (no payment_intent) uses GET /v1/charges/<ch> and checks local R2 entitlements/in-* FIRST
  // so a Stripe /v1/invoices/<id> 404 still revokes access!
  const localInvMonthly = {
    ...firstMonthly,
    id: "cs_test_m_local_inv",
    subscription: "sub_test_m_local_inv",
    invoice: "in_test_m_local_linked",
  };
  assert.equal((await send("checkout.session.completed", localInvMonthly)).status, 200);
  const localInvAccess = await lookup("session_id=" + localInvMonthly.id);
  assert.equal(localInvAccess.active, true);
  assert.equal(
    (
      await send("charge.refunded", {
        id: "ch_test_m_chonly",
        payment_intent: null,
        invoice: null,
        refunded: true,
      })
    ).status,
    200,
  );
  assert.equal((await lookup("token=" + localInvAccess.token)).status, "revoked");
  assert.equal(store.has("alerts/active/" + localInvAccess.token + ".json"), false);
  assert.ok(stripeLookupUrls.some((u) => u.endsWith("/v1/charges/ch_test_m_chonly")));
  assert.ok(!stripeLookupUrls.some((u) => u.includes("/v1/invoices/in_test_m_local_linked")));

  // 3c) Unresolvable full refund (invoice 404 and no local mapping) persists reconciliation record and returns 503.
  const unresEventId = "evt_test_unres_refund_1";
  assert.equal(
    (
      await send(
        "charge.refunded",
        { id: "ch_test_m_unres", payment_intent: null, invoice: null, refunded: true },
        { id: unresEventId },
      )
    ).status,
    503,
  );
  assert.ok(store.has("reconcile/refund/" + unresEventId + ".json"));

  // 4) Early refund arriving before invoice.paid & checkout.session.completed persists reconciliation (503),
  // reconciles immediately on invoice.paid + checkout, and returns 200 on retry.
  const earlyMonthlyEventId = "evt_test_m_early_1";
  assert.equal(
    (
      await send(
        "charge.refunded",
        {
          id: "ch_test_m_early",
          payment_intent: "pi_test_m_early",
          refunded: true,
        },
        { id: earlyMonthlyEventId },
      )
    ).status,
    503,
  );
  assert.ok(store.has("reconcile/refund/" + earlyMonthlyEventId + ".json"));
  assert.equal(
    (
      await send("invoice.paid", {
        id: "in_test_m_early",
        subscription: "sub_test_m_early",
        payment_intent: "pi_test_m_early",
        charge: "ch_test_m_early",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send("checkout.session.completed", {
        ...firstMonthly,
        id: "cs_test_m_early",
        subscription: "sub_test_m_early",
        invoice: "in_test_m_early",
      })
    ).status,
    200,
  );
  assert.equal((await lookup("session_id=cs_test_m_early")).status, "revoked");
  assert.equal(
    (
      await send(
        "charge.refunded",
        {
          id: "ch_test_m_early",
          payment_intent: "pi_test_m_early",
          refunded: true,
        },
        { id: earlyMonthlyEventId },
      )
    ).status,
    200,
  );
});

await test("dispatchAlerts evaluates darkness at dispatch now, enforces 6h cooldown, handles 410/5xx, skips revoked/expired/unpaid, and paginates R2", async (t) => {
  const { env, store, vapid, send, lookup, register, getListCalls } = await payments();
  const resolvedVapid = await resolveVapidConfig(env);

  // Pick a winter dusk hour for Cairngorms (57.07, -3.66) where top-of-hour is twilight (sun > -18)
  // and +45 minutes later is full astronomical darkness (sun <= -18).
  const baseDay = Date.UTC(2026, 11, 28, 17, 0);
  let twilightTop = baseDay;
  while (!(sun(57.07, -3.66, twilightTop) > -18 && sun(57.07, -3.66, twilightTop + 45 * 60000) <= -18)) {
    twilightTop += 3600000;
  }
  const darkNow = twilightTop + 45 * 60000;
  assert.ok(sun(57.07, -3.66, twilightTop) > -18);
  assert.ok(sun(57.07, -3.66, darkNow) <= -18);

  const liveSnapshot = {
    start: twilightTop,
    mode: "live",
    observed: new Date(twilightTop).toISOString(),
    kpObserved: twilightTop,
    metUpdated: twilightTop,
    kp: 5,
    field: Array(81 * 39).fill(55),
    places: [{ name: "Cairngorms", lat: 57.07, lon: -3.66, updated: twilightTop, cloud: Array(49).fill(10) }],
  };

  // Seed 5 subscribers so R2 pageSize=2 must follow truncated/cursor across multiple pages:
  // 1) activeA (healthy, triggers)
  // 2) activeB (transient 503 then recovers on next tick)
  // 3) goneUser (returns 410 -> marked gone, skipped on next tick)
  // 4) expiredUser (pass expired -> deleted, never sent)
  // 5) unpaidOrphan (no entitlement record -> deleted, never sent)
  // 6) corruptedRecord (bad JSON -> isolated, does not abort others)
  const subA = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/user-a-1111");
  const subB = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/user-b-2222");
  const subGone = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/user-g-3333");
  const subExpired = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/user-e-4444");
  const subUnpaid = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/user-u-5555");

  const grantUser = async (sub, id, pi) => {
    const { setupId } = await register(sub, { pins: ["57.07,-3.66"], aurora: 30, cloud: 25 });
    t.mock.method(Date, "now", () => darkNow);
    await send("checkout.session.completed", {
      id,
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
      payment_intent: pi,
    });
    return lookup("session_id=" + id);
  };

  const accessA = await grantUser(subA, "cs_test_disp_a", "pi_test_disp_a");
  const accessB = await grantUser(subB, "cs_test_disp_b", "pi_test_disp_b");
  const accessGone = await grantUser(subGone, "cs_test_disp_g", "pi_test_disp_g");
  const accessExpired = await grantUser(subExpired, "cs_test_disp_e", "pi_test_disp_e");
  // Force accessExpired to already be expired
  for (const key of [
    "entitlements/token-" + accessExpired.token + ".json",
    "alerts/active/" + accessExpired.token + ".json",
  ]) {
    const obj = JSON.parse(store.get(key).value);
    obj.expiresAt = new Date(twilightTop - 5000).toISOString();
    await env.SKY.put(key, JSON.stringify(obj));
  }
  // Orphaned active alert with no entitlement record
  const unpaidToken = crypto.randomUUID();
  await env.SKY.put(
    "alerts/active/" + unpaidToken + ".json",
    JSON.stringify({
      token: unpaidToken,
      sessionId: "cs_test_unpaid",
      plan: "season_pass",
      livemode: false,
      status: "active",
      subscriptionId: null,
      paymentIntentId: null,
      expiresAt: null,
      setupId: crypto.randomUUID(),
      subscription: subUnpaid.subscription,
      maskedEndpoint: "fcm.googleapis.com (…5555)",
      pins: ["57.07,-3.66"],
      aurora: 30,
      cloud: 25,
      createdAt: new Date(darkNow).toISOString(),
    }),
  );
  // Corrupted JSON entry to verify per-subscriber error isolation
  await env.SKY.put("alerts/active/corrupted.json", "{not-json");

  const delivered = [];
  let bShouldFail = true;
  const mockFetcher = async (url, init) => {
    delivered.push({ url, init });
    if (url === subGone.subscription.endpoint) return new Response(null, { status: 410 });
    if (url === subB.subscription.endpoint && bShouldFail) return new Response(null, { status: 503 });
    return new Response(null, { status: 201 });
  };

  // First check: at twilightTop (sun > -18), ZERO alerts fire even though aurora=55% and cloud=10%.
  const twilightSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: twilightTop,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(twilightSummary.sent, 0);
  assert.equal(delivered.length, 0);
  // Pagination traversed all pages (6 keys / pageSize 2 => 3 list calls)
  assert.ok(getListCalls() >= 3, "dispatchAlerts must paginate R2 list cursor");
  // Expired & unpaid entries were cleaned up
  assert.equal(store.has("alerts/active/" + accessExpired.token + ".json"), false);
  assert.equal(store.has("alerts/active/" + unpaidToken + ".json"), false);

  // Second check: at darkNow (45 min after top-of-hour, sun <= -18), A succeeds, B gets 503, Gone gets 410.
  const firstRun = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: darkNow,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(firstRun.sent, 1);
  assert.equal(firstRun.failed, 1);
  assert.equal(firstRun.gone, 1);
  const msgA = delivered.find((d) => d.url === subA.subscription.endpoint);
  assert.ok(msgA);
  await verifyVapidAuthorization(
    msgA.init.headers["Authorization"],
    "https://fcm.googleapis.com",
    DEFAULT_VAPID_SUBJECT,
    vapid,
    darkNow,
  );
  const plainA = await decryptRfc8291(msgA.init.body, subA);
  assert.match(plainA.title, /Cairngorms/);
  assert.match(plainA.body, /55% aurora.*10% cloud/);
  assert.equal(plainA.url, "/?spot=cairngorms");

  // 410 marked gone in state; B did NOT get cooldown set.
  assert.equal(JSON.parse(store.get("alerts/state/" + accessGone.token + ".json").value).gone, true);
  assert.equal(JSON.parse(store.get("alerts/state/" + accessB.token + ".json").value).lastSentByPin, undefined);

  // Third check: 5 minutes later, B recovers (no cooldown on 5xx), A is still on 6h cooldown, Gone is skipped.
  bShouldFail = false;
  delivered.length = 0;
  const retryRun = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: darkNow + 5 * 60000,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(retryRun.sent, 1);
  assert.deepEqual(
    delivered.map((d) => d.url),
    [subB.subscription.endpoint],
  );

  // Fourth check: 5h59m after darkNow, A is still blocked by 6h cooldown.
  delivered.length = 0;
  const stillCooling = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: darkNow + 6 * 3600000 - 60000,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(stillCooling.sent, 0);
  assert.equal(delivered.length, 0);

  // Fifth check: at +6h00m (with dark sky at 00:45 UTC), A fires again!
  const sixHoursLater = darkNow + 6 * 3600000;
  assert.ok(sun(57.07, -3.66, sixHoursLater) <= -18);
  const afterCooldown = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: sixHoursLater,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(afterCooldown.sent, 1);
  assert.deepEqual(
    delivered.map((d) => d.url),
    [subA.subscription.endpoint],
  );

  // Revoke A via refund and verify at an astronomically dark eligible tick (next night, sun <= -18)
  // that an active paid control (B) DOES receive a push while revoked A receives none!
  await send("charge.refunded", { id: "ch_rev_a", payment_intent: "pi_test_disp_a", refunded: true });
  const nextNightDark = darkNow + 24 * 3600000;
  assert.ok(sun(57.07, -3.66, nextNightDark) <= -18, "revocation verification tick must be astronomically dark");
  delivered.length = 0;
  const afterRevoke = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
    now: nextNightDark,
    mode: "test",
    fetcher: mockFetcher,
  });
  assert.equal(afterRevoke.sent, 1, "active control subscriber B must fire at the dark tick");
  assert.deepEqual(
    delivered.map((d) => d.url),
    [subB.subscription.endpoint],
  );
  assert.equal(store.has("alerts/active/" + accessA.token + ".json"), false);
});

await test("dispatchAlerts prevents multi-pin revocation race, overlapping tick double-sends, stale 410s, and swallowed R2 failures", async (t) => {
  const darkNow = Date.UTC(2026, 11, 28, 22, 15);
  assert.ok(sun(57.07, -3.66, darkNow) <= -18);
  assert.ok(sun(60.32, -1.25, darkNow) <= -18);
  t.mock.method(Date, "now", () => darkNow);

  const liveSnapshot = {
    start: Date.UTC(2026, 11, 28, 22, 0),
    mode: "live",
    observed: new Date(darkNow).toISOString(),
    kpObserved: darkNow,
    metUpdated: darkNow,
    kp: 5,
    field: Array(81 * 39).fill(55),
    places: [
      { name: "Cairngorms", lat: 57.07, lon: -3.66, updated: darkNow, cloud: Array(49).fill(10) },
      { name: "Shetland", lat: 60.32, lon: -1.25, updated: darkNow, cloud: Array(49).fill(10) },
      { name: "Orkney", lat: 58.98, lon: -2.96, updated: darkNow, cloud: Array(49).fill(10) },
    ],
  };

  // 0) Threshold boundaries: just outside aurora (minAurora - 1) and cloud (maxCloud + 1) MUST NOT fire, exact boundary fires.
  {
    const { env, send, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const subLowAurora = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/bound-aurora-1111");
    const subHighCloud = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/bound-cloud-2222");
    const subExact = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/bound-exact-3333");
    for (const [id, sub, aurora, cloud] of [
      ["cs_test_bound_a", subLowAurora, 56, 25], // snapshot aurora=55 === minAurora - 1
      ["cs_test_bound_c", subHighCloud, 30, 9], // snapshot cloud=10 === maxCloud + 1
      ["cs_test_bound_ok", subExact, 55, 10], // exact inclusive match
    ]) {
      const { setupId } = await register(sub, { pins: ["57.07,-3.66"], aurora, cloud });
      await send("checkout.session.completed", {
        id,
        metadata: { plan: "season_pass", setup_id: setupId },
        currency: "gbp",
        amount_total: 900,
        mode: "payment",
        payment_status: "paid",
      });
    }
    const sentUrls = [];
    const boundSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      fetcher: async (url) => {
        sentUrls.push(String(url));
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(boundSummary.sent, 1);
    assert.deepEqual(sentUrls, [subExact.subscription.endpoint]);
  }

  // 1) Multi-pin single R2 write (staying within R2's 1-write/sec-per-key limit) + revocation during claim + mid-batch revocation.
  {
    const { env, send, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const sub3 = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/three-pin-3333");
    const { setupId } = await register(sub3, {
      pins: ["57.07,-3.66", "60.32,-1.25", "58.98,-2.96"],
      aurora: 30,
      cloud: 25,
    });
    await send("checkout.session.completed", {
      id: "cs_test_3pins",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    let statePutCount = 0;
    const origPut = env.SKY.put.bind(env.SKY);
    env.SKY.put = async (key, ...args) => {
      if (key.startsWith("alerts/state/")) statePutCount++;
      return origPut(key, ...args);
    };
    const threePinSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      fetcher: async () => new Response(null, { status: 201 }),
    });
    assert.equal(threePinSummary.sent, 3);
    assert.equal(statePutCount, 1, "3 matching pins succeeding with 2xx must write alerts/state once total");
  }

  // 1b) Revocation landing during the single claim write halts even pin 1 before transport.
  {
    const { env, send, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/claim-rev-4444");
    const { setupId } = await register(sub, { pins: ["57.07,-3.66", "60.32,-1.25"], aurora: 30, cloud: 25 });
    await send("checkout.session.completed", {
      id: "cs_test_claim_rev",
      metadata: { plan: "monthly_alerts", setup_id: setupId },
      currency: "gbp",
      amount_total: 500,
      mode: "subscription",
      payment_status: "paid",
      subscription: "sub_test_claim_rev",
    });
    const origPut = env.SKY.put.bind(env.SKY);
    env.SKY.put = async (key, ...args) => {
      const res = await origPut(key, ...args);
      if (key.startsWith("alerts/state/")) {
        await send("customer.subscription.deleted", { id: "sub_test_claim_rev" });
      }
      return res;
    };
    let pushedDuringClaimRev = 0;
    const claimRevSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      fetcher: async () => {
        pushedDuringClaimRev++;
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(pushedDuringClaimRev, 0, "revocation during claim write must stop push before transport");
    assert.equal(claimRevSummary.sent, 0);
  }

  // 1c) Multi-pin revocation race: revocation during pin 1 halts pin 2.
  {
    const { env, send, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/multipin-1234");
    const { setupId } = await register(sub, { pins: ["57.07,-3.66", "60.32,-1.25"], aurora: 30, cloud: 25 });
    await send("checkout.session.completed", {
      id: "cs_test_multipin",
      metadata: { plan: "monthly_alerts", setup_id: setupId },
      currency: "gbp",
      amount_total: 500,
      mode: "subscription",
      payment_status: "paid",
      subscription: "sub_test_multipin",
    });
    let sentCount = 0;
    const summary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      fetcher: async () => {
        sentCount++;
        // Revoke subscription while pin 1 push is in flight.
        await send("customer.subscription.deleted", { id: "sub_test_multipin" });
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(sentCount, 1, "pin 2 must NOT send after mid-batch revocation");
    assert.equal(summary.sent, 1);
  }

  // 2) Overlapping ticks cannot double-send the same pin.
  {
    const { env, send, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/overlap-5678");
    const { setupId } = await register(sub, { pins: ["57.07,-3.66"], aurora: 30, cloud: 25 });
    await send("checkout.session.completed", {
      id: "cs_test_overlap",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    let sendCount = 0;
    const slowFetcher = async () => {
      sendCount++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(null, { status: 201 });
    };
    const [r1, r2] = await Promise.all([
      dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, { now: darkNow, mode: "test", fetcher: slowFetcher }),
      dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, { now: darkNow, mode: "test", fetcher: slowFetcher }),
    ]);
    assert.equal(sendCount, 1, "overlapping ticks must only send once");
    assert.equal(r1.sent + r2.sent, 1);
  }

  // 3) Concurrent reconnects use unique UUID generations + ETag CAS, and stale 410 cannot disable newer browser subscription.
  {
    const { env, store, send, lookup, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const oldSub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/stale-old-aaaa");
    const freshSubA = await makePushSubscriber("https://updates.push.services.mozilla.com/wpush/v2/stale-new-bbbb");
    const freshSubB = await makePushSubscriber("https://push.services.mozilla.com/wpush/v2/stale-new-cccc");
    const { setupId } = await register(oldSub, { pins: ["57.07,-3.66"], aurora: 30, cloud: 25 });
    await send("checkout.session.completed", {
      id: "cs_test_stale410",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    const access = await lookup("session_id=cs_test_stale410");
    const initialGen = JSON.parse(store.get("alerts/active/" + access.token + ".json").value).subscriptionVersion;
    assert.match(initialGen, /^[0-9a-f-]{36}$/i);

    await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      cleanupRetryDelayMs: 0,
      fetcher: async () => {
        // Two concurrent reconnects race while the old endpoint returns 410.
        const [updA, updB] = await Promise.all([
          post({ token: access.token, subscription: freshSubA.subscription }, env, "/api/alerts/update-push"),
          post({ token: access.token, subscription: freshSubB.subscription }, env, "/api/alerts/update-push"),
        ]);
        assert.equal(updA.status, 200);
        assert.equal(updB.status, 200);
        return new Response(null, { status: 410 });
      },
    });
    const finalAlert = JSON.parse(store.get("alerts/active/" + access.token + ".json").value);
    assert.notEqual(finalAlert.subscriptionVersion, initialGen);
    assert.match(finalAlert.subscriptionVersion, /^[0-9a-f-]{36}$/i);
    assert.equal((await lookup("token=" + access.token)).pushGone, false, "stale 410 must not mark new version gone");
    const deliveredFresh = [];
    const nextRun = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow + 5 * 60000,
      mode: "test",
      fetcher: async (url) => {
        deliveredFresh.push(url);
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(nextRun.sent, 1);
    assert.deepEqual(deliveredFresh, [finalAlert.subscription.endpoint]);
  }

  // 4) Cleanup write failure after 2xx preserves pin 1 cooldown and counts/logs failure; unreadable state fails closed.
  {
    const { env, store, send, lookup, register } = await payments();
    const resolvedVapid = await resolveVapidConfig(env);
    const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/cleanup-fail-9999");
    const { setupId } = await register(sub, { pins: ["57.07,-3.66", "60.32,-1.25"], aurora: 30, cloud: 25 });
    await send("checkout.session.completed", {
      id: "cs_test_cleanup_fail",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    const access = await lookup("session_id=cs_test_cleanup_fail");
    const errorLogs = [];
    t.mock.method(console, "error", (...args) => errorLogs.push(args.join(" ")));
    let statePuts = 0;
    const origPut = env.SKY.put.bind(env.SKY);
    env.SKY.put = async (key, ...args) => {
      if (key.startsWith("alerts/state/")) {
        statePuts++;
        if (statePuts >= 2) throw new Error("r2 cleanup write 429");
      }
      return origPut(key, ...args);
    };
    let pushCall = 0;
    const cleanupFailSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow,
      mode: "test",
      cleanupRetryDelayMs: 0,
      fetcher: async () => {
        pushCall++;
        // Pin 1 succeeds (201), Pin 2 fails transiently (503) -> triggers follow-up cleanup write which fails.
        return new Response(null, { status: pushCall === 1 ? 201 : 503 });
      },
    });
    assert.equal(cleanupFailSummary.sent, 1);
    assert.ok(cleanupFailSummary.failed >= 2, "must count both push failure and cleanup write failure");
    assert.ok(errorLogs.some((line) => line.includes("alerts.dispatch.state_cleanup_failed")));
    // Pin 1 stayed on 6h cooldown in R2 (does not spam on next tick).
    const savedState = JSON.parse(store.get("alerts/state/" + access.token + ".json").value);
    assert.equal(savedState.lastSentByPin["57.07,-3.66"], darkNow);

    // Corrupted / unreadable alerts/state body fails closed on BOTH dispatchAlerts and sendTestAlert!
    env.SKY.put = origPut;
    await env.SKY.put("alerts/state/" + access.token + ".json", "{corrupted-json");
    let corruptPushes = 0;
    const corruptSummary = await dispatchAlerts(env.SKY, liveSnapshot, resolvedVapid, {
      now: darkNow + 7 * 3600000,
      mode: "test",
      fetcher: async () => {
        corruptPushes++;
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(corruptPushes, 0, "corrupted alert state must fail closed");
    assert.equal(corruptSummary.failed, 1);
    assert.equal((await post({ token: access.token }, env, "/api/alerts/test")).status, 503);
  }
});

await test("worker.scheduled dispatches real Web Push alerts in test and live modes and halts when not ready", async (t) => {
  const darkTime = Date.UTC(2026, 11, 28, 22, 15);
  const hourStart = Date.UTC(2026, 11, 28, 22, 0);
  t.mock.method(Date, "now", () => darkTime);

  let activeEndpoints = new Set();
  let activePushed = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const href = String(url);
    const isoTime = new Date(darkTime).toISOString();
    if (activeEndpoints.has(href)) {
      activePushed.push({ href, init });
      return new Response(null, { status: 201 });
    }
    if (href.includes("ovation"))
      return Response.json({
        "Observation Time": isoTime,
        "Forecast Time": new Date(darkTime + 45 * 60000).toISOString(),
        coordinates: Array.from({ length: 81 * 39 }, (_, i) => [
          ((i % 81) - 35 + 360) % 360,
          40 + Math.floor(i / 81),
          50,
        ]),
      });
    if (href.includes("planetary")) return Response.json([{ estimated_kp: 5, time_tag: isoTime }]);
    if (href.includes("rtsw_mag")) return Response.json([{ time_tag: isoTime, bz_gsm: -6, source: "ACE" }]);
    if (href.includes("rtsw_wind"))
      return Response.json([{ time_tag: isoTime, proton_speed: 450, proton_density: 4.2, source: "DSCOVR" }]);
    return Response.json({
      properties: {
        meta: { updated_at: isoTime },
        timeseries: Array.from({ length: 49 }, (_, h) => ({
          time: new Date(hourStart + h * H).toISOString(),
          data: { instant: { details: { cloud_area_fraction: 8 } } },
        })),
      },
    });
  });

  // 1) Test-mode scheduled dispatch succeeds.
  {
    const { env, send, register } = await payments();
    const sub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/scheduled-user-88aa");
    const { setupId } = await register(sub, { pins: ["57.07,-3.66"], aurora: 35, cloud: 20 });
    await send("checkout.session.completed", {
      id: "cs_test_sched_1",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    activeEndpoints = new Set([sub.subscription.endpoint]);
    activePushed = [];
    await worker.scheduled({}, env);
    assert.equal(activePushed.length, 1);
    const decrypted = await decryptRfc8291(activePushed[0].init.body, sub);
    assert.match(decrypted.title, /Cairngorms/);
    assert.match(decrypted.body, /50% aurora.*8% cloud/);
  }

  // 2) Live-mode scheduled dispatch works when BOTH STRIPE_SECRET_KEY (sk_live_) and STRIPE_TEST_SECRET_KEY are set.
  {
    const { env, send, register } = await payments({ STRIPE_SECRET_KEY: "sk_live_" + crypto.randomUUID() });
    const liveSub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/scheduled-live-99bb");
    const { setupId } = await register(liveSub, { pins: ["57.07,-3.66"], aurora: 35, cloud: 20 });
    assert.equal(
      (
        await send(
          "checkout.session.completed",
          {
            id: "cs_live_sched_1",
            metadata: { plan: "season_pass", setup_id: setupId },
            currency: "gbp",
            amount_total: 900,
            mode: "payment",
            payment_status: "paid",
          },
          { livemode: true },
        )
      ).status,
      200,
    );
    activeEndpoints = new Set([liveSub.subscription.endpoint]);
    activePushed = [];
    await worker.scheduled({}, env);
    assert.equal(activePushed.length, 1);
    assert.equal(activePushed[0].href, liveSub.subscription.endpoint);
  }

  // 3) Each readiness failure is tested against a FRESH eligible (non-cooldown) subscriber and halts dispatch.
  for (const mutate of [
    (e) => {
      delete e.STRIPE_TEST_SECRET_KEY;
    },
    (e) => {
      e.STRIPE_SECRET_KEY = "not_a_stripe_key";
    },
    (e) => {
      delete e.STRIPE_WEBHOOK_SECRET;
    },
    (e) => {
      delete e.VAPID_PRIVATE_KEY;
    },
  ]) {
    const { env, send, register } = await payments();
    const freshSub = await makePushSubscriber("https://fcm.googleapis.com/fcm/send/sched-unready-77cc");
    const { setupId } = await register(freshSub, { pins: ["57.07,-3.66"], aurora: 35, cloud: 20 });
    await send("checkout.session.completed", {
      id: "cs_test_sched_unready",
      metadata: { plan: "season_pass", setup_id: setupId },
      currency: "gbp",
      amount_total: 900,
      mode: "payment",
      payment_status: "paid",
    });
    const brokenEnv = { ...env };
    mutate(brokenEnv);
    activeEndpoints = new Set([freshSub.subscription.endpoint]);
    activePushed = [];
    await worker.scheduled({}, brokenEnv);
    assert.equal(activePushed.length, 0, "fresh eligible subscriber must not fire when readiness is incomplete");
  }
});
await test("social preview tags, 1200x630 PNG card and favicon", async () => {
  const origin = "https://clearsky-aurora.matthewjohnston89.workers.dev";
  const html = await (await get("/")).text();
  const head = html.slice(0, html.indexOf("</head>"));
  for (const tag of [
    'property="og:title"',
    'property="og:description"',
    'property="og:type" content="website"',
    `property="og:url" content="${origin}/"`,
    `property="og:image" content="${origin}/og.png"`,
    'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:title"',
    'name="twitter:description"',
    `name="twitter:image" content="${origin}/og.png"`,
    'rel="icon"',
  ]) {
    assert.ok(head.includes(tag), "missing " + tag);
  }
  const png = await get("/og.png");
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");
  const bytes = new Uint8Array(await png.arrayBuffer());
  assert.ok(bytes.length > 1000 && bytes.length < 250_000, "Keep the 1200 × 630 preview below 250 KB");
  assert.deepEqual(Array.from(bytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16), 1200);
  assert.equal(view.getUint32(20), 630);
  const headPng = await worker.fetch(new Request(origin + "/og.png", { method: "HEAD" }), {});
  assert.equal(headPng.status, 200);
  assert.equal(headPng.headers.get("content-type"), "image/png");
  const ico = await get("/favicon.ico");
  assert.equal(ico.status, 200);
  assert.match(ico.headers.get("content-type"), /image\/(x-icon|vnd.microsoft.icon)/);
  assert.ok((await ico.arrayBuffer()).byteLength > 100);
  const svg = await get("/favicon.svg");
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get("content-type"), /image\/svg\+xml/);
});

await test("WebGPU cold load paints the land basemap and aurora/cloud overlay", async () => {
  const { createServer } = await import("vite");
  const { chromium } = await import("playwright");
  const port = Number(process.env.E2E_PORT ?? 5194);
  const server = await createServer({ server: { port, strictPort: true } });
  await server.listen();
  const browser = await chromium.launch({
    args: [
      "--enable-unsafe-webgpu",
      "--enable-features=Vulkan",
      "--use-angle=swiftshader",
      "--use-webgpu-adapter=swiftshader",
    ],
  });
  try {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const page = await browser.newPage({ viewport });
      await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
      await page.goto("http://localhost:" + port + "/", { waitUntil: "networkidle" });
      await page.waitForFunction(
        () =>
          document.getElementById("status")?.textContent?.includes("Live") ||
          document.getElementById("status")?.textContent?.includes("Demo"),
      );
      await page.locator("#markers button").first().waitFor();
      const sample = async (id) =>
        page.evaluate((id) => {
          const canvas = document.getElementById(id);
          let ctx;
          try {
            ctx = canvas.getContext("2d");
          } catch {
            ctx = null;
          }
          if (!ctx) return { readable: false };
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let opaque = 0;
          let colored = 0;
          let n = 0;
          const colors = new Set();
          for (let i = 0; i < data.length; i += 16) {
            n++;
            if (data[i + 3] > 0) opaque++;
            if (data[i] || data[i + 1] || data[i + 2]) colored++;
            colors.add(data[i] + "," + data[i + 1] + "," + data[i + 2]);
          }
          return { readable: true, opaque: opaque / n, colored: colored / n, distinct: colors.size };
        }, id);
      const initial = await sample("land");
      assert.ok(initial.opaque > 0.95, "land transparent before device loss");
      assert.ok(initial.distinct > 20, "coast missing before device loss");
      // A healthy WebGPU context cannot also be read as 2D. Exercise real device loss after presentation.
      await page.evaluate(async () => {
        const canvas = document.getElementById("air");
        const device = canvas.getContext("webgpu")?.getConfiguration()?.device;
        if (!device) return;
        await device.queue.onSubmittedWorkDone();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        device.destroy();
        await device.lost;
      });
      await page.waitForFunction(() => Boolean(document.getElementById("air").getContext("2d")));
      const stats = {
        adapter: await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())),
        land: await sample("land"),
        air: await sample("air"),
      };
      assert.equal(stats.adapter, true, "WebGPU adapter missing");
      assert.equal(stats.land.readable, true);
      assert.ok(stats.land.opaque > 0.95, "land transparent on cold load: " + JSON.stringify(stats.land));
      assert.ok(stats.land.distinct > 20, "land has no coast/terrain detail: " + JSON.stringify(stats.land));
      assert.equal(stats.air.readable, true, "overlay canvas not readable after fallback");
      assert.ok(stats.air.colored > 0.5, "aurora/cloud overlay missing: " + JSON.stringify(stats.air));
      assert.ok(stats.air.distinct > 20, "overlay lacks variation: " + JSON.stringify(stats.air));
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
});

await test("the stylesheet loads both local WOFF2 faces by URL", async () => {
  const css = await (await get("/style.css")).text();
  assert.doesNotMatch(css, /base64,/i);
  for (const face of ["paper-mono", "instrument-sans"]) {
    const path = "/fonts/" + face + ".woff2";
    assert.ok(css.includes(path));
    for (const method of ["GET", "HEAD"]) {
      const response = await worker.fetch(new Request(origin + path, { method }), {});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "font/woff2");
      const data = await response.arrayBuffer();
      if (method === "HEAD") assert.equal(data.byteLength, 0);
      else assert.equal(new TextDecoder().decode(data.slice(0, 4)), "wOF2");
    }
  }
});
await test("solar wind uses valid recent GSM and plasma samples independently", async (t) => {
  t.mock.method(Date, "now", () => start);
  const stamp = (age) => new Date(start - age * 60000).toISOString().slice(0, 19);
  const goodWind = { time_tag: stamp(4), proton_speed: 414.5, proton_density: 5.6, source: "DSCOVR" };
  const inactiveWind = { ...goodWind, time_tag: stamp(2), active: false, proton_speed: 499, source: "ACE" };
  let realtime = true;
  let legacy = true;
  let wind = [
    { ...goodWind, time_tag: stamp(31) },
    inactiveWind,
    goodWind,
    { ...goodWind, time_tag: stamp(1), proton_speed: -1 },
    { ...goodWind, time_tag: stamp(0), proton_density: null },
    { ...goodWind, time_tag: stamp(-1) },
  ];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("rtsw_wind_1m.json")) return Response.json(wind);
    if (url.endsWith("rtsw_mag_1m.json") && realtime)
      return Response.json([
        { time_tag: stamp(15), bz_gsm: 1.2, active: true },
        { time_tag: stamp(1), bz_gsm: 0, active: true, source: "ACE" },
        { time_tag: stamp(0), bz_gsm: -17.5, active: false },
        { time_tag: stamp(0), bz_gsm: -6.3, overall_quality: 1 },
      ]);
    if (url.endsWith("mag-1-day.json") && legacy)
      return Response.json([
        ["time_tag", "bz_gsm"],
        [stamp(15), "1.2"],
        [stamp(2), "-4.33"],
        [stamp(1), null],
      ]);
    return new Response(null, { status: 503 });
  });
  const bz = async () => (await get("/api/bz")).json();
  assert.deepEqual(await bz(), {
    bz: 0,
    observed: start - 60000,
    bzSource: "ACE",
    speed: 414.5,
    density: 5.6,
    windObserved: start - 4 * 60000,
    source: "DSCOVR",
  });
  realtime = false;
  wind = [inactiveWind, { ...inactiveWind, time_tag: stamp(3) }];
  assert.deepEqual(await bz(), {
    bz: -4.33,
    observed: start - 2 * 60000,
    bzSource: null,
    speed: 499,
    density: 5.6,
    windObserved: start - 2 * 60000,
    source: "ACE",
  });
  legacy = false;
  wind = [{ ...inactiveWind, time_tag: stamp(30) }];
  assert.deepEqual(await bz(), {
    bz: null,
    observed: null,
    bzSource: null,
    speed: null,
    density: null,
    windObserved: null,
    source: null,
  });
});

import { base, hub, locations, report } from "./reports.mjs";
await test("discovery publishes every report and only dates real observations", async (t) => {
  t.mock.method(Date, "now", () => start);
  const robots = await (await get("/robots.txt")).text();
  for (const bot of [
    "Googlebot",
    "Bingbot",
    "OAI-SearchBot",
    "ChatGPT-User",
    "Claude-SearchBot",
    "Claude-User",
    "PerplexityBot",
    "GPTBot",
    "ClaudeBot",
    "Google-Extended",
    "*",
  ])
    assert.ok(robots.includes("User-agent: " + bot + "\nAllow: /\n"));
  assert.ok(robots.includes("Sitemap: " + base + "/sitemap.xml"));
  const llms = await get("/llms.txt");
  assert.equal(llms.status, 200);
  const index = await llms.text();
  assert.ok(index.length < 1200);
  for (const part of [base + hub, "/api/live", "/api/grid", "/api/bz", "NOAA SWPC", "MET Norway"])
    assert.ok(index.includes(part));
  assert.match(index, /[Cc]heck .*mode.*live.*[Oo]nly .*demo.*simulated/s);
  assert.doesNotMatch(index, /Demo data is simulated/);
  for (const part of [
    base + "/tonight/edinburgh",
    "planetary_k_index_1m.json",
    "SOLAR1",
    "rtsw_wind_1m.json",
    "ovation_aurora_latest.json",
    "locationforecast/2.0/",
  ])
    assert.ok(index.includes(part), part);
  const xml = await (await report("/sitemap.xml")).text();
  assert.equal(xml.match(/<loc>/g).length, 27);
  for (const path of ["/", hub, ...locations])
    assert.ok(xml.includes("<loc>" + base + path + "</loc><lastmod>" + new Date(start).toISOString() + "</lastmod>"));
  assert.doesNotMatch(await (await report("/sitemap.xml", "GET", "demo")).text(), /lastmod/);
});
await test("server pages expose real observations, links and structured data without hydration", async (t) => {
  t.mock.method(Date, "now", () => start);
  for (const path of ["/", hub, ...locations]) {
    const head = await report(path, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const res = await report(path);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('rel="canonical" href="' + base + path + '"'));
    for (const tag of [
      "description",
      "og:title",
      "og:type",
      "og:url",
      "og:image",
      "og:description",
      "twitter:card",
      "twitter:title",
      "twitter:description",
      "twitter:image",
    ])
      assert.ok(html.includes('"' + tag + '" content="'));
    const graph = metadata(html);
    assert.deepEqual(
      graph.map((x) => x["@type"]),
      ["Organization", "WebSite", "WebPage", path === "/" ? "SoftwareApplication" : "Dataset", "BreadcrumbList"],
    );
    assert.equal(graph[2].url, base + path);
    for (const attr of ["og:image:alt", "twitter:image:alt"]) {
      const alt = html.split('"' + attr + '" content="')[1]?.split('"')[0];
      assert.match(alt, /aurora over snowy hills.*Find tonight’s clear-sky aurora window/i);
      assert.doesNotMatch(alt, /map of the UK/);
    }
    assert.doesNotMatch(html, /FAQPage/);
    if (path === "/") continue;
    assert.doesNotMatch(html, /<script(?! type="application\/ld\+json")/);
    assert.match(html, /<h1>Can .+?tonight\?<\/h1><p class="answer">Aurora possible/);
    for (const text of [
      "<dd>42%</dd>",
      "<dd>12%</dd>",
      "<dd>2.7/9</dd>",
      "Moon illumination",
      "Astronomical darkness",
      "Cloud and darkness outlook",
      "2026-12-28 21:58:00 UTC",
      "NOAA SWPC OVATION",
      "SOLAR1",
      "MET Norway Locationforecast 2.0",
      'href="/"',
    ])
      assert.ok(html.includes(text), path + " missing " + text);
    assert.match(html, /<tbody>.+22:00.+23:00.+00:00/);
    if (path === hub) for (const link of locations) assert.ok(html.includes('href="' + link + '"'));
    else {
      assert.ok(html.includes('href="' + hub + '"'));
      assert.ok(locations.some((link) => link !== path && html.includes('href="' + link + '"')));
    }
  }
  const outage = await (await report(hub, "GET", "demo")).text();
  assert.match(outage, /Live readings are unavailable/);
  assert.doesNotMatch(outage, /<dd>|<tbody>/);
  assert.equal((await get("/tonight/missing")).status, 404);
});

await test("UK recommendation follows a clear aurora chance even when London has less cloud", async (t) => {
  t.mock.method(Date, "now", () => start);
  const readings = {
    field: Array(3159).fill(0),
    places: [
      { name: "London", lat: 51.51, lon: -0.13, cloud: Array(49).fill(2) },
      { name: "Orkney", lat: 59, lon: -3.1, cloud: Array(49).fill(15) },
    ],
  };
  readings.field[(59 - 40) * 81 + 32] = 40;
  const page = async (path) => (await report(path, "GET", "live", readings)).text();
  const html = await page("/");
  assert.match(html, /id="summary">[^<]*Orkney[^<]*22:00 GMT/);
  assert.match(html, /Best chance tonight<.+id="bestName">Orkney</);
  assert.match(await page(hub), /Best chance tonight[^<]*Orkney.+href="\/\?spot=orkney&amp;hour=1798495200000"/);
  readings.field.fill(1);
  for (const path of ["/", hub, "/tonight/london"]) {
    const quiet = await page(path);
    assert.match(quiet, /Aurora unlikely/);
    assert.doesNotMatch(quiet, /Aurora possible/);
  }
  assert.match(await page("/"), /Clearest dark spell tonight<.+id="bestName">London</);
});

await test("UK clocks distinguish both 01:00 hours, with UTC reserved for sources", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2027, 9, 31));
  const html = await (await report("/tonight/london")).text();
  assert.match(html, /01:00 BST.+01:00 GMT/);
  assert.match(html, /2027-10-31 00:00:00 UTC/);
});

await test("four-hour cloud data is normal. Status reports each source and warns at six hours", async (t) => {
  t.mock.method(Date, "now", () => start);
  for (const path of ["/", hub]) {
    const html = await (await report(path, "GET", "live", { metUpdated: start - 4 * H })).text();
    assert.match(html, /NOAA 1m ago.+MET Norway 4h ago/);
    assert.doesNotMatch(html, /Stale/);
    assert.match(
      await (await report(path, "GET", "live", { metUpdated: start - 6 * H })).text(),
      /Stale MET Norway 6h ago/,
    );
  }
});

await test("reports redirect to their canonical path and missing pages offer a list and a map", async () => {
  for (const [path, target] of [
    ["/tonight/London/", "/tonight/london"],
    [hub + "/", hub],
    ["/TONIGHT/ORKNEY", "/tonight/orkney"],
    ["/Aurora-Tonight-UK/?ref=sky", hub + "?ref=sky"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await report(path, method);
      assert.equal(response.status, 301);
      assert.equal(response.headers.get("location"), target);
      assert.equal(await response.text(), "");
    }
  }
  for (const path of ["/tonight", "/tonight/missing", "/unknown", "/TONIGHT/Missing/"]) {
    const response = await get(path);
    assert.equal(response.status, 404);
    assert.match(response.headers.get("content-type"), /text\/html/);
    const html = await response.text();
    assert.match(html, /<title>Page not found .+ClearSky Aurora/);
    assert.match(html, /name="robots" content="noindex"/);
    assert.match(html, /href="\/tonight\/london"/);
    assert.match(html, /href="\/"/);
    const head = await report(path, "HEAD");
    assert.equal(head.status, 404);
    assert.equal(await head.text(), "");
  }
});

await test("a past darkness window is not described as a night with no darkness", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2027, 0, 1, 6));
  const html = await (await report("/tonight/lofoten")).text();
  assert.match(html, /Full darkness has ended/);
  assert.match(html, /16:35 GMT to 05:45 GMT/);
});

await test("a qualifying aurora chance wins even if a single-digit chance has less cloud", () => {
  const data = forecast(9, 0);
  const north = { lat: 59, lon: -3, cloud: Array(49).fill(24) };
  data.places.push(north);
  assert.equal(outlook(data, data.places).label, "Aurora unlikely");
  data.field[(59 - 40) * 81 + 32] = 10;
  const result = outlook(data, data.places);
  assert.equal(result.label, "Aurora possible");
  assert.equal(result.pin, north);
});

function januarySky(t) {
  t.mock.method(Date, "now", () => Date.UTC(2027, 0, 1, 16, 9));
  const field = Array(3159).fill(0);
  field[19 * 81 + 32] = 1;
  field[20 * 81 + 34] = 1;
  return {
    field,
    observed: "2027-01-01T16:03:00Z",
    forecast: "2027-01-01T16:49:00Z",
    kpObserved: Date.UTC(2027, 0, 1, 16, 7),
    metUpdated: Date.UTC(2027, 0, 1, 13, 18, 48),
    places: [
      {
        name: "London",
        lat: 51.51,
        lon: -0.13,
        cloud: Array.from({ length: 49 }, (_, i) => (i === 7 ? 2 : 69)),
        updated: Date.UTC(2027, 0, 1, 13, 18, 48),
      },
      { name: "Shetland", lat: 60.32, lon: -1.25, cloud: Array(49).fill(65), updated: Date.UTC(2027, 0, 1, 15, 28, 5) },
    ],
  };
}
function metadata(html) {
  return JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1])["@graph"];
}
await test("the UK answer and sharing cards distinguish tied peaks from a clear place with zero chance", async (t) => {
  const readings = januarySky(t);
  for (const path of ["/", hub]) {
    const html = await (await report(path, "GET", "live", readings)).text();
    const description = html.match(/name="description" content="([^"]+)"/)[1];
    assert.match(
      description,
      /Aurora unlikely.*UK peak.*1%.*Orkney and Shetland.*Clearest dark spell tonight.*London.*0%.*23:00 GMT.*2%/,
    );
    for (const tag of ["og:description", "twitter:description"])
      assert.ok(html.includes('"' + tag + '" content="' + description + '"'));
    const graph = metadata(html);
    assert.equal(graph[2].description, graph[3].description);
    assert.match(graph[3].description, /Aurora unlikely.*Orkney and Shetland.*London.*0%/);
    const answer = html
      .split("<body")[1]
      .split("<script")[0]
      .replace(/<[^>]+>/g, " ");
    assert.match(answer, /Aurora unlikely.*1%.*Orkney and Shetland.*London.*0%.*23:00 GMT.*2%/s);
    assert.doesNotMatch(answer, /Aurora possible|Best chance tonight/);
    if (path === "/") {
      assert.match(html, /<button id="best"[^>]*\bhidden\b/);
      assert.doesNotMatch(html, /id="target"[^>]*>London</);
    }
    if (path === hub) {
      assert.equal(graph[3].spatialCoverage, "United Kingdom");
      const local = graph[3].variableMeasured.find((v) => v.name === "Aurora probability");
      assert.equal(local.value, 1);
      assert.match(local.description, /Orkney|Shetland/);
      assert.doesNotMatch(local.description, /London/);
      assert.equal(graph[3].variableMeasured.find((v) => v.name === "UK peak aurora probability").value, 1);
    }
  }
});

await test("a local lead dates the aurora forecast and limits later visibility to unchanged activity", async (t) => {
  const readings = januarySky(t);
  const page = async () => (await report("/tonight/shetland", "GET", "live", readings)).text();
  const html = await page();
  const lead = html.match(/<p class="answer">(.+?)<\/p>/s)[1];
  assert.match(lead, /Shetland.*1%.*valid for 1 Jan 16:49 GMT.*assumes unchanged aurora activity/s);
  assert.match(html, /<h2>Cloud and darkness outlook<\/h2>.*unchanged aurora activity.*<table>/s);
  assert.match(metadata(html)[3].description, /valid for 1 Jan 16:49 GMT.*assumes unchanged aurora activity/);
  readings.forecast = null;
  const legacy = await page();
  assert.match(legacy, /forecast time is unavailable/i);
  assert.doesNotMatch(legacy, /valid for 1 Jan 16:03 GMT|Invalid Date/);
});

await test("reports identify local and oldest MET inputs, observation times, validity and measured values", async (t) => {
  const readings = januarySky(t);
  for (const path of [hub, "/tonight/shetland", "/tonight/edinburgh"]) {
    const html = await (await report(path, "GET", "live", readings)).text();
    const sources = html.split("<h2>Sources</h2>")[1].replace(/<[^>]+>/g, "");
    assert.match(sources, /OVATION observed 2027-01-01 16:03:00 UTC.*valid for 2027-01-01 16:49:00 UTC/s);
    assert.match(sources, /Kp index observed 2027-01-01 16:07:00 UTC/);
    assert.match(sources, /SOLAR1 observed 2027-01-01 15:59:30 UTC/);
    assert.match(sources, /Oldest MET Norway grid input.*13:18:48 UTC/);
    if (path.endsWith("shetland")) assert.match(sources, /Shetland updated .*15:28:05 UTC/);
    if (path.endsWith("edinburgh")) assert.match(sources, /updates range from .*13:18:48 UTC to .*15:28:05 UTC/);
    const graph = metadata(html);
    const dataset = graph[3];
    assert.equal(graph[2].dateModified, "2027-01-01T16:07:00.000Z");
    assert.equal(dataset.dateModified, graph[2].dateModified);
    assert.equal(dataset.isBasedOn.length, 4);
    for (const part of ["ovation_aurora_latest", "planetary_k_index_1m", "rtsw_wind_1m", "locationforecast"])
      assert.ok(dataset.isBasedOn.some((s) => s.url.includes(part)));
    const aurora = dataset.isBasedOn.find((s) => s.url.includes("ovation"));
    assert.equal(aurora.dateModified, "2027-01-01T16:03:00.000Z");
    assert.equal(aurora.temporalCoverage, "2027-01-01T16:49:00.000Z");
    const measures = Object.fromEntries(dataset.variableMeasured.map((m) => [m.name, m.value]));
    assert.equal(measures["Kp index"], 2.7);
    assert.equal(measures["Moon illumination"], 39);
    if (path.endsWith("shetland")) {
      assert.equal(measures["Aurora probability"], 1);
      assert.equal(measures["Cloud opacity"], 65);
      assert.equal(
        dataset.isBasedOn.find((s) => s.url.includes("locationforecast")).dateModified,
        "2027-01-01T15:28:05.000Z",
      );
    }
  }
});

await test("home links every report and renders the requested pin and hour in the first response", async (t) => {
  const readings = januarySky(t);
  const page = async (query) => (await report("/" + query, "GET", "live", readings)).text();
  const home = await page("");
  for (const link of locations) assert.ok(home.includes('href="' + link + '"'), link);
  assert.match(home, /Oldest inputs.*NOAA 9m ago.*MET Norway 3h ago/);
  for (const [query, place, cloud, hour] of [
    ["?spot=Shetland", "Shetland", 65, null],
    ["?spot=london&hour=7", "London", 2, Date.UTC(2027, 0, 1, 23)],
    ["?spot=london&hour=1798844400000", "London", 2, 1798844400000],
  ]) {
    const html = await page(query);
    assert.ok(html.includes('rel="canonical" href="' + base + '/"'));
    const details = html.match(/<div id="details">(.+?)<div id="overview"/s)[1];
    assert.ok(details.includes(">" + place + "</h2>"));
    assert.match(details, place === "Shetland" ? /Cloud all night/ : /Clear skies, no aurora expected/);
    assert.ok(details.includes('href="/tonight/' + place.toLowerCase() + (hour == null ? '"' : "?hour=" + hour + '"')));
    assert.match(html, new RegExp('id="cVal">' + cloud + "%"));
    assert.match(html, /id="mVal">\d+%/);
    assert.ok(metadata(html)[3].description.includes(place));
  }
  assert.doesNotMatch(await page("?spot=invalid"), /\/tonight\/invalid/);
});

await test("report and home links preserve a valid forecast hour while canonical stays clean", async (t) => {
  const now = Date.UTC(2027, 0, 1, 16);
  t.mock.method(Date, "now", () => now);
  const cloud = Array(49).fill(40);
  cloud[0] = 70;
  cloud[4] = 90;
  cloud[6] = 5;
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const future = now + 4 * H;
  const page = async (path) => (await report(path, "GET", "live", readings)).text();
  assert.equal(linkedHour(new URLSearchParams({ hour: future.toString() }), now), 4);
  assert.equal(linkedHour(new URLSearchParams({ hour: new Date(future).toISOString() }), now), 4);
  assert.equal(linkedHour(new URLSearchParams({ hour: "invalid" }), now), null);
  for (const [hour, expected] of [
    [future.toString(), String(future)],
    [new Date(future).toISOString(), new Date(future).toISOString()],
  ]) {
    const html = await page("/tonight/edinburgh?hour=" + hour);
    assert.match(html, /<p class="answer">Cloud blocked<span>.*1 Jan 2027.*Cloud opacity is 90% at 20:00 GMT/s);
    assert.match(html, /Cloud opacity<\/dt>\s*<dd>90%<\/dd>/);
    assert.match(html, /Aurora probability<\/dt>\s*<dd>42%<\/dd>/);
    assert.match(html, /Moon illumination<\/dt>\s*<dd>37%<\/dd>/);
    assert.match(html, /Cloud and moon for <time datetime="2027-01-01T20:00:00.000Z">1 Jan 20:00 GMT<\/time>/);
    assert.ok(html.includes('<link rel="canonical" href="' + base + '/tonight/edinburgh"'));
    assert.doesNotMatch(html, /<link rel="canonical" href="[^"]+\?/);
    assert.ok(html.includes('href="/?spot=edinburgh&amp;hour=' + expected + '"'));
    assert.doesNotMatch(html, /Best chance tonight in Edinburgh/);
    const home = await page("/?spot=edinburgh&hour=" + hour);
    assert.ok(home.includes('href="/tonight/edinburgh?hour=' + expected + '"'));
    assert.ok(home.includes('<link rel="canonical" href="' + base + '/"'));
  }
  for (const hour of ["999", "invalid", "", String(now + 49 * H), String(now - H)]) {
    const res = await report("/tonight/edinburgh?hour=" + hour, "GET", "live", readings);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<p class="answer">Aurora possible<span>.*Cloud opacity is 70% at 16:00 GMT/s);
    assert.match(html, /Cloud opacity<\/dt>\s*<dd>70%<\/dd>/);
    assert.match(html, /The linked hour is unavailable\. Showing the default outlook instead\./);
    assert.ok(html.includes('<link rel="canonical" href="' + base + '/tonight/edinburgh"'));
    assert.doesNotMatch(html, /<link rel="canonical" href="[^"]+\?/);
  }
  const current = await page("/tonight/edinburgh?hour=0");
  assert.match(current, /<p class="answer">Not fully dark<span>/);
  assert.match(current, /Cloud opacity<\/dt>\s*<dd>70%<\/dd>/);
  assert.doesNotMatch(current, /The linked hour is unavailable/);
  assert.ok(current.includes('href="/?spot=edinburgh&amp;hour=' + now + '"'));
  const defaultReportHtml = await page("/tonight/edinburgh");
  assert.doesNotMatch(defaultReportHtml, /The linked hour is unavailable/);
  assert.match(defaultReportHtml, /<h1>Can I see the Northern Lights from Edinburgh tonight\?<\/h1>/);
  const tomorrow = await page("/tonight/edinburgh?hour=" + (now + 30 * H));
  assert.match(tomorrow, /<title>Can I see the Northern Lights from Edinburgh on 2 Jan 2027\?<\/title>/);
  assert.match(tomorrow, /<h1>Can I see the Northern Lights from Edinburgh on 2 Jan 2027\?<\/h1>/);
  assert.doesNotMatch(tomorrow, /<h1>[^<]*tonight/i);
  assert.equal(await page(hub + "?hour=" + future), await page(hub), "The UK outlook must ignore the hour query");
  assert.equal(await page(hub + "?hour=invalid"), await page(hub));
  const unavailable = await (await report("/tonight/edinburgh?hour=999", "GET", "demo")).text();
  assert.match(unavailable, /The linked hour is unavailable\./);
  assert.doesNotMatch(unavailable, /Showing the default outlook instead/);
  assert.match(unavailable, /Live readings are unavailable\. Check again shortly\./);
  const defaultHome = await page("/?spot=edinburgh");
  assert.ok(defaultHome.includes('href="/tonight/edinburgh"'));
  assert.doesNotMatch(defaultHome, /href="\/tonight\/edinburgh\?hour=/);
  const cloudy = { ...readings, places: [{ ...readings.places[0], cloud: Array(49).fill(100) }] };
  const cloudyPage = async (path) => (await report(path, "GET", "live", cloudy)).text();
  const defaultReport = await cloudyPage("/tonight/edinburgh");
  assert.match(defaultReport, /Cloud all night/);
  assert.ok(defaultReport.includes('class="map-link" href="/?spot=edinburgh"'));
  assert.doesNotMatch(defaultReport, /class="map-link" href="[^"]*hour=/);
  assert.ok(
    (await cloudyPage("/tonight/edinburgh?hour=" + future)).includes(
      'class="map-link" href="/?spot=edinburgh&amp;hour=' + future + '"',
    ),
  );
});

await test("place reports show the selected night when data covers it and label tonight otherwise", async (t) => {
  const now = Date.UTC(2027, 0, 1, 16);
  t.mock.method(Date, "now", () => now);
  const cloud = Array(49).fill(40);
  cloud[4] = 90;
  cloud[28] = 5;
  cloud[48] = 30;
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const page = async (path) => (await report(path, "GET", "live", readings)).text();
  const rows = (html) => {
    const table = html.match(/<table>([\s\S]*?)<\/table>/)?.[1] ?? "";
    return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((match) =>
      match[1]
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  };
  const tomorrow = await page("/tonight/edinburgh?hour=" + (now + 28 * H));
  assert.match(tomorrow, /<h1>Can I see the Northern Lights from Edinburgh on 2 Jan 2027\?<\/h1>/);
  assert.match(tomorrow, /<p class="answer">Aurora possible<span>.*Cloud opacity is 5% at 20:00 GMT/s);
  assert.match(tomorrow, /Astronomical darkness for the night of 2 Jan <time>/);
  assert.match(tomorrow, /For the night of 2 Jan\./);
  assert.doesNotMatch(tomorrow, /For tonight, 1 Jan\./);
  const tomorrowTable = rows(tomorrow);
  assert.ok(
    tomorrowTable.some((row) => row.startsWith("20:00 GMT 5% ")),
    JSON.stringify(tomorrowTable),
  );
  assert.ok(tomorrowTable.some((row) => row.includes("3 Jan 00:00 GMT")));
  assert.ok(!tomorrowTable.some((row) => row.includes("2 Jan 00:00 GMT")));

  const later = await page("/tonight/edinburgh?hour=" + (now + 48 * H));
  assert.match(later, /<h1>Can I see the Northern Lights from Edinburgh on 3 Jan 2027\?<\/h1>/);
  assert.match(later, /Cloud opacity is 30% at 16:00 GMT/);
  assert.match(later, /Astronomical darkness tonight, 1 Jan <time>/);
  assert.match(later, /For tonight, 1 Jan\./);
  assert.doesNotMatch(later, /For the night of 3 Jan/);
  const laterTable = rows(later);
  assert.ok(
    laterTable.some((row) => row.startsWith("20:00 GMT 90% ")),
    JSON.stringify(laterTable),
  );
  assert.ok(laterTable.some((row) => row.includes("2 Jan 00:00 GMT")));
  assert.ok(!laterTable.some((row) => row.includes("3 Jan")));
});

await test("report night boundaries follow 23 and 25 hour UK clock-change nights", async (t) => {
  let clock = Date.UTC(2027, 2, 27, 16);
  t.mock.method(Date, "now", () => clock);
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud: Array(49).fill(40), updated: clock }],
  };
  const spring = await (await report("/tonight/edinburgh?hour=" + (clock + 19 * H), "GET", "live", readings)).text();
  assert.match(spring, /<h1>Can I see the Northern Lights from Edinburgh on 28 Mar 2027\?<\/h1>/);
  clock = Date.UTC(2027, 9, 30, 16);
  const autumn = await (await report("/tonight/edinburgh?hour=" + (clock + 19 * H), "GET", "live", readings)).text();
  assert.match(autumn, /<h1>Can I see the Northern Lights from Edinburgh tonight\?<\/h1>/);
});

await test("terrain downloads separately from the map script", async () => {
  const script = await (await get("/map.js")).arrayBuffer();
  assert.ok(script.byteLength < 50_000, "Keep terrain out of the map module");
  const terrain = await get("/relief.jpg");
  assert.equal(terrain.headers.get("content-type"), "image/jpeg");
  assert.deepEqual([...new Uint8Array(await terrain.arrayBuffer(), 0, 3)], [255, 216, 255]);
});

await test("visitor P2 fixes: tonight wording, non-zero UK highlight, and non-green clear-dark chart tokens", async (t) => {
  t.mock.method(Date, "now", () => start);
  const belfastHour = start + 2 * H;

  // 1. All-zero UK aurora: clearest dark spell explicitly says "tonight" on home and local report.
  const allZero = {
    field: Array(3159).fill(0),
    places: [
      {
        name: "Belfast",
        lat: 54.6,
        lon: -5.93,
        cloud: Array.from({ length: 49 }, (_, i) => (i === 2 ? 4 : 80)),
      },
      { name: "Shetland", lat: 60.32, lon: -1.25, cloud: Array(49).fill(85) },
    ],
  };
  const zeroHome = await (await report("/", "GET", "live", allZero)).text();
  assert.match(zeroHome, /id="bestTitle">Clearest dark spell tonight</);
  assert.match(zeroHome, /id="bestName">Belfast</);
  assert.doesNotMatch(zeroHome, /Clearest dark spell(?! tonight)/);
  const belfastReport = await (await report("/tonight/belfast", "GET", "live", allZero)).text();
  assert.match(belfastReport, /Clearest dark spell tonight in Belfast/);
  assert.ok(
    belfastReport.includes('href="/?spot=belfast&amp;hour=' + belfastHour + '"'),
    "local report preserves report-hour URL",
  );

  // 2a. Clear northern single-digit aurora beats clearer 0%-aurora Belfast.
  const northClearField = Array(3159).fill(0);
  northClearField[(60 - 40) * 81 + (-1 + 35)] = 5;
  const northClear = {
    field: northClearField,
    places: [
      { name: "Belfast", lat: 54.6, lon: -5.93, cloud: Array(49).fill(2) },
      { name: "Shetland", lat: 60.32, lon: -1.25, cloud: Array(49).fill(18) },
    ],
  };
  const clearHome = await (await report("/", "GET", "live", northClear)).text();
  assert.match(clearHome, /id="bestTitle">Best clear spell tonight</);
  assert.match(clearHome, /id="bestName">Shetland</);
  assert.match(clearHome, /id="target"[^>]*>Shetland</);
  const clearHub = await (await report(hub, "GET", "live", northClear)).text();
  assert.match(clearHub, /<h2>Shetland readings<\/h2>/);
  assert.ok(clearHub.includes('href="/?spot=shetland&amp;hour=' + start + '"'));
  const clearBelfastReport = await (await report("/tonight/belfast", "GET", "live", northClear)).text();
  assert.ok(
    clearBelfastReport.includes('href="/?spot=belfast&amp;hour=' + start + '"'),
    "local Belfast report still keeps its own report-hour URL",
  );

  // 2b. Cloudy northern aurora still prevents highlighting 0%-aurora Belfast.
  const northCloudy = {
    field: northClearField,
    places: [
      { name: "Belfast", lat: 54.6, lon: -5.93, cloud: Array(49).fill(2) },
      { name: "Shetland", lat: 60.32, lon: -1.25, cloud: Array(49).fill(65) },
    ],
  };
  const cloudyHome = await (await report("/", "GET", "live", northCloudy)).text();
  assert.match(cloudyHome, /<button id="best"[^>]*\bhidden\b/);
  assert.match(cloudyHome, /id="target"[^>]*>Shetland</);
  assert.doesNotMatch(cloudyHome, /id="bestName">Belfast</);
  const cloudyHub = await (await report(hub, "GET", "live", northCloudy)).text();
  assert.match(cloudyHub, /<h2>Shetland readings<\/h2>/);
  assert.ok(cloudyHub.includes('href="/?spot=shetland"'));
  assert.doesNotMatch(cloudyHub, /href="\/\?spot=belfast/);

  // 3. Chart and report clear-and-dark tokens must not use green (reserved for aurora).
  const style = await (await get("/style.css")).text();
  const clearHex = style.match(/--chart-clear:\s*#([0-9a-f]{6})/i)?.[1];
  assert.ok(clearHex, "expected hex token for --chart-clear");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(clearHex.slice(i, i + 2), 16));
  assert.ok(!(g > r + 4 && g > b + 4), `--chart-clear (#${clearHex}) must not be green`);
  const reportCss = await (await get("/report.css")).text();
  assert.doesNotMatch(reportCss, /\.report\s+\.clear\s*\{[^}]*var\(--ink\)/);
});
