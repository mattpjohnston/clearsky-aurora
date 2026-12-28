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
import { read, tonight, H } from "../src/web/sky.js";
const origin = "https://example.test";
const get = (path, env = {}) => worker.fetch(new Request(origin + path), env);
const post = (body, key) =>
  worker.fetch(
    new Request(origin + "/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { STRIPE_TEST_SECRET_KEY: key },
  );
await test("the map and checkout returns serve working entry points", async () => {
  for (const path of ["/", "/checkout/cancel", "/checkout/success"]) {
    const page = await (await get(path)).text();
    assert.match(page, /src="\/app.js"/);
    assert.match(page, /MET Norway/);
  }
  for (const path of ["/app.js", "/map.js", "/sky.js", "/style.css", "/coast.json"]) {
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
await test("scheduled ingestion archives real observations and reuses hourly clouds", async (t) => {
  t.mock.method(Date, "now", () => start);
  const store = new Map();
  const SKY = {
    async get(key) {
      return store.has(key)
        ? { uploaded: new Date(start), body: store.get(key), json: async () => JSON.parse(store.get(key)) }
        : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
  const time = new Date(start).toISOString();
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.includes("ovation"))
      return Response.json({
        "Observation Time": time,
        coordinates: Array.from({ length: 81 * 39 }, (_, i) => [
          ((i % 81) - 35 + 360) % 360,
          40 + Math.floor(i / 81),
          42,
        ]),
      });
    if (url.includes("planetary")) return Response.json([{ estimated_kp: 4, time_tag: time }]);
    assert.match(options.headers["User-Agent"], /^ClearSkyAurora\//);
    count++;
    return Response.json({
      properties: {
        timeseries: Array.from({ length: 49 }, (_, h) => ({
          time: new Date(start + h * H).toISOString(),
          data: { instant: { details: { cloud_area_fraction: h } } },
        })),
      },
    });
  });
  await worker.scheduled({}, { SKY });
  await worker.scheduled({}, { SKY });
  assert.equal(count, 120);
  const data = await (await get("/api/live", { SKY })).json();
  assert.equal(data.mode, "live");
  assert.equal(data.places.length, 120);
  assert.equal(read(data, 57, -3, 0, false).aurora, 42);
  const history = await (await get("/api/history", { SKY })).json();
  assert.deepEqual(history[start].places[0].cloud, [0]);
  assert.equal(read({ ...data, start: start + H, history }, 57, -3, -1, true).aurora, 42);
});
await test("invalid plans, coordinates, thresholds and non-test configuration never reach Stripe", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error();
  });
  const plan = "season_pass";
  for (const fields of [
    { plan: "other" },
    { cloud: 26 },
    { aurora: 101 },
    { pins: ["95,3"] },
    { pins: Array(6).fill("57,-3") },
    { channel: "other" },
  ]) {
    assert.equal((await post({ plan, ...fields })).status, 400);
  }
  for (const key of [undefined, "not-test", "sk_test_"]) assert.equal((await post({ plan }, key)).status, 503);
  assert.equal(network.mock.callCount(), 0);
});
await test("checkout fixes GBP prices and rejects unsafe redirects and Stripe errors", async (t) => {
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
    const result = await post({ plan, amount: 1, pins: ["57,-3"] }, key);
    assert.deepEqual(await result.json(), { url });
    const [endpoint, body] = calls.at(-1);
    assert.equal(endpoint, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(body.get("line_items[0][price_data][unit_amount]"), amount);
    assert.equal(body.get("line_items[0][price_data][currency]"), "gbp");
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), mode === "subscription" ? "month" : null);
    assert.equal(body.get("mode"), mode);
    assert.equal(body.get("success_url"), origin + "/checkout/success");
    assert.equal(body.get("cancel_url"), origin + "/checkout/cancel");
  }
  for (let i = 0; i < 3; i++) {
    const response = await post({ plan: "season_pass" }, key);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /private failure/);
  }
});

test("POST /api/checkout rejects rk_live_ keys with 503", async () => {
  const res = await worker.fetch(
    new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "season_pass", pins: ["57.08,-3.67"], channel: "Email", aurora: 30, cloud: 25 }),
    }),
    { STRIPE_TEST_SECRET_KEY: "rk_live_forbidden_key_12345" },
  );
  assert.equal(res.status, 503);
});
