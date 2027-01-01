import assert from "node:assert/strict";
import { mock } from "node:test";
import { report, withoutSnapshot } from "./reports.mjs";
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
  await withoutSnapshot(page, origin);
  const data = snapshot();
  await page.addInitScript(captureCard);
  await page.clock.setFixedTime(start);
  await page.route("**/api/grid", (r) => r.fulfill({ json: data }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  await page.route("https://api.postcodes.io/**", (r) => {
    const { pathname: path, searchParams } = new URL(r.request().url());
    if (path === "/outcodes/EH1") return r.fulfill({ json: { result: { latitude: 55.95, longitude: -3.19 } } });
    if (path !== "/places") return r.abort();
    const places = {
      Sheffield: [
        { name_1: "Sheffield", local_type: "Village", county_unitary: "Cornwall", latitude: 50.09, longitude: -5.56 },
        { name_1: "Sheffield", local_type: "City", district_borough: "Sheffield", latitude: 53.38, longitude: -1.47 },
      ],
      Ashford: [
        { name_1: "Ashford", local_type: "Hamlet", county_unitary: "Devon", latitude: 50.3, longitude: -3.7 },
        { name_1: "Ashford", local_type: "Town", county_unitary: "Surrey", latitude: 51.43, longitude: -0.46 },
        { name_1: "Ashford", local_type: "Town", county_unitary: "Kent", latitude: 51.15, longitude: 0.87 },
      ],
      Newport: [
        { name_1: "Newport", local_type: "Town", county_unitary: "Isle of Wight", latitude: 50.7, longitude: -1.29 },
        {
          name_1: "Casnewydd",
          name_2: "Newport",
          local_type: "City",
          county_unitary: "Newport",
          latitude: 51.59,
          longitude: -3,
        },
      ],
      Whitby: [{ name_1: "Whitby", latitude: 54.49, longitude: -0.61 }],
      Hull: [{ name_1: "Kingston upon Hull", latitude: 53.74, longitude: -0.34 }],
      Southend: [
        { name_1: "Southend", local_type: "Village", latitude: 55.32, longitude: -5.64 },
        { name_1: "Southend-on-Sea", local_type: "City", latitude: 51.54, longitude: 0.71 },
      ],
      Berwick: [
        { name_1: "North Berwick", local_type: "Town", latitude: 56.06, longitude: -2.72 },
        { name_1: "Berwick-upon-Tweed", local_type: "Town", latitude: 55.77, longitude: -2 },
      ],
      Barrow: [{ name_1: "Barrow-in-Furness", local_type: "Town", latitude: 54.11, longitude: -3.23 }],
      "Stoke on Trent": [{ name_1: "Stoke-on-Trent", latitude: 53, longitude: -2.18 }],
      "Kings Lynn": [{ name_1: "King's Lynn", latitude: 52.75, longitude: 0.4 }],
      Swansea: [{ name_1: "Abertawe", name_2: "Swansea", latitude: 51.62, longitude: -3.94 }],
    };
    return r.fulfill({ json: { result: places[searchParams.get("q")] ?? [] } });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(origin);
  const marker = button("Orkney, best chance at 19:00 GMT");
  await marker.waitFor();
  const air = await isolatedStats(page, "air");
  assert.ok(air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20, JSON.stringify(air));
  assert.match(await page.locator("#best").innerText(), /Best chance tonight\s+Orkney\s+1 Jan 19:00 GMT/);
  assert.match(await page.locator("#summary").textContent(), /Orkney.*15%/);
  assert.equal(await page.locator("#status").innerText(), "Oldest inputs · NOAA just now · MET Norway 4h ago");
  await marker.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#place").innerText(), "Orkney");
  assert.equal(await page.locator("#aVal").textContent(), "40%");
  assert.equal(await page.locator("#stamp").innerText(), "1 Jan\n19:00 GMT");
  const slider = page.getByRole("slider");
  await slider.press("ArrowRight");
  await button("Overview").click();
  await page.locator("#overview").waitFor();
  assert.match(await slider.getAttribute("aria-valuetext"), /^1 Jan 20:00 GMT/, "Overview keeps the chosen hour");
  assert.equal(new URL(page.url()).searchParams.get("hour"), String(start + 4 * hour));
  assert.ok(await marker.evaluate((n) => n === document.activeElement));
  await slider.press("Home");
  await page.getByRole("button", { name: /^Best chance tonight/ }).click();
  assert.equal(new URL(page.url()).searchParams.get("spot"), "orkney");
  await page.goBack();
  assert.ok(await page.locator("#overview").isVisible());
  assert.equal(await slider.inputValue(), "0", "Browser Back restores the previous overview");

  async function search(query) {
    await button("Find a place").click();
    await page.locator("#code").fill(query);
    await page.keyboard.press("Enter");
  }
  await search("Sheffield");
  await page.getByRole("heading", { name: "Sheffield" }).waitFor();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("lat"), "53.38");
  assert.ok(await page.getByText("South Yorkshire", { exact: true }).isVisible());
  await search("Newport");
  const choices = page.getByRole("dialog").getByRole("button", { name: /Newport/ });
  await choices.first().waitFor();
  assert.match(await choices.first().innerText(), /City/);
  assert.match(await choices.last().innerText(), /Isle of Wight/);
  await page.locator("#code").fill("Ashford");
  assert.equal(await choices.count(), 0);
  await page.keyboard.press("Enter");
  const kent = page.getByRole("button", { name: /Ashford.*Kent/ });
  await kent.waitFor();
  assert.ok(await page.getByRole("button", { name: /Ashford.*Surrey/ }).isVisible());
  assert.equal(await page.getByRole("button", { name: /Ashford.*Devon/ }).count(), 0);
  await kent.press("Enter");
  await page.reload();
  await page.getByRole("heading", { name: "Ashford", exact: true }).waitFor();
  assert.ok(await page.getByText("Kent", { exact: true }).isVisible());
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("lon"), "0.87");
  await button("Save pin").click();
  await search("Ashford");
  await page.getByRole("button", { name: /Ashford.*Surrey/ }).click();
  assert.ok(await page.getByText("Surrey", { exact: true }).isVisible());

  for (const [name, latitude] of [
    ["Southend", "51.54"],
    ["Berwick", "55.77"],
    ["Barrow", "54.11"],
  ]) {
    await search(name);
    await page.getByRole("heading", { name, exact: true }).waitFor();
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("lat"), latitude, name);
  }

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
    "Hull",
    "Stoke on Trent",
    "Kings Lynn",
    "Swansea",
    "Ballymena",
    "Enniskillen",
    "Coleraine",
    "Larne",
    "Strabane",
    "EH1",
  ]) {
    await search(query);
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
  assert.ok(await page.locator("#night").isVisible(), "Show darkness times on phones");
  assert.match(await page.locator("#night").innerText(), /18:10 GMT to 06:30 GMT/);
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
  assert.match(
    copy,
    /Assumes unchanged aurora activity.*NOAA observed 2027-01-01 11:00 UTC.*Forecast time unavailable.*Oldest MET Norway grid input 2027-01-01 01:00 UTC/,
  );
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
  await checkReplayOverview(browser, origin);
  await checkClock(browser, origin);
  await checkLoading(browser, origin);
  await checkLayout(browser, origin);
}

async function checkReplayOverview(browser, origin) {
  const page = await browser.newPage({ viewport: phone });
  await page.clock.setFixedTime(start);
  await page.route("**/api/grid", (r) => r.fulfill({ json: snapshot() }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  const frame = start - hour / 4;
  await page.route("**/api/history", (r) =>
    r.fulfill({ json: { [start - hour]: snapshot(start - hour), [frame]: snapshot(frame) } }),
  );
  await page.goto(origin);
  const replay = page.getByRole("button", { name: "72h replay" });
  await replay.click();
  const slider = page.getByRole("slider");
  await page.getByRole("slider", { name: "Archived frame" }).press("End");
  await page.getByRole("button", { name: "Orkney, selected place" }).click();
  await page.getByRole("button", { name: "Overview" }).click();
  await page.locator("#overview").waitFor();
  assert.equal(await replay.getAttribute("aria-pressed"), "true", "Overview keeps replay open");
  assert.match(await slider.getAttribute("aria-valuetext"), /^1 Jan 15:45 GMT/, "Overview keeps the archived frame");
  await page.close();
  console.log("Overview preserves replay and its selected frame");
}

async function checkClock(browser, origin) {
  const page = await browser.newPage({ viewport: phone });
  const evening = start + 4 * hour;
  await withoutSnapshot(page, origin);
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
  const overview = page.getByRole("button", { name: "Overview" });
  await overview.click();
  await slider.press("ArrowRight");
  await page.getByRole("button", { name: "Orkney, selected place" }).click();
  await page.clock.fastForward(2 * hour);
  assert.match(await slider.getAttribute("aria-valuetext"), /^Now 02:00 GMT/);
  assert.ok(!new URL(page.url()).searchParams.has("hour"));
  await overview.click();
  await page.locator("#overview").waitFor();
  assert.ok(await page.getByRole("dialog").isHidden(), "An elapsed overview hour should not open a dialog");
  assert.match(await slider.getAttribute("aria-valuetext"), /^Now 02:00 GMT/);
  assert.equal(page.url(), origin + "/");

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
  await withoutSnapshot(page, origin);
  await page.clock.setFixedTime(start);
  await page.route("**/api/grid", (r) => r.fulfill({ json: snapshot() }));
  await page.route("**/api/bz", (r) => r.fulfill({ json: {} }));
  await page.goto(origin + "/?spot=york");
  await page.getByRole("heading", { name: "York", exact: true }).waitFor();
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
  await page.locator("#overview").waitFor();
  await page.goBack();
  assert.equal(new URL(page.url()).searchParams.get("spot"), "york");
  await page.getByRole("heading", { name: "York", exact: true }).waitFor();
  assert.ok((await page.getByRole("button", { name: "York, selected place" }).boundingBox()).width >= 48);
  const session = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
  const reset = page.getByRole("button", { name: "Reset map" });
  const marker = page.getByRole("button", { name: /^Orkney, best chance/ });
  for (const { width, height, fingers } of [
    { width: 390, height: 1100, fingers: [90] },
    { width: 844, height: 390, fingers: [555, 655] },
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin);
    await marker.waitFor();
    const link = await page.getByRole("link", { name: "UK outlook" }).boundingBox();
    assert.ok(link.width >= 48 && link.height >= 48, JSON.stringify(link));
    await page.getByRole("button", { name: "Zoom in" }).click();
    await reset.waitFor();
    const before = await marker.boundingBox();
    // Chromium can redirect a touch near a marker to its button.
    const hits = await page.locator("#map").evaluateHandle((map) => {
      const targets = [];
      map.addEventListener("pointerdown", (e) => targets.push(e.target.closest("button")?.innerText ?? "map"));
      return targets;
    });
    const drag = (y) => fingers.map((x, id) => ({ x, y, id }));
    await touch("touchStart", ...drag(310));
    assert.deepEqual(
      await hits.jsonValue(),
      fingers.map(() => "map"),
      "Every finger starts on empty map",
    );
    await touch("touchMove", ...drag(280));
    await touch("touchMove", ...drag(253));
    await touch("touchEnd");
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.ok(Math.abs((await marker.boundingBox()).y - before.y + 57) < 2, "Vertical pan at " + width + "px");
    await reset.click();
    await reset.waitFor({ state: "hidden" });
  }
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
  console.log("Text zoom, Back after Overview, touch targets, zoomed panning, pinch and page scrolling passed");
}
