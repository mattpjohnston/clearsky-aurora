import { report, hub, withoutSnapshot } from "./reports.mjs";
import { polish, captureCard } from "./polish.mjs";
import { cold, isolatedStats } from "./cold.mjs";
import { createServer } from "vite";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mock } from "node:test";
const port = Number(process.env.E2E_PORT ?? 5182);
const origin = "http://localhost:" + port;

async function checkReports(browser) {
  const now = Date.UTC(2026, 11, 28, 21);
  const places = [
    {
      name: "London",
      lat: 51.51,
      lon: -0.13,
      // At 02:00, 26% low and 3% high cloud round to 25% opacity but exceed the clear limit.
      cloud: [80, 66, 57, 100, 27, 29, ...Array(43).fill(27)],
      cloudHigh: [0, 66, 57, 100, 0, 3, ...Array(43).fill(0)],
      cloudMid: Array(49).fill(0),
      cloudLow: [80, 0, 0, 0, 27, 26, ...Array(43).fill(27)],
    },
  ];
  const readings = { places, metUpdated: now - 6 * 3600000, forecast: "2026-12-28T21:46:00Z" };
  const spot = "/?spot=london&hour=" + Date.UTC(2026, 11, 28, 23);
  const responses = new Map();
  mock.timers.enable({ apis: ["Date"], now });
  try {
    for (const path of ["/", hub, "/tonight/london", "/tonight/edinburgh", spot, "/?spot=london"])
      responses.set(path, await (await report(path, "GET", "live", readings)).text());
  } finally {
    mock.timers.reset();
  }
  const home = (route) =>
    route.fulfill({ contentType: "text/html", body: responses.get(route.request().url().slice(origin.length)) });
  // Read the Worker's raw HTML with no app.js to fill in missing readings or enable links.
  const html = await browser.newPage({ javaScriptEnabled: false });
  await html.route(origin + "/", home);
  await html.goto(origin);
  assert.ok(await html.getByRole("heading", { name: "Aurora possible in the UK" }).isVisible());
  assert.equal(await html.locator("#kp").innerText(), "2.7/9");
  assert.equal(await html.locator("#peak").innerText(), "42%");
  const uk = html.getByRole("link", { name: "UK outlook" });
  assert.ok(await uk.isVisible(), "UK outlook must be visible without JavaScript");
  assert.equal(await uk.getAttribute("href"), hub);
  await html.setViewportSize({ width: 390, height: 844 });
  await html.locator("summary").click();
  assert.equal(await html.getByRole("navigation", { name: "Local outlooks" }).getByRole("link").count(), 25);
  await html.route(origin + spot, home);
  await html.goto(origin + spot);
  assert.ok(await html.getByRole("heading", { name: "London", exact: true }).isVisible());
  assert.equal(await html.locator("#verdict").innerText(), "Aurora possible");
  assert.match(await html.locator("#reason").innerText(), /23:00 GMT.*42% aurora.*14% cloud.*% moon/s);
  assert.equal(
    await html.getByRole("link", { name: "Full report" }).getAttribute("href"),
    "/tonight/london?hour=" + Date.UTC(2026, 11, 28, 23),
  );
  await html.close();

  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.clock.setFixedTime(now);
  await page.route(origin + spot, home);
  await page.route(origin + "/?spot=london", home);
  await page.route("**/api/grid", (r) => r.abort());
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  let clouds;
  for (const path of [hub, "/tonight/london"]) {
    await page.route(origin + path, (r) => r.fulfill({ contentType: "text/html", body: responses.get(path) }));
    await page.goto(origin + path);
    assert.ok(await page.getByText(/Stale MET Norway 6h ago/).isVisible());
    assert.equal(await page.getByText("Cloud opacity", { exact: true }).locator("+ dd").innerText(), "76%");
    clouds = await page.locator("tbody tr td:first-of-type").allTextContents();
    assert.deepEqual(clouds.slice(0, 6), ["76%", "17%", "14%", "25%", "26%", "25%"]);
    const clear = await page.locator("tbody tr.clear td:first-of-type").allTextContents();
    assert.deepEqual(clear, ["17%", "14%", "25%"]);
  }
  const answer = await page.locator(".answer").textContent();
  assert.match(
    answer,
    /Aurora possible in London on 28 Dec 2026.*76%.*NOAA.*valid for 28 Dec 21:46 GMT.*unchanged aurora activity/,
  );
  assert.equal(await page.locator('meta[name="description"]').getAttribute("content"), answer);
  const viewingTime = await page
    .getByText(/Best chance tonight in London/)
    .locator("time")
    .innerText();
  assert.equal(viewingTime, "28 Dec 23:00 GMT");
  await page.getByRole("link", { name: /London.*map/ }).click();
  await page.locator("#markers button").first().waitFor();
  assert.ok(await page.getByRole("heading", { name: "London", exact: true }).isVisible());
  assert.equal(await page.locator("#target").textContent(), "London");
  const slider = page.getByRole("slider");
  assert.equal(await page.locator("#verdict").innerText(), "Aurora possible");
  assert.equal(await slider.getAttribute("aria-valuetext"), viewingTime + ", 42% aurora, 14% cloud, Aurora possible");
  assert.ok((await page.getByRole("link", { name: "UK outlook" }).boundingBox()).height >= 48);
  await slider.press("Home");
  for (const cloud of clouds) {
    assert.equal(await page.locator("#cVal").textContent(), cloud);
    await slider.press("ArrowRight");
  }
  await page.getByRole("button", { name: "Map information" }).click();
  const times = await page.getByRole("dialog").innerText();
  assert.match(times, /OVATION observed 2026-12-28 21:00 UTC.*forecast valid for 2026-12-28 21:46 UTC/);
  assert.match(times, /SOLAR1 observed 2026-12-28 20:59 UTC.*Oldest MET Norway grid input 2026-12-28 15:00 UTC/);
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 844);
  await page.goBack();
  await page.getByRole("link", { name: "Alerts" }).click();
  await page.getByRole("heading", { name: "Alerts waitlist", exact: true }).waitFor();
  assert.ok(await page.locator("#waitlistEmail").isVisible());
  assert.match(await page.locator("#waitlist").innerText(), /not live yet.*no charge/is);
  await page.close();
  return responses;
}

async function checkReportHour(browser) {
  const now = Date.UTC(2027, 0, 1, 16);
  const hour = 3600000;
  const cloud = Array(49).fill(40);
  cloud[0] = 70;
  cloud[4] = 90;
  cloud[6] = 5;
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const future = new Date(now + 4 * hour).toISOString();
  mock.timers.enable({ apis: ["Date"], now });
  let reportHtml, homeHtml;
  try {
    reportHtml = await (await report("/tonight/edinburgh?hour=" + future, "GET", "live", readings)).text();
    homeHtml = await (await report("/?spot=edinburgh&hour=" + future, "GET", "live", readings)).text();
  } finally {
    mock.timers.reset();
  }
  const data = {
    start: now,
    mode: "live",
    observed: new Date(now - 4 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
    windObserved: now - 30000,
    source: "SOLAR1",
    kp: 2.67,
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(now);
  await page.route(
    (url) =>
      url.origin === origin && url.pathname === "/tonight/edinburgh" && url.searchParams.get("hour") === String(future),
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: reportHtml }),
  );
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === "/" &&
      url.searchParams.get("spot") === "edinburgh" &&
      url.searchParams.get("hour") === String(future),
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: homeHtml }),
  );
  await page.route("**/api/grid", (route) => route.fulfill({ json: data }));
  await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
  await page.goto(origin + "/tonight/edinburgh?hour=" + future);
  assert.equal(await page.locator(".answer").evaluate((node) => node.firstChild.textContent), "Cloud blocked");
  assert.equal(await page.getByText("Cloud opacity", { exact: true }).locator("+ dd").innerText(), "90%");
  assert.equal(await page.getByText("Aurora probability", { exact: true }).locator("+ dd").innerText(), "42%");
  assert.match(await page.getByText(/Cloud and moon for/).innerText(), /1 Jan 20:00 GMT/);
  assert.equal(
    await page.locator('link[rel="canonical"]').getAttribute("href"),
    "https://clearsky-aurora.matthewjohnston89.workers.dev/tonight/edinburgh",
  );
  const mapLink = page.getByRole("link", { name: "Open Edinburgh on the map" });
  assert.equal(await mapLink.getAttribute("href"), "/?spot=edinburgh&hour=" + future);
  await mapLink.click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/" && url.searchParams.get("spot") === "edinburgh" && url.searchParams.get("hour") === future,
  );
  await page.locator("#markers button").first().waitFor();
  assert.equal(await page.locator("#target").textContent(), "Edinburgh");
  const slider = page.getByRole("slider");
  assert.equal(await slider.inputValue(), "4");
  assert.equal(await page.locator("#cVal").textContent(), "90%");
  assert.match(await slider.getAttribute("aria-valuetext"), /1 Jan 20:00 GMT, 42% aurora, 90% cloud, Cloud blocked/);
  const localReport = page.getByRole("link", { name: "Full report" });
  assert.equal(await localReport.getAttribute("href"), "/tonight/edinburgh?hour=" + future);
  assert.equal(new URL(page.url()).searchParams.get("hour"), future);
  await slider.press("Home");
  assert.equal(await slider.inputValue(), "0");
  assert.equal(new URL(page.url()).searchParams.has("hour"), false);
  assert.equal(await localReport.getAttribute("href"), "/tonight/edinburgh");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Report hour URL, canonical and map handoff passed");
}

async function checkCurrentHourReport(browser) {
  const now = Date.UTC(2027, 0, 1, 16);
  const cloud = Array(49).fill(40);
  cloud[0] = 70;
  cloud[4] = 90;
  cloud[6] = 5;
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const current = new Date(now).toISOString();
  mock.timers.enable({ apis: ["Date"], now });
  let reportHtml, homeHtml;
  try {
    reportHtml = await (await report("/tonight/edinburgh?hour=" + current, "GET", "live", readings)).text();
    homeHtml = await (await report("/?spot=edinburgh&hour=" + current, "GET", "live", readings)).text();
  } finally {
    mock.timers.reset();
  }
  const data = {
    start: now,
    mode: "live",
    observed: new Date(now - 4 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
    windObserved: now - 30000,
    source: "SOLAR1",
    kp: 2.67,
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(now);
  await page.route(
    (url) => url.origin === origin && url.pathname === "/tonight/edinburgh" && url.searchParams.get("hour") === current,
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: reportHtml }),
  );
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === "/" &&
      url.searchParams.get("spot") === "edinburgh" &&
      url.searchParams.get("hour") === current,
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: homeHtml }),
  );
  await page.route("**/api/grid", (route) => route.fulfill({ json: data }));
  await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
  await page.goto(origin + "/tonight/edinburgh?hour=" + current);
  assert.equal(await page.locator(".answer").evaluate((node) => node.firstChild.textContent), "Not fully dark");
  assert.equal(await page.getByText("Cloud opacity", { exact: true }).locator("+ dd").innerText(), "70%");
  const mapLink = page.getByRole("link", { name: "Open Edinburgh on the map" });
  assert.equal(await mapLink.getAttribute("href"), "/?spot=edinburgh&hour=" + current);
  await mapLink.click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/" && url.searchParams.get("spot") === "edinburgh" && url.searchParams.get("hour") === current,
  );
  await page.locator("#markers button").first().waitFor();
  assert.equal(await page.locator("#target").textContent(), "Edinburgh");
  assert.equal(await page.getByRole("slider").inputValue(), "0");
  assert.equal(await page.locator("#cVal").textContent(), "70%");
  assert.equal(new URL(page.url()).searchParams.get("hour"), current);
  const localReport = page.getByRole("link", { name: "Full report" });
  assert.equal(await localReport.getAttribute("href"), "/tonight/edinburgh?hour=" + current);
  await localReport.click();
  await page.waitForURL((url) => url.pathname === "/tonight/edinburgh" && url.searchParams.get("hour") === current);
  assert.equal(await page.locator(".answer").evaluate((node) => node.firstChild.textContent), "Not fully dark");
  assert.equal(await page.getByText("Cloud opacity", { exact: true }).locator("+ dd").innerText(), "70%");

  await page.goto(origin + "/?spot=edinburgh&hour=" + current);
  await page.locator("#markers button").first().waitFor();
  const slider = page.getByRole("slider");
  assert.equal(await slider.inputValue(), "0");
  assert.equal(new URL(page.url()).searchParams.get("hour"), current);
  await slider.press("Home");
  assert.equal(new URL(page.url()).searchParams.has("hour"), false);
  assert.equal(await page.getByRole("link", { name: "Full report" }).getAttribute("href"), "/tonight/edinburgh");

  await page.goto(origin + "/?spot=edinburgh&hour=" + current);
  await page.locator("#markers button").first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("hour"), current);
  await page.getByRole("slider").click({ position: { x: 1, y: 20 } });
  assert.equal(new URL(page.url()).searchParams.has("hour"), false);
  assert.equal(await page.getByRole("link", { name: "Full report" }).getAttribute("href"), "/tonight/edinburgh");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Current-hour report link round trip passed");
}

async function checkHourZeroWithoutSpot(browser) {
  const now = Date.UTC(2027, 0, 1, 16);
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud: Array(49).fill(40), updated: now - 2 * 60000 }],
  };
  mock.timers.enable({ apis: ["Date"], now });
  let homeHtml;
  try {
    homeHtml = await (await report("/?hour=0", "GET", "live", readings)).text();
  } finally {
    mock.timers.reset();
  }
  const data = {
    start: now,
    mode: "live",
    observed: new Date(now - 4 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
    windObserved: now - 30000,
    source: "SOLAR1",
    kp: 2.67,
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud: Array(49).fill(40), updated: now - 2 * 60000 }],
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(now);
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === "/" &&
      !url.searchParams.has("spot") &&
      url.searchParams.get("hour") === "0",
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: homeHtml }),
  );
  await page.route("**/api/grid", (route) => route.fulfill({ json: data }));
  await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
  await page.goto(origin + "/?hour=0");
  await page.locator("#markers button").first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("hour"), String(now));
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Hour zero link normalises without a spot");
}

async function checkTimelineReportLink(browser) {
  const now = Date.UTC(2027, 0, 1, 16);
  const hour = 3600000;
  const cloud = Array(49).fill(40);
  cloud[0] = 70;
  cloud[4] = 90;
  cloud[6] = 5;
  const readings = {
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const chosen = now + 4 * hour;
  mock.timers.enable({ apis: ["Date"], now });
  let homeHtml, reportHtml;
  try {
    homeHtml = await (await report("/?spot=edinburgh", "GET", "live", readings)).text();
    reportHtml = await (await report("/tonight/edinburgh?hour=" + chosen, "GET", "live", readings)).text();
  } finally {
    mock.timers.reset();
  }
  const data = {
    start: now,
    mode: "live",
    observed: new Date(now - 4 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
    windObserved: now - 30000,
    source: "SOLAR1",
    kp: 2.67,
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud, updated: now - 2 * 60000 }],
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(now);
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === "/" &&
      url.searchParams.get("spot") === "edinburgh" &&
      !url.searchParams.has("hour"),
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: homeHtml }),
  );
  await page.route(
    (url) =>
      url.origin === origin && url.pathname === "/tonight/edinburgh" && url.searchParams.get("hour") === String(chosen),
    (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: reportHtml }),
  );
  await page.route("**/api/grid", (route) => route.fulfill({ json: data }));
  await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
  await page.goto(origin + "/?spot=edinburgh");
  await page.locator("#markers button").first().waitFor();
  assert.equal(await page.locator("#target").textContent(), "Edinburgh");
  const localReport = page.getByRole("link", { name: "Full report" });
  assert.equal(await localReport.getAttribute("href"), "/tonight/edinburgh");
  const slider = page.getByRole("slider");
  assert.equal(await slider.inputValue(), "0");
  for (let i = 0; i < 4; i++) await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "4");
  assert.equal(await page.locator("#cVal").textContent(), "90%");
  assert.equal(new URL(page.url()).searchParams.get("hour"), String(chosen));
  assert.equal(await localReport.getAttribute("href"), "/tonight/edinburgh?hour=" + chosen);
  await localReport.click();
  await page.waitForURL(
    (url) => url.pathname === "/tonight/edinburgh" && url.searchParams.get("hour") === String(chosen),
  );
  assert.equal(await page.locator(".answer").evaluate((node) => node.firstChild.textContent), "Cloud blocked");
  assert.equal(await page.getByText("Cloud opacity", { exact: true }).locator("+ dd").innerText(), "90%");
  assert.match(await page.getByText(/Cloud and moon for/).innerText(), /1 Jan 20:00 GMT/);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Timeline report link and click-through passed");
}

async function checkFirstPaint(browser) {
  const body = await (await report("/")).text();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await page.route(origin + "/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  const terrain = Promise.withResolvers();
  await page.route("**/relief.jpg", async (r) => {
    await terrain.promise;
    await r.continue();
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.locator("#markers button").first().waitFor();
  const times = await page.evaluate(() => ({
    paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    map: performance.getEntriesByName(location.origin + "/map.js")[0]?.startTime,
  }));
  assert.ok(times.paint > 0 && times.map >= times.paint, JSON.stringify(times));
  const air = await isolatedStats(page, "air");
  assert.ok(air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20, JSON.stringify(air));
  const relief = page.waitForResponse("**/relief.jpg");
  terrain.resolve();
  assert.ok((await relief).ok());
  await page.close();
  console.log("Answer painted before map load and cold #air drew without terrain");
}

const server = await createServer({ server: { port, strictPort: true } });
await server.listen();
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  const reports = await checkReports(browser);
  await checkReportHour(browser);
  await checkCurrentHourReport(browser);
  await checkHourZeroWithoutSpot(browser);
  await checkTimelineReportLink(browser);
  await checkFirstPaint(browser);
  await polish(browser, origin);
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
    [1440, 900],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await withoutSnapshot(page, origin);

    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
    await page.addInitScript(captureCard);
    await page.goto("http://localhost:" + port);
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function fits() {
      const sizes = await page.evaluate(async () => {
        await document.fonts.ready;
        return {
          clipped: Array.from(document.querySelectorAll("#panel, .metrics>div, #timeline"))
            .filter((n) => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight)
            .map((n) => [n.id, n.scrollWidth, n.clientWidth, n.scrollHeight, n.clientHeight]),
          mapHeight: document.getElementById("map").getBoundingClientRect().height,
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
          fonts: Array.from(document.fonts)
            .filter((font) => font.status === "loaded")
            .map((font) => font.family.replaceAll('"', ""))
            .sort(),
        };
      });
      if (width === 390) assert.ok(sizes.mapHeight >= 380);
      assert.deepEqual(sizes.clipped, []);
      assert.equal(sizes.width, width);
      assert.equal(sizes.height, height);
      assert.deepEqual(sizes.fonts, ["Instrument Sans", "Paper Mono"]);
    }
    async function check() {
      const { violations } = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(
        violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
        [],
      );
    }
    await page.locator("#markers button").first().waitFor();
    await page.getByText("Demo data", { exact: true }).waitFor();
    assert.equal(await page.locator("#outlook").innerText(), "Live readings unavailable");
    assert.match(await page.locator("#summary").innerText(), /simulated example/);
    for (const selector of ["#source", "#best", ".metrics"]) assert.ok(await page.locator(selector).isHidden());
    assert.doesNotMatch(await page.locator("#markers").innerText(), /clearest|best chance/);
    const air = await isolatedStats(page, "air");
    assert.ok(air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20, `Cold #air: ${JSON.stringify(air)}`);
    assert.ok(await page.locator("#reset").isHidden());
    assert.equal(await page.locator("#key span:visible").count(), 3);

    await fits();
    await check();
    await button("Find a place").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await button("Find a place").evaluate((e) => e === document.activeElement));
    if (width === 390) {
      let requests = 0;
      await page.route("https://api.postcodes.io/**", (r) => {
        if (r.request().url().endsWith("places?limit=100&q=Unknown%20city%20name"))
          return r.fulfill({ json: { result: [] } });
        requests++;
        assert.match(r.request().url(), /EH1%201YZ$/);
        return r.fulfill({ json: { result: { latitude: 55.95, longitude: -3.19 } } });
      });
      await button("Find a place").click();
      await page.locator("#code").fill("Unknown city name");
      await button("Find").click();
      await page
        .locator("#searchMessage")
        .getByText(/Place not found/)
        .waitFor();
      await check();
      await page.keyboard.press("Escape");
      for (const [query, name] of [
        ["Edinburgh", "Edinburgh"],
        ["Galloway Forest", "Galloway Forest"],
        ["Tromso", "Tromsø"],
        ["Reykjavik", "Reykjavík"],
        ["57.123, -3.66", "Dropped pin"],
        ["eh11yz", "EH1 1YZ"],
      ]) {
        await button("Find a place").click();
        await page.locator("#code").fill(query);
        await button("Find").click();
        await page.getByRole("heading", { name, exact: true }).waitFor();
        assert.equal(await page.locator("#target").textContent(), name);
        await button("Overview").click();
      }
      assert.equal(requests, 1);
      await button("Reset map").click();
      await page.locator("#reset").waitFor({ state: "hidden" });
    }
    const map = page.locator("#map");
    const position = await map.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      for (const x of [0.51, 0.6, 0.45, 0.66]) {
        const spot = { x: Math.round(bounds.width * x), y: Math.round(bounds.height * 0.62) };
        const hit = document.elementFromPoint(bounds.left + spot.x, bounds.top + spot.y);
        if (node.contains(hit) && !hit.closest("button")) return spot;
      }
    });
    assert.ok(position, "no open map area for pin");
    await map.click({ position });
    await page.getByRole("heading", { name: "Dropped pin" }).waitFor();
    await fits();
    await button("Save pin").click();
    const download = page.waitForEvent("download");
    await button("Export 4K card").click();
    const png = await readFile(await (await download).path());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [3840, 2160]);
    const card = await page.evaluate(() => window.card.map(([text]) => text).join(" "));
    assert.match(card, /SIMULATED/);
    assert.doesNotMatch(card, /MET Norway|NOAA|Aurora possible/);
    await button("72h replay").click();
    await page.getByText("Simulated storm preview. Live 72h archive unavailable").waitFor();
    await fits();
    assert.ok(await page.locator(".metrics").isHidden());
    await page.getByRole("slider").press("End");
    assert.equal(await page.getByRole("slider").inputValue(), "72");
    await button("Play").click();
    await button("Pause").click();
    await button("Alerts").click();
    await page.getByRole("heading", { name: "Alerts waitlist", exact: true }).waitFor();
    const waitlistCopy = await page.locator("#waitlist").innerText();
    assert.match(waitlistCopy, /not live yet/i);
    assert.match(waitlistCopy, /no charge/i);
    assert.doesNotMatch(waitlistCopy, /continue to pay|checkout|stripe|£\s*\d+/i);
    await page.locator("#waitlistEmail").fill("not-an-email");
    await button("Join free waitlist").click();
    assert.equal(await page.locator("#waitlistEmail").getAttribute("aria-invalid"), "true");
    assert.match(await page.locator("#waitlistError").innerText(), /valid email/i);
    await page.locator("#waitlistEmail").fill("person@example.com");
    await button("Join free waitlist").click();
    await page.getByText(/on the waitlist.*no charge/i).waitFor();
    await check();
    await page.keyboard.press("Escape");
    const now = Date.UTC(2026, 11, 28, 22);
    await page.clock.setFixedTime(now);
    const demo = await (await page.request.get("http://localhost:" + port + "/api/demo")).json();
    const data = {
      ...demo,
      start: now,
      kp: 2.67,
      mode: "live",
      field: Array(81 * 39).fill(50),
      observed: new Date(now - 4 * 60000).toISOString(),
      kpObserved: now - 2 * 60000,
      metUpdated: now - 12 * 60000,
    };
    let demos = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/api/demo")) demos++;
    });
    let release;
    const wait = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/grid", async (r) => {
      await wait;
      await r.fulfill({ json: data });
    });
    await page.route("**/api/bz", (r) =>
      r.fulfill({
        json: { bz: -12.5, observed: now, speed: 428, density: 3.5, source: "ACE", windObserved: now - 60000 },
      }),
    );
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.locator("#status").waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator("#kp").textContent(), "—");
    assert.equal(await page.locator("#status").textContent(), "Loading");
    const stage = await page.locator("#map").boundingBox();
    release();
    await page.getByText("Oldest inputs · NOAA 4m ago · MET Norway 12m ago", { exact: true }).waitFor();
    assert.equal(await page.locator("#kp").textContent(), "2.7/9");
    assert.equal(await page.locator("#activity").textContent(), "Quiet");
    assert.ok(await page.locator("#bz").isHidden());
    assert.ok(await page.locator("#target").isVisible());
    const size = await page.evaluate(() =>
      ["outlook", "kp"].map((id) => parseFloat(getComputedStyle(document.getElementById(id)).fontSize)),
    );
    assert.ok(size[0] > size[1]);
    await fits();
    await check();
    assert.equal(demos, 0);
    await button("Map information").click();
    await page.getByText(/Southward Bz/).waitFor();
    assert.equal(await page.locator("#bz").textContent(), "-12.5 nT");
    assert.equal(await page.locator("#speed").textContent(), "428 km/s");
    assert.equal(await page.locator("#density").textContent(), "3.5 p/cm³");
    await check();
    await page.keyboard.press("Escape");
    const loaded = await page.locator("#map").boundingBox();
    assert.deepEqual(loaded, stage);
    const frames = {};
    await page.route("**/api/history", (r) => r.fulfill({ json: frames }));
    const replay = button("72h replay");
    await replay.click();
    await page.getByText("Archive building").waitFor();
    await fits();
    assert.equal(await replay.getAttribute("aria-pressed"), "false");
    const frame = (minutes, kp) => {
      const start = now - minutes * 60000;
      frames[start] = {
        ...data,
        start,
        kp,
        places: data.places.map((p) => ({ ...p, cloud: [100], cloudLow: [0], cloudMid: [0], cloudHigh: [100] })),
      };
    };
    frame(90, 2);
    await replay.click();
    await page.getByText("1 archived frame").waitFor();
    assert.ok(await button("Play").isDisabled());
    assert.equal(await page.locator("#kp").textContent(), "2/9");
    assert.equal(await page.locator("#cVal").textContent(), "25%");
    await button("48h outlook").click();
    frame(0, 5);
    frame(75, 3);
    frame(15, 4);
    await replay.click();
    await page.getByText("4 archived frames (1h 30m)").waitFor();
    const slider = page.getByRole("slider");
    for (const stamp of ["20:30", "20:45", "21:45", "22:00"]) {
      assert.ok((await slider.getAttribute("aria-valuetext")).includes(stamp));
      await slider.press("ArrowRight");
    }
    assert.equal(await page.locator("#kp").textContent(), "5/9");
    await fits();
    await check();
    await page.locator("#markers button").first().click();
    assert.match(await page.locator("#cloudLayers").textContent(), /High 100%/);
    await fits();
    await button("48h outlook").click();
    assert.equal(await page.locator("#status").textContent(), "Oldest inputs · NOAA 4m ago · MET Norway 12m ago");
    data.metUpdated = now - 360 * 60000;
    await page.reload();
    await page
      .getByText(/Stale MET Norway 6h ago/)
      .first()
      .waitFor();
    await fits();
    await button("Overview").click();
    data.field.fill(0);
    data.places = data.places.map((p) => ({ ...p, cloud: Array(49).fill(p.name === "London" ? 15 : 100) }));
    await page.reload();
    await page.getByRole("heading", { name: "No aurora expected in the UK" }).waitFor();
    assert.equal(await page.locator("#peak").textContent(), "0%");
    assert.equal(await page.locator("#target").textContent(), "London");
    await page.getByRole("button", { name: "London, clearest at 22:00 GMT", exact: true }).waitFor();
    assert.ok(await page.locator("#thumb").isVisible());
    const spell = page.getByRole("button", { name: /^Clearest dark spell tonight London / });
    if (width === 390) assert.ok((await spell.boundingBox()).height >= 48, "Clearest spell must be 48px tall");
    await spell.click();
    await page.getByRole("heading", { name: "London", exact: true }).waitFor();
    assert.equal(await page.locator("#target").textContent(), "London");
    assert.equal(await page.locator("#cVal").textContent(), "15%");
    assert.equal(await page.locator("#verdict").textContent(), "Clear skies, no aurora expected");
    await button("Find a place").click();
    await page.locator("#code").fill("Cairngorms");
    await button("Find").click();
    await page.getByRole("heading", { name: "Cairngorms", exact: true }).waitFor();
    await page.locator("#verdict").getByText("Cloud all night", { exact: true }).waitFor();
    await fits();
    await check();
    const privateId = crypto.randomUUID();
    let lookups = 0;
    await page.route("**/api/entitlement?*", (r) => {
      lookups++;
      return r.fulfill({
        json:
          lookups === 1
            ? { status: "pending" }
            : lookups === 2
              ? { status: "active", active: true, plan: "season_pass", token: privateId }
              : { status: "revoked", active: false },
      });
    });
    await page.goto("http://localhost:" + port + "/checkout/success?session_id=cs_test_example");
    await page.getByText("Awaiting payment confirmation").waitFor();
    await page.getByText("Access confirmed").waitFor();
    assert.equal(
      await page.locator("#accessUrl").inputValue(),
      "http://localhost:" + port + "/checkout/success?token=" + privateId,
    );
    await check();
    await page.locator("#magic").click();
    await page.getByText("Subscription ended").waitFor();
    assert.ok(await page.locator("#confirmed").isHidden());
    await page.keyboard.press("Escape");
    await page.waitForURL("http://localhost:" + port + "/");
    for (const path of [hub, "/tonight/edinburgh"]) {
      const body = reports.get(path);
      await page.route("**" + path, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
      await page.goto("http://localhost:" + port + path);
      await page.locator("table").waitFor();
      await check();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(width, "passed");
  }
  await cold(port);
  // Legacy checkout return link persistence on reload (unrelated to the free Alerts waitlist flow).
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
    const sessionId = "cs_test_" + crypto.randomUUID().replaceAll("-", "");
    const accessToken = crypto.randomUUID();
    await page.route("**/api/entitlement?*", (route) =>
      route.fulfill({
        json: { status: "active", active: true, plan: "season_pass", token: accessToken },
      }),
    );
    await page.goto("http://localhost:" + port + "/checkout/success?session_id=" + sessionId);
    await page.getByText("Access confirmed").waitFor();
    const expectedAccessUrl = "http://localhost:" + port + "/checkout/success?token=" + accessToken;
    assert.equal(await page.locator("#accessUrl").inputValue(), expectedAccessUrl);
    await page.reload();
    await page.getByText("Access confirmed").waitFor();
    assert.equal(await page.locator("#accessUrl").inputValue(), expectedAccessUrl);
    assert.deepEqual(errors, []);
    await context.close();
    console.log("checkout return persistence passed");
  }
} finally {
  await browser.close();
  await server.close();
}
