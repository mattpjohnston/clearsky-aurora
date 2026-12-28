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
import { read, tonight, effectiveCloud, outlook, H } from "../src/web/sky.js";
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
await test("invalid plans, coordinates, thresholds and non-test configuration never reach Stripe", async (t) => {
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
  for (const key of [
    undefined,
    "not-test",
    "sk_test_",
    "rk_test_" + crypto.randomUUID(),
    "sk_live_" + crypto.randomUUID(),
  ])
    assert.equal((await post(alertSettings, key)).status, 503);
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
    const result = await post({ ...alertSettings, plan, amount: 1 }, key);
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
    const response = await post(alertSettings, key);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /private failure/);
  }
});

await test("checkout attaches valid destinations for every alert channel", async (t) => {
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

await test("POST /api/checkout rejects rk_live_ keys with 503", async () => {
  const res = await worker.fetch(
    new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...alertSettings, pins: ["57.08,-3.67"], aurora: 30, cloud: 25 }),
    }),
    { STRIPE_TEST_SECRET_KEY: "rk_live_forbidden_key_12345" },
  );
  assert.equal(res.status, 503);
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
  assert.ok(bytes.length > 1000);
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
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1])["@graph"];
    assert.deepEqual(
      graph.map((x) => x["@type"]),
      ["Organization", "WebSite", "WebPage", path === "/" ? "SoftwareApplication" : "Dataset", "BreadcrumbList"],
    );
    assert.equal(graph[2].url, base + path);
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
      "Hourly outlook",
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
