import assert from "node:assert/strict";
import { mock } from "node:test";
import { report } from "./reports.mjs";
import { isolatedStats } from "./cold.mjs";

const hour = 3600000;
const start = Date.UTC(2027, 0, 1, 16);
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

function snapshot(at = start) {
  const field = Array(3159).fill(0);
  field[(59 - 40) * 81 + 32] = 40;
  return {
    start: at,
    mode: "live",
    kp: 2,
    observed: new Date(at).toISOString(),
    kpObserved: at,
    metUpdated: at - 4 * hour,
    field,
    places: [
      { name: "Orkney", lat: 59, lon: -3.1, cloud: Array(49).fill(15) },
      { name: "London", lat: 51.51, lon: -0.13, cloud: Array(49).fill(2) },
    ],
  };
}

// Capture what was drawn on the downloaded PNG, independently of the page text.
export function captureCard() {
  window.card = [];
  const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "fillText").value;
  CanvasRenderingContext2D.prototype.fillText = function (...args) {
    if (this.canvas.width === 3840 && this.canvas.height === 2160) window.card.push([args[0], this.fillStyle]);
    return draw.apply(this, args);
  };
}

async function checkJourney(browser, origin) {
  const page = await browser.newPage({ viewport: phone, hasTouch: true });
  const data = snapshot();
  await page.addInitScript(captureCard);
  await page.clock.setFixedTime(start);
  await page.route("**/api/grid", (r) => r.fulfill({ json: data }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  await page.route("https://api.postcodes.io/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/outcodes/EH1") return r.fulfill({ json: { result: { latitude: 55.95, longitude: -3.19 } } });
    if (path === "/places" && new URL(r.request().url()).searchParams.get("q") === "Whitby") {
      return r.fulfill({ json: { result: [{ name_1: "Whitby", latitude: 54.49, longitude: -0.61 }] } });
    }
    return r.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(origin);
  const marker = button("Orkney, best chance at 19:00 GMT");
  await marker.waitFor();
  const air = await isolatedStats(page, "air");
  assert.ok(air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20, JSON.stringify(air));
  assert.match(await page.locator("#best").innerText(), /Best chance tonight\s+Orkney\s+1 Jan 19:00 GMT/);
  assert.match(await page.locator("#summary").textContent(), /Orkney.*15%/);
  assert.equal(await page.locator("#status").innerText(), "NOAA just now · MET Norway 4h ago");
  await marker.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#place").innerText(), "Orkney");
  assert.equal(await page.locator("#aVal").textContent(), "40%");
  assert.equal(await page.locator("#stamp").innerText(), "1 Jan\n19:00 GMT");
  await button("Overview").click();
  assert.ok(await marker.evaluate((n) => n === document.activeElement));
  await page.getByRole("slider").press("Home");
  await page.getByRole("button", { name: /^Best chance tonight/ }).click();
  assert.equal(new URL(page.url()).searchParams.get("spot"), "orkney");
  await page.goBack();
  assert.ok(await page.locator("#overview").isVisible());

  for (const query of [
    "Birmingham",
    "Liverpool",
    "Leeds",
    "Bristol",
    "Derry",
    "Londonderry",
    "Omagh",
    "Durham",
    "Skye",
    "Whitby",
    "EH1",
  ]) {
    await button("Find a place").click();
    await page.locator("#code").fill(query);
    await page.keyboard.press("Enter");
    const name = query === "Skye" ? "Isle of Skye" : query === "Londonderry" ? "Derry" : query;
    await page.getByRole("heading", { name, exact: true }).waitFor();
    assert.ok(await page.locator("#place").evaluate((n) => n === document.activeElement));
  }
  assert.match(page.url(), /#lat=55.95&lon=-3.19&name=EH1$/);
  await page.reload();
  await page.getByRole("heading", { name: "EH1", exact: true }).waitFor();
  await button("Find a place").click();
  await page.locator("#code").fill("Orkney");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Orkney", exact: true }).waitFor();
  assert.equal(await page.locator("#verdict").getAttribute("aria-live"), "polite");
  assert.equal(await page.locator("#verdict").innerText(), "Aurora possible");
  assert.match(await page.locator("#reason").innerText(), /Not fully dark at 16:00 GMT/);
  assert.match(await page.locator("#night").innerText(), /18:10 GMT to 06:30 GMT/);
  const slider = page.getByRole("slider");
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "1 Jan 17:00 GMT, 40% aurora, 15% cloud, Not fully dark");
  assert.equal(new URL(page.url()).searchParams.get("hour"), String(start + hour));
  await page.reload();
  await page.locator("#verdict").waitFor();
  assert.equal(await slider.inputValue(), "1");
  assert.equal(await page.locator("#verdict").innerText(), "Aurora possible");
  await page.goBack();
  await page.getByRole("heading", { name: "EH1", exact: true }).waitFor();
  await page.goto(origin + "/?spot=OrKnEy&hour=3");
  await page.getByRole("heading", { name: "Orkney", exact: true }).waitFor();
  assert.equal(await slider.inputValue(), "3");
  await page.goto(origin + "/?spot=nope");
  await page.getByRole("dialog").waitFor();
  assert.match(await page.locator("#searchMessage").innerText(), /know that place/);
  await page.goto(origin + "/?hour=999");
  await page.getByRole("heading", { name: "Hour unavailable" }).waitFor();

  data.observed = new Date(start - 5 * hour).toISOString();
  data.metUpdated = start - 15 * hour;
  await page.goto(origin + "/?place=orkney");
  await page.locator("#verdict").waitFor();
  const verdict = await page.locator("#verdict").innerText();
  const download = page.waitForEvent("download");
  await button("Export 4K card").click();
  await download;
  const card = await page.evaluate(() => window.card);
  const copy = card.map(([line]) => line).join("\n");
  assert.match(copy, /One aurora reading for all hours.*NOAA 2027-01-01 11:00 UTC.*MET Norway 2027-01-01 01:00 UTC/);
  assert.match(copy, /Exported 2027-01-01 16:00 UTC/);
  assert.match(copy, /Tonight +Aurora possible/);
  assert.doesNotMatch(copy, /No full darkness|Aurora shown at its latest reading/);
  assert.equal(card.find(([line]) => line.includes("Stale"))[1], "#ffca85");
  assert.equal(card.find(([line]) => line === "Aurora 40%")[1], "#f4f6f8");

  mock.timers.enable({ apis: ["Date"], now: start });
  let html;
  try {
    html = await (await report("/tonight/orkney", "GET", "live", data)).text();
  } finally {
    mock.timers.reset();
  }
  await page.route("**/tonight/orkney", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto(origin + "/tonight/orkney");
  assert.equal(await page.locator(".answer").evaluate((p) => p.firstChild.textContent), verdict);
  for (const link of await page.getByRole("link").all()) {
    const box = await link.boundingBox();
    assert.ok(box.height >= 48 && box.width >= 48, await link.textContent());
  }
  await page.getByRole("link", { name: "Open Orkney on the map" }).click();
  await page.locator("#verdict").waitFor();
  assert.equal(await slider.inputValue(), "3");
  assert.equal(await page.locator("#verdict").innerText(), verdict);
  await page.close();
  console.log("Recommendation, place search, history, card and report passed");
}
export async function polish(browser, origin) {
  await checkJourney(browser, origin);
  await checkClock(browser, origin);
  await checkLoading(browser, origin);
  await checkLayout(browser, origin);
}

async function checkClock(browser, origin) {
  const page = await browser.newPage({ viewport: phone });
  const evening = start + 4 * hour;
  await page.clock.install({ time: evening + 57 * 60000 });
  let data = snapshot(evening);
  let offline = false;
  await page.route("**/api/grid", (r) => (offline ? r.abort() : r.fulfill({ json: data })));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  await page.goto(origin + "/?spot=orkney&hour=7");
  const slider = page.getByRole("slider");
  await slider.waitFor();
  assert.equal(await slider.inputValue(), "7");
  assert.match(await slider.getAttribute("aria-valuetext"), /03:00 GMT/);
  data = snapshot(evening + hour);
  data.places[0].cloud[6] = 5;
  data.places[0].cloud[7] = 95;
  data.places[0].cloud[3] = 22;
  await page.clock.fastForward(300000);
  await page.locator("#cVal").getByText("5%", { exact: true }).waitFor();
  assert.equal(await slider.inputValue(), "6");
  assert.equal(new URL(page.url()).searchParams.get("hour"), String(evening + 7 * hour));
  assert.match(await slider.getAttribute("aria-valuetext"), /03:00 GMT, 40% aurora, 5% cloud/);
  await slider.press("Home");
  offline = true;
  await page.clock.fastForward(3 * hour);
  await page
    .locator("#status")
    .getByText(/Stale NOAA/)
    .waitFor();
  assert.match(await slider.getAttribute("aria-valuetext"), /^Now 00:00 GMT, 40% aurora, 22% cloud/);
  assert.equal(await page.locator("#cVal").textContent(), "22%");
  assert.equal(await slider.getAttribute("max"), "45");
  await slider.press("ArrowRight");
  await page.clock.fastForward(2 * hour);
  assert.match(await slider.getAttribute("aria-valuetext"), /^Now 02:00 GMT/);
  assert.ok(!new URL(page.url()).searchParams.has("hour"));

  offline = false;
  data = snapshot(Date.UTC(2027, 2, 28, 20));
  await page.clock.setFixedTime(data.start);
  await page.goto(origin);
  await slider.waitFor();
  assert.match(await slider.getAttribute("aria-valuetext"), /^Now 21:00 BST/);
  await page.close();
  console.log("Rollover, offline Now and BST passed");
}

async function checkLoading(browser, origin) {
  const data = snapshot();
  data.field.fill(1);
  const page = await browser.newPage({ viewport: phone });
  await page.clock.setFixedTime(start);
  let available = false;
  await page.route("**/api/**", (r) =>
    available ? r.fulfill({ json: r.request().url().endsWith("/grid") ? data : {} }) : r.fulfill({ status: 503 }),
  );
  const map = Promise.withResolvers();
  await page.route("**/map.js", async (r) => {
    await map.promise;
    await r.continue();
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const retry = page.getByRole("button", { name: "Try again" });
  await retry.waitFor();
  assert.equal(await page.locator("#status").textContent(), "Live readings unavailable");
  assert.ok(await page.locator("#locate").evaluate((n) => n.inert && Number(getComputedStyle(n).opacity) < 1));
  available = true;
  await retry.click();
  await page.getByRole("heading", { name: "Aurora unlikely in the UK" }).waitFor();
  assert.ok(await retry.isHidden());
  await page.getByRole("button", { name: "Find a place" }).click();
  await page.getByRole("dialog").waitFor();
  assert.ok(await page.locator("#stage").evaluate((n) => n.inert));
  await page.keyboard.press("Escape");
  map.resolve();
  await page.getByRole("button", { name: "London, clearest at 19:00 GMT" }).waitFor();
  for (const file of ["app", "sky", "map"]) {
    const fail = (r) => r.abort();
    await page.route("**/" + file + ".js", fail);
    await page.reload();
    await page.getByRole("link", { name: "Reload the map" }).waitFor();
    await page.unroute("**/" + file + ".js", fail);
    await page.getByRole("link", { name: "Reload the map" }).click();
    await page.locator("#markers button").first().waitFor();
  }
  await page.close();
  console.log("Failed requests, slow map and module recovery passed");
}

async function checkLayout(browser, origin) {
  const page = await browser.newPage({ viewport: phone, hasTouch: true });
  await page.clock.setFixedTime(start);
  await page.route("**/api/grid", (r) => r.fulfill({ json: snapshot() }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  await page.goto(origin);
  await page.locator("#markers button").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const viewport of [phone, desktop]) {
    await page.setViewportSize(viewport);
    await page.addStyleTag({ content: "html {font-size:200%}" });
    const layout = await page.evaluate(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect();
      return {
        width: document.documentElement.scrollWidth,
        clear: box("panel").bottom <= box("play").top && box("panel").bottom <= box("forecast").top,
        graph: box("graph").height,
        target: box("target").width,
      };
    });
    assert.equal(layout.width, viewport.width);
    assert.ok(layout.clear && layout.graph >= 140 && layout.target >= 48, JSON.stringify(layout));
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Find a place" }).click();
  await page.locator("#code").fill("Brecon Beacons");
  await page.keyboard.press("Enter");
  const reason = page.locator("#reason");
  await reason.waitFor();
  const rows = await reason.evaluate((n) => n.offsetHeight / parseFloat(getComputedStyle(n).lineHeight));
  assert.ok(rows <= 3, "Selected hour should fit at 200% text zoom, got " + rows + " lines");
  await page.getByRole("button", { name: "Overview" }).click();
  await page.goto(origin + "/?spot=york");
  await page.getByRole("heading", { name: "York", exact: true }).waitFor();
  assert.ok((await page.getByRole("button", { name: "York, selected place" }).boundingBox()).width >= 48);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(origin);
  await page.locator("#markers button").first().waitFor();
  const link = await page.getByRole("link", { name: "UK outlook" }).boundingBox();
  assert.ok(link.width >= 48 && link.height >= 48, JSON.stringify(link));
  const session = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
  const fingers = (span) => [
    { x: 625 - span, y: 155, id: 1 },
    { x: 625 + span, y: 155, id: 2 },
  ];
  await touch("touchStart", ...fingers(20));
  await touch("touchMove", ...fingers(55));
  await touch("touchEnd");
  await page.getByRole("button", { name: "Reset map" }).waitFor();
  assert.ok(await page.locator("#details").isHidden());
  await touch("touchStart", { x: 610, y: 280 });
  await touch("touchMove", { x: 610, y: 235 });
  await touch("touchMove", { x: 610, y: 115 });
  await touch("touchEnd");
  await page.waitForFunction(() => window.scrollY > 0);
  await page.close();
  console.log("Text zoom, landscape targets, pinch and page scrolling passed");
}
