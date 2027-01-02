import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.cloudflare/output/v1/workers/default/bundle/index.js";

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
import { read, tonight, effectiveCloud, outlook, linkedHour, H } from "../src/web/sky.js";
const origin = "https://example.test";
const get = (path, env = {}) => worker.fetch(new Request(origin + path), env);
const post = (body, key, env = {}) =>
  worker.fetch(
    new Request(origin + "/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { STRIPE_TEST_SECRET_KEY: key, ...env },
  );
await test("the map and checkout returns serve working entry points", async () => {
  for (const path of ["/", "/checkout/cancel", "/checkout/success"]) {
    const page = await (await get(path)).text();
    assert.match(page, /src="\/app.js"/);
    assert.match(page, /MET Norway/);
    assert.doesNotMatch(page, /cloud cover/i);
    assert.match(page, /Cloud opacity/);
    assert.match(page, /estimate cloud opacity between forecast sites/);
    assert.match(page, /id="waitlist"/);
    assert.match(page, /not live yet/i);
    assert.match(page, /no charge/i);
    assert.match(page, /store your email only to notify you when clear-sky alerts launch/i);
    assert.doesNotMatch(page, /capshock/i);
    assert.doesNotMatch(page, /id="payment"|id="pay"|Continue to pay/);
    assert.doesNotMatch(page, /id="alerts"[^>]*class="[^"]*\bprimary\b/);
  }
  for (const path of ["/app.js", "/map.js", "/sky.js", "/destination.js", "/style.css", "/coast.json"]) {
    const res = await get(path);
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /\b(?:PHOTO|MONO|SANS|RELIEF)\b/);
  }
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
const alertSettings = {
  plan: "season_pass",
  pins: ["57,-3"],
  channel: "Email",
  destination: "person@example.test",
};
await test("invalid plans, coordinates, thresholds and invalid configuration never reach Stripe", async (t) => {
  t.mock.method(Date, "now", () => start);
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error();
  });
  for (const fields of [
    { plan: "other" },
    { cloud: 26 },
    { aurora: 101 },
    { pins: ["95,3"] },
    { pins: Array(6).fill("57,-3") },
    { pins: [] },
    { channel: "other" },
    { destination: undefined },
    { destination: "person" },
    { channel: "Pushover", destination: "short" },
    { channel: "Telegram", destination: "username" },
    { channel: "Webhook", destination: "http://example.test/hook" },
    { channel: "Webhook", destination: "https://user:password@example.test/hook" },
    { channel: "Webhook", destination: "https://example.test/" + "x".repeat(500) },
  ]) {
    assert.equal((await post({ ...alertSettings, ...fields }, "sk_test_" + crypto.randomUUID())).status, 400);
  }
  for (const key of [undefined, "not-test", "sk_test_", "rk_test_", "sk_live_" + crypto.randomUUID()])
    assert.equal((await post(alertSettings, key)).status, 503);
  assert.equal(network.mock.callCount(), 0);
});
await test("checkout fixes GBP prices and rejects unsafe redirects and Stripe errors", async (t) => {
  t.mock.method(Date, "now", () => start);
  const key = "sk_test_" + crypto.randomUUID();
  const calls = [];
  const url = "https://checkout.stripe.com/test";
  const responses = [
    Response.json({ url, livemode: false }),
    Response.json({ url, livemode: false }),
    Response.json({ url, livemode: true }),
    Response.json({ url: origin, livemode: false }),
    new Response("private failure", { status: 500 }),
  ];
  t.mock.method(globalThis, "fetch", async (u, options) => {
    calls.push([u, options.body]);
    return responses.shift();
  });
  for (const [plan, amount, mode] of [
    ["season_pass", "900", "payment"],
    ["monthly_alerts", "500", "subscription"],
  ]) {
    const result = await post({ ...alertSettings, plan, amount: 1 }, key);
    assert.deepEqual(await result.json(), { url });
    const [endpoint, body] = calls.at(-1);
    assert.equal(endpoint, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(body.get("line_items[0][price_data][unit_amount]"), amount);
    assert.equal(body.get("line_items[0][price_data][currency]"), "gbp");
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), mode === "subscription" ? "month" : null);
    assert.equal(body.get("mode"), mode);
    assert.equal(body.get("success_url"), origin + "/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    assert.equal(body.get("cancel_url"), origin + "/checkout/cancel");
  }
  for (let i = 0; i < 3; i++) {
    const response = await post(alertSettings, key);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /private failure/);
  }
});

await test("checkout attaches valid destinations for every alert channel", async (t) => {
  t.mock.method(Date, "now", () => start);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    calls.push(options.body);
    return Response.json({ url: "https://checkout.stripe.com/test", livemode: false });
  });
  for (const [channel, destination] of [
    ["Email", "person+sky@example.test"],
    ["Pushover", "x".repeat(30)],
    ["Telegram", "@clear_skies"],
    ["Webhook", "https://example.test/hook"],
  ]) {
    const key = "sk_test_" + crypto.randomUUID();
    const response = await post({ ...alertSettings, channel, destination: " " + destination + " " }, key);
    assert.equal(response.status, 200);
    assert.equal(calls.at(-1).get("metadata[channel]"), channel);
    assert.equal(calls.at(-1).get("metadata[destination]"), destination);
  }
});

await test("both Stripe key types select the configured mode and live checkout needs fulfilment", async (t) => {
  t.mock.method(Date, "now", () => start);
  let expected;
  const network = t.mock.method(globalThis, "fetch", async (_, options) => {
    assert.equal(options.headers.Authorization, "Bearer " + expected);
    return Response.json({ url: "https://checkout.stripe.com/session", livemode: expected.includes("_live_") });
  });
  for (const prefix of ["sk_live_", "rk_live_", "sk_test_", "rk_test_"]) {
    expected = prefix + crypto.randomUUID();
    const env = { STRIPE_SECRET_KEY: expected, SKY: {}, STRIPE_WEBHOOK_SECRET: crypto.randomUUID() };
    assert.equal((await post(alertSettings, "invalid", env)).status, 200);
    if (prefix.includes("_live_")) assert.equal((await post(alertSettings, expected)).status, 503);
  }
  assert.equal(network.mock.callCount(), 4);
});

import { createHmac } from "node:crypto";
function payments() {
  const store = new Map();
  const env = {
    STRIPE_SECRET_KEY: "rk_live_" + crypto.randomUUID(),
    STRIPE_WEBHOOK_SECRET: crypto.randomUUID(),
    SKY: {
      async get(key) {
        const entry = store.get(key);
        return entry && { etag: entry.etag, json: async () => JSON.parse(entry.value) };
      },
      async head(key) {
        return store.get(key);
      },
      async put(key, value, { onlyIf } = {}) {
        const old = store.get(key);
        if (
          (onlyIf instanceof Headers && onlyIf.get("if-none-match") === "*" && old) ||
          (onlyIf?.etagMatches && old?.etag !== onlyIf.etagMatches)
        )
          return null;
        const entry = { etag: crypto.randomUUID(), value };
        store.set(key, entry);
        return entry;
      },
    },
  };
  const send = (type, object, { age = 0, bad = false, missing = false, livemode = true } = {}) => {
    const body = JSON.stringify({ type, livemode, data: { object } }, null, 2);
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
  return { env, store, send, lookup };
}
const completed = "checkout.session.completed";
const delayed = "checkout.session.async_payment_succeeded";
const deleted = "customer.subscription.deleted";
const paid = {
  id: "cs_live_season",
  metadata: { plan: "season_pass" },
  currency: "gbp",
  amount_total: 900,
  mode: "payment",
  payment_status: "paid",
};
const monthly = {
  ...paid,
  id: "cs_live_monthly",
  metadata: { plan: "monthly_alerts" },
  amount_total: 500,
  mode: "subscription",
  subscription: "sub_monthly",
};
await test("unsigned, altered, stale, future and wrong-mode events grant nothing", async (t) => {
  t.mock.method(Date, "now", () => start);
  const { send, store, env } = payments();
  for (const options of [{ missing: true }, { bad: true }, { age: 301 }, { age: -301 }, { livemode: false }])
    assert.equal((await send(completed, paid, options)).status, 400);
  for (const override of [
    { payment_status: "unpaid" },
    { amount_total: 1 },
    { currency: "usd" },
    { mode: "subscription" },
    { metadata: { plan: "other" } },
  ])
    assert.equal((await send(completed, { ...paid, ...override })).status, 200);
  assert.equal(store.size, 0);
  delete env.SKY;
  assert.equal((await send(completed, paid)).status, 503);
  delete env.STRIPE_WEBHOOK_SECRET;
  assert.equal(
    (
      await worker.fetch(
        new Request(origin + "/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": "invalid" } }),
        env,
      )
    ).status,
    400,
  );
});
await test("paid season access survives concurrent retries and expires after April UTC", async (t) => {
  let now = start;
  t.mock.method(Date, "now", () => now);
  const { send, store, lookup, env } = payments();
  const byId = "session_id=" + paid.id;
  assert.equal((await lookup(byId)).status, "pending");
  const results = await Promise.all([send(completed, paid, { age: 300 }), send(completed, paid)]);
  assert.deepEqual(
    results.map((r) => r.status),
    [200, 200],
  );
  const access = await lookup(byId);
  assert.equal(access.active, true);
  assert.equal(access.expiresAt, "2027-04-30T23:59:59Z");
  assert.equal(store.size, 2);
  assert.ok(store.has("entitlements/session-" + paid.id + ".json"));
  assert.ok(store.has("entitlements/token-" + access.token + ".json"));
  const link = "token=" + access.token;
  assert.deepEqual(await lookup(link), access);
  env.STRIPE_SECRET_KEY = "sk_test_" + crypto.randomUUID();
  assert.equal((await lookup(link)).status, "unknown");
  env.STRIPE_SECRET_KEY = "sk_live_" + crypto.randomUUID();
  now = Date.parse("2027-05-01T00:00:00Z") - 1;
  assert.equal((await lookup(link)).active, true);
  now++;
  assert.equal((await lookup(link)).status, "expired");
  assert.equal((await lookup(byId)).active, false);
});
await test("delayed monthly payment recovers a partial write and cannot reopen a deleted subscription", async () => {
  const { send, lookup, env, store } = payments();
  const byId = "session_id=" + monthly.id;
  await send(completed, { ...monthly, payment_status: "unpaid" });
  assert.equal(store.size, 0);
  const put = env.SKY.put.bind(env.SKY);
  env.SKY.put = async (key, ...args) => {
    if (key.startsWith("entitlements/token-")) throw Error("interrupted");
    return put(key, ...args);
  };
  assert.equal((await send(delayed, monthly)).status, 503);
  assert.equal((await lookup(byId)).status, "pending");
  env.SKY.put = put;
  assert.equal((await send(delayed, monthly)).status, 200);
  const access = await lookup(byId);
  assert.equal(access.active, true);
  assert.equal(access.plan, "monthly_alerts");
  assert.equal(store.size, 3);
  assert.equal((await send(deleted, { id: monthly.subscription })).status, 200);
  assert.equal((await send(delayed, monthly)).status, 200);
  for (const query of [byId, "token=" + access.token]) assert.equal((await lookup(query)).status, "revoked");
  for (const key of ["session-" + monthly.id, "token-" + access.token]) {
    const record = JSON.parse(store.get("entitlements/" + key + ".json").value);
    assert.equal(record.status, "revoked");
    assert.ok(Date.parse(record.revokedAt));
  }
  const early = payments();
  await early.send(deleted, { id: monthly.subscription });
  await early.send(completed, monthly);
  assert.equal((await early.lookup(byId)).status, "revoked");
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

await test("waitlist persists normalized emails in R2 without calling Stripe", async (t) => {
  let now = start;
  t.mock.method(Date, "now", () => now);
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error("waitlist must not make outbound network calls");
  });
  const store = new Map();
  const env = {
    STRIPE_TEST_SECRET_KEY: "sk_test_" + crypto.randomUUID(),
    STRIPE_SECRET_KEY: "rk_live_" + crypto.randomUUID(),
    STRIPE_WEBHOOK_SECRET: crypto.randomUUID(),
    SKY: {
      async put(key, value, options) {
        if (options?.onlyIf instanceof Headers && options.onlyIf.get("if-none-match") === "*" && store.has(key))
          return null;
        store.set(key, { value, httpMetadata: options?.httpMetadata });
        return { key };
      },
    },
  };
  const submit = (body, headers = { "Content-Type": "application/json" }, targetEnv = env) =>
    worker.fetch(
      new Request(origin + "/api/waitlist", {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      targetEnv,
    );

  const methodNotAllowed = await worker.fetch(new Request(origin + "/api/waitlist", { method: "GET" }), env);
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get("allow"), "POST");
  assert.equal((await submit({ email: "a@example.com" }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await submit("not json")).status, 400);
  assert.equal((await submit({ email: "a@example.com", pad: "x".repeat(4200) })).status, 413);
  for (const invalid of [undefined, "", "person", "person@localhost", "a".repeat(250) + "@example.com"]) {
    assert.equal((await submit({ email: invalid })).status, 400);
  }
  // Cross-origin and cross-site requests are rejected without writing to R2.
  assert.equal(
    (await submit({ email: "a@example.com" }, { "Content-Type": "application/json", Origin: "https://evil.example" }))
      .status,
    403,
  );
  assert.equal(
    (await submit({ email: "a@example.com" }, { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }))
      .status,
    403,
  );
  assert.equal(store.size, 0);

  const first = await submit(
    { email: "  Aurora.Watcher+UK@Example.COM " },
    { "Content-Type": "application/json", Origin: origin, "Sec-Fetch-Site": "same-origin" },
  );
  assert.equal(first.status, 200);
  assert.match(first.headers.get("cache-control"), /no-store/);
  assert.equal(first.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await first.json(), { ok: true });
  assert.equal(store.size, 1);
  const [[key, stored]] = [...store.entries()];
  assert.match(key, /^waitlist\/[0-9a-f]{64}\.json$/);
  assert.equal(stored.httpMetadata?.contentType, "application/json");
  const record = JSON.parse(stored.value);
  assert.equal(record.email, "aurora.watcher+uk@example.com");
  assert.equal(record.createdAt, new Date(start).toISOString());

  // Duplicate submission is idempotent and preserves the first record.
  now += 60000;
  const duplicate = await submit({ email: "aurora.watcher+uk@example.com" });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { ok: true });
  assert.equal(store.size, 1);
  assert.equal(JSON.parse(store.get(key).value).createdAt, record.createdAt);

  // Per-IP rate limiting blocks abusive bursts with 429 + Retry-After before touching R2.
  const counts = new Map();
  const limitedEnv = {
    ...env,
    WAITLIST_LIMITER: {
      async limit({ key: limitKey }) {
        const next = (counts.get(limitKey) ?? 0) + 1;
        counts.set(limitKey, next);
        return { success: next <= 2 };
      },
    },
  };
  const fromIp = (ip, email) =>
    submit({ email }, { "Content-Type": "application/json", "CF-Connecting-IP": ip }, limitedEnv);
  assert.equal((await fromIp("203.0.113.10", "one@example.com")).status, 200);
  assert.equal((await fromIp("203.0.113.10", "two@example.com")).status, 200);
  const storeCountBeforeLimit = store.size;
  const blocked = await fromIp("203.0.113.10", "three@example.com");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "60");
  assert.match(blocked.headers.get("cache-control"), /no-store/);
  assert.match((await blocked.json()).error, /too many attempts/i);
  assert.equal(store.size, storeCountBeforeLimit);
  assert.equal((await fromIp("203.0.113.11", "four@example.com")).status, 200);
  assert.equal(counts.get("waitlist:203.0.113.10"), 3);
  assert.equal(counts.get("waitlist:203.0.113.11"), 1);

  // Rate limiter runtime error fails safely with 503 and does not write to R2.
  const brokenLimiter = await submit({ email: "five@example.com" }, undefined, {
    ...env,
    WAITLIST_LIMITER: {
      async limit() {
        throw Error("limiter unavailable");
      },
    },
  });
  assert.equal(brokenLimiter.status, 503);
  assert.doesNotMatch(await brokenLimiter.text(), /limiter unavailable/);

  // Missing or failing R2 bucket returns 503 safely.
  assert.equal((await submit({ email: "other@example.com" }, undefined, {})).status, 503);
  const failing = await submit({ email: "other@example.com" }, undefined, {
    SKY: {
      async put() {
        throw Error("r2 outage");
      },
    },
  });
  assert.equal(failing.status, 503);
  assert.doesNotMatch(await failing.text(), /r2 outage/);
  assert.equal(network.mock.callCount(), 0);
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
