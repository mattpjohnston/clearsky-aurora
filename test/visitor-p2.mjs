import assert from "node:assert/strict";
import test, { mock } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { createServer } from "vite";
import { isolatedStats } from "./cold.mjs";
import { hub, report, withoutSnapshot } from "./reports.mjs";

const port = Number(process.env.VISITOR_P2_PORT ?? 5192);
const origin = "http://localhost:" + port;
const now = Date.UTC(2027, 0, 1, 22);
const viewports = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
];

function parseRgb(css) {
  const match = css.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  assert.ok(match, `expected rgb color, got ${css}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isGreenDominant([r, g, b]) {
  return g > r + 12 && g > b + 12;
}

async function makeGrid(demo, field, cloudFor) {
  return {
    ...demo,
    start: now,
    mode: "live",
    kp: 2.3,
    field,
    observed: new Date(now - 4 * 60000).toISOString(),
    forecast: new Date(now + 46 * 60000).toISOString(),
    kpObserved: now - 2 * 60000,
    metUpdated: now - 12 * 60000,
    places: demo.places.map((place) => ({
      ...place,
      cloud: Array.from({ length: 49 }, (_, i) => cloudFor(place, i)),
    })),
  };
}

async function auditMarkers(page, label) {
  const audit = await page.evaluate(async () => {
    await document.fonts.ready;
    const mapRect = document.getElementById("map").getBoundingClientRect();
    const chrome = ["tools", "panel", "key", "target"]
      .map((id) => ({ id, r: document.getElementById(id).getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0);
    const buttons = [...document.querySelectorAll("#markers button")].map((btn) => {
      const r = btn.getBoundingClientRect();
      const pill = btn.querySelector("b").getBoundingClientRect();
      return {
        text: btn.innerText.replace(/\s+/g, " ").trim(),
        active: btn.classList.contains("active"),
        r: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
        pill: { left: pill.left, right: pill.right, top: pill.top, bottom: pill.bottom },
      };
    });
    const overlaps = [];
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i].r;
        const b = buttons[j].r;
        if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
          overlaps.push([buttons[i].text, buttons[j].text]);
        }
      }
    }
    const undersized = buttons
      .filter((b) => b.r.width < 48 || b.r.height < 48)
      .map((b) => [b.text, b.r.width, b.r.height]);
    const clipped = buttons
      .filter(
        (b) =>
          b.r.left < mapRect.left - 0.5 ||
          b.r.right > mapRect.right + 0.5 ||
          b.r.top < mapRect.top - 0.5 ||
          b.r.bottom > mapRect.bottom + 0.5,
      )
      .map((b) => b.text);
    const chromeHits = [];
    for (const btn of buttons) {
      for (const { id, r } of chrome) {
        if (btn.r.left < r.right && btn.r.right > r.left && btn.r.top < r.bottom && btn.r.bottom > r.top) {
          chromeHits.push([btn.text, id]);
        }
      }
    }
    const stolen = [];
    for (const btn of document.querySelectorAll("#markers button")) {
      const r = btn.getBoundingClientRect();
      const name = btn.innerText.replace(/\s+/g, " ").trim();
      for (const fy of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        for (const fx of [0.1, 0.5, 0.9]) {
          const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy)?.closest("button");
          if (hit !== btn) {
            stolen.push({ intended: name, got: hit?.innerText?.replace(/\s+/g, " ").trim() ?? null, fx, fy });
          }
        }
      }
    }
    return {
      count: buttons.length,
      names: buttons.map((b) => b.text),
      overlaps,
      undersized,
      clipped,
      chromeHits,
      stolen,
    };
  });
  assert.ok(audit.count > 0, `${label}: expected visible markers`);
  assert.deepEqual(audit.overlaps, [], `${label}: overlapping marker hit areas`);
  assert.deepEqual(audit.undersized, [], `${label}: marker hit areas below 48x48`);
  assert.deepEqual(audit.clipped, [], `${label}: marker hit areas clipped by map bounds`);
  assert.deepEqual(audit.chromeHits, [], `${label}: marker hit areas overlapping map chrome`);
  assert.deepEqual(audit.stolen, [], `${label}: taps inside marker hit area stolen by another control`);
  return audit;
}

await test("visitor P2 fixes hold across desktop and mobile without breaking cold #air, 48px targets, report URLs, or free Alerts", async (t) => {
  const server = await createServer({ server: { port, strictPort: true } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  t.after(() => browser.close());

  const seedPage = await browser.newPage();
  const demo = await (await seedPage.request.get(origin + "/api/demo")).json();
  await seedPage.close();

  // P2 #1 & #3: 0% aurora everywhere, Belfast clearest for 4h tonight, then cloudy.
  const zeroField = Array(3159).fill(0);
  const zeroGrid = await makeGrid(demo, zeroField, (place, i) => (place.name === "Belfast" ? (i < 4 ? 8 : 75) : 85));

  // P2 #2 Case A: Shetland has 5% aurora + 18% cloud (clear); Belfast has 0% aurora + 2% cloud (clearer).
  const northField = Array(3159).fill(0);
  northField[(60 - 40) * 81 + (-1 + 35)] = 5; // Shetland
  northField[(59 - 40) * 81 + (-3 + 35)] = 3; // Orkney
  const northClearGrid = await makeGrid(demo, northField, (place, i) =>
    place.name === "Belfast" ? (i < 4 ? 2 : 80) : place.name === "Shetland" ? (i < 4 ? 18 : 75) : 80,
  );

  // P2 #2 Case B: Shetland has 5% aurora + 65% cloud (cloudy); Belfast has 0% aurora + 2% cloud (clear).
  const northCloudyGrid = await makeGrid(demo, northField, (place, i) =>
    place.name === "Belfast" ? (i < 4 ? 2 : 80) : 65,
  );

  // P2 #3 active storm: Shetland has 45% aurora + 15% cloud for 4h tonight, then 80% cloud.
  const activeField = Array(3159).fill(0);
  activeField[(60 - 40) * 81 + (-1 + 35)] = 45;
  const activeGrid = await makeGrid(demo, activeField, (_place, i) => (i < 4 ? 15 : 80));

  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await withoutSnapshot(page, origin);
    await page.clock.setFixedTime(now);

    let activeData = zeroGrid;
    await page.route("**/api/grid", (route) => route.fulfill({ json: activeData }));
    await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));

    // --- 1. P2 #1 ("Clearest dark spell tonight") + P2 #3 (non-green chart & honest key) + cold #air ---
    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();
    await page.evaluate(() => document.fonts.ready);

    const air = await isolatedStats(page, "air");
    assert.ok(
      air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20,
      `${viewport.name} cold #air must paint: ${JSON.stringify(air)}`,
    );

    assert.equal(await page.locator("#bestTitle").innerText(), "Clearest dark spell tonight");
    assert.equal(await page.locator("#bestName").innerText(), "Belfast");
    assert.match(await page.locator("#summary").innerText(), /Clearest dark spell tonight in Belfast/);
    const bestBox = await page.locator("#best").boundingBox();
    assert.ok(
      bestBox.width >= 48 && bestBox.height >= 48,
      `${viewport.name} #best tap target: ${JSON.stringify(bestBox)}`,
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);

    // P2 #3: On a 0% aurora night, neither #chartKey nor the rendered #graph canvas may use green.
    const zeroChart = await page.evaluate(() => {
      const spans = [...document.querySelectorAll("#chartKey span")];
      const swatches = spans.map((span) => {
        const before = getComputedStyle(span, "::before");
        return {
          label: span.textContent.trim(),
          bg: before.backgroundColor,
          shadow: before.boxShadow,
        };
      });
      const canvas = document.getElementById("graph");
      const ctx = canvas.getContext("2d");
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let greenPixels = 0;
      const clearBg = getComputedStyle(document.documentElement).getPropertyValue("--chart-clear").trim();
      const darkBg = getComputedStyle(document.documentElement).getPropertyValue("--chart-dark").trim();
      const hexToRgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16));
      const [cr, cg, cb] = hexToRgb(clearBg);
      const [dr, dg, db] = hexToRgb(darkBg);
      let clearPixels = 0;
      let darkPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (g > r + 15 && g > b + 15) greenPixels++;
        if (Math.abs(r - cr) <= 2 && Math.abs(g - cg) <= 2 && Math.abs(b - cb) <= 2) clearPixels++;
        if (Math.abs(r - dr) <= 2 && Math.abs(g - dg) <= 2 && Math.abs(b - db) <= 2) darkPixels++;
      }
      return { swatches, greenPixels, clearPixels, darkPixels, total: width * height };
    });
    assert.deepEqual(
      zeroChart.swatches.map((s) => s.label),
      ["Dark", "Clear and dark"],
    );
    for (const swatch of zeroChart.swatches) {
      assert.equal(
        isGreenDominant(parseRgb(swatch.bg)),
        false,
        `${viewport.name}: #chartKey "${swatch.label}" swatch must not be green (${swatch.bg})`,
      );
    }
    assert.notEqual(zeroChart.swatches[0].bg, zeroChart.swatches[1].bg, "Dark and Clear and dark swatches must differ");
    assert.notEqual(zeroChart.swatches[1].shadow, "none", "Clear and dark swatch must include its top edge cue");
    assert.equal(
      zeroChart.greenPixels,
      0,
      `${viewport.name}: 0% aurora chart must contain zero green pixels (found ${zeroChart.greenPixels})`,
    );
    assert.ok(zeroChart.clearPixels > 50, `${viewport.name}: clear-and-dark band missing from chart`);
    assert.ok(zeroChart.darkPixels > 50, `${viewport.name}: cloudy dark band missing from chart`);

    const { violations: zeroViolations } = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(zeroViolations, [], `${viewport.name}: axe violations on 0% overview`);

    // --- 2. P2 #2 Case A: Clear 5% Shetland beats clearer 0% Belfast ---
    activeData = northClearGrid;
    await page.reload();
    await page.locator("#markers button").first().waitFor();
    assert.equal(await page.locator("#best").isVisible(), true);
    assert.equal(await page.locator("#bestName").innerText(), "Shetland");
    assert.equal(await page.locator("#bestTitle").innerText(), "Best clear spell tonight");
    assert.equal(await page.locator("#target").innerText(), "Shetland");
    assert.equal(await page.locator("#aVal").innerText(), "5%");
    const activeMarkersClear = await page.locator("#markers button.active").allInnerTexts();
    assert.ok(activeMarkersClear.length > 0 && activeMarkersClear.every((text) => text.includes("Shetland")));
    assert.ok(activeMarkersClear.every((text) => !text.includes("Belfast")));

    // --- 3. P2 #2 Case B: Cloudy 5% Shetland still prevents highlighting 0% Belfast ---
    activeData = northCloudyGrid;
    await page.reload();
    await page.locator("#markers button").first().waitFor();
    assert.equal(await page.locator("#best").isHidden(), true, `${viewport.name}: #best must not highlight 0% Belfast`);
    assert.equal(await page.locator("#target").innerText(), "Shetland");
    assert.equal(await page.locator("#aVal").innerText(), "5%");
    const activeMarkersCloudy = await page.locator("#markers button.active").allInnerTexts();
    assert.deepEqual(activeMarkersCloudy, ["Shetland"]);

    // --- 4. P2 #3 on active 45% aurora night: green is ONLY the aurora trace, not the clear-and-dark band ---
    activeData = activeGrid;
    await page.reload();
    await page.locator("#markers button").first().waitFor();
    const activeChart = await page.evaluate(() => {
      const canvas = document.getElementById("graph");
      const ctx = canvas.getContext("2d");
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let greenPixels = 0;
      const clearBg = getComputedStyle(document.documentElement).getPropertyValue("--chart-clear").trim();
      const [cr, cg, cb] = [0, 2, 4].map((i) => parseInt(clearBg.slice(1 + i, 3 + i), 16));
      let clearPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (g > r + 15 && g > b + 15) greenPixels++;
        if (Math.abs(r - cr) <= 2 && Math.abs(g - cg) <= 2 && Math.abs(b - cb) <= 2) clearPixels++;
      }
      // On a 45% aurora night, green pixels belong only to the thin 1.5px aurora line + marker,
      // never filling the clear-and-dark band area.
      return { greenRatio: greenPixels / (width * height), greenPixels, clearPixels };
    });
    assert.ok(activeChart.greenPixels > 20, `${viewport.name}: aurora trace should render green on 45% night`);
    assert.ok(
      activeChart.greenRatio < 0.08,
      `${viewport.name}: green must stay on the aurora line, not fill the clear-and-dark band (${JSON.stringify(activeChart)})`,
    );
    assert.ok(activeChart.clearPixels > 50, `${viewport.name}: non-green clear-and-dark band must still render`);

    // --- 5. P2 #4: Cairngorms/Northumberland hit-area overlap fix ---
    await auditMarkers(page, `${viewport.name} active (1x zoom)`);
    const cairngorms = page.getByRole("button", { name: "Cairngorms", exact: true });
    await cairngorms.waitFor();
    const cairngormsBox = await cairngorms.boundingBox();
    assert.ok(cairngormsBox.width >= 48 && cairngormsBox.height >= 48);
    // Tap near the lower edge of Cairngorms (where Northumberland's 48px button previously stole taps).
    await page.mouse.click(cairngormsBox.x + cairngormsBox.width * 0.5, cairngormsBox.y + cairngormsBox.height - 4);
    await page.getByRole("heading", { name: "Cairngorms", exact: true }).waitFor();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.locator("#overview").waitFor();

    // When both Cairngorms and Northumberland are visible (1x on desktop, zoomed in on mobile),
    // verify zero overlap and that clicking Cairngorms's bottom selects Cairngorms while Northumberland's top selects Northumberland.
    if (viewport.name === "mobile") {
      await page.getByRole("button", { name: "Zoom in", exact: true }).click();
      await page.getByRole("button", { name: "Zoom in", exact: true }).click();
      await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    }
    await page.getByRole("button", { name: "Cairngorms", exact: true }).waitFor();
    await page.getByRole("button", { name: "Northumberland", exact: true }).waitFor();
    await auditMarkers(page, `${viewport.name} both Cairngorms and Northumberland visible`);

    const cBox = await page.getByRole("button", { name: "Cairngorms", exact: true }).boundingBox();
    const nBox = await page.getByRole("button", { name: "Northumberland", exact: true }).boundingBox();
    assert.ok(
      cBox.y + cBox.height <= nBox.y ||
        nBox.y + nBox.height <= cBox.y ||
        cBox.x + cBox.width <= nBox.x ||
        nBox.x + nBox.width <= cBox.x,
      `${viewport.name}: Cairngorms (${JSON.stringify(cBox)}) and Northumberland (${JSON.stringify(nBox)}) must not overlap`,
    );

    await page.mouse.click(cBox.x + cBox.width * 0.5, cBox.y + cBox.height - 3);
    await page.getByRole("heading", { name: "Cairngorms", exact: true }).waitFor();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.locator("#overview").waitFor();

    const nBoxAgain = await page.getByRole("button", { name: "Northumberland", exact: true }).boundingBox();
    await page.mouse.click(nBoxAgain.x + nBoxAgain.width * 0.5, nBoxAgain.y + 3);
    await page.getByRole("heading", { name: "Northumberland", exact: true }).waitFor();

    // --- 6. Alerts waitlist stays free with no checkout ---
    await page.getByRole("button", { name: "Alerts", exact: true }).click();
    await page.getByRole("heading", { name: "Alerts waitlist", exact: true }).waitFor();
    const dialogText = await page.getByRole("dialog").innerText();
    assert.match(dialogText, /not live yet.*no charge/is);
    assert.doesNotMatch(dialogText, /checkout|continue to pay|stripe|£\s*\d+/i);
    await page.keyboard.press("Escape");

    assert.deepEqual(errors, [], `${viewport.name}: unexpected page errors`);
    await context.close();
  }

  // --- 7. Intermediate desktop width (1024x768) & narrow phone (320x568) marker + copy checks ---
  {
    const narrow = await browser.newPage({ viewport: { width: 320, height: 568 } });
    await withoutSnapshot(narrow, origin);
    await narrow.clock.setFixedTime(now);
    await narrow.route("**/api/grid", (route) => route.fulfill({ json: zeroGrid }));
    await narrow.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await narrow.goto(origin);
    await narrow.locator("#markers button").first().waitFor();
    assert.equal(await narrow.locator("#bestTitle").innerText(), "Clearest dark spell tonight");
    assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth), 320);
    await auditMarkers(narrow, "320x568 narrow phone");
    await narrow.close();

    const mid = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    await withoutSnapshot(mid, origin);
    await mid.clock.setFixedTime(now);
    await mid.route("**/api/grid", (route) => route.fulfill({ json: activeGrid }));
    await mid.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await mid.goto(origin);
    await mid.locator("#markers button").first().waitFor();
    await auditMarkers(mid, "1024x768 desktop");
    await mid.close();
  }

  // --- 8. Report pages: non-green .clear rows, non-zero hub highlight, preserved local report-hour URL ---
  {
    let hubHtml;
    let belfastHtml;
    mock.timers.enable({ apis: ["Date"], now });
    try {
      hubHtml = await (await report(hub, "GET", "live", northCloudyGrid)).text();
      belfastHtml = await (await report("/tonight/belfast", "GET", "live", northCloudyGrid)).text();
    } finally {
      mock.timers.reset();
    }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route(origin + hub, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: hubHtml }),
    );
    await page.route(origin + "/tonight/belfast", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: belfastHtml }),
    );

    await page.goto(origin + hub);
    assert.ok(await page.getByRole("heading", { name: "Shetland readings", exact: true }).isVisible());
    assert.equal(
      await page.getByRole("link", { name: "Open Shetland on the map" }).getAttribute("href"),
      "/?spot=shetland",
    );

    await page.goto(origin + "/tonight/belfast");
    assert.ok(await page.getByText(/Clearest dark spell tonight in Belfast/).isVisible());
    assert.equal(
      await page.getByRole("link", { name: "Open Belfast on the map" }).getAttribute("href"),
      "/?spot=belfast&hour=" + now,
    );
    const clearRowBg = await page
      .locator("tbody tr.clear")
      .first()
      .evaluate((tr) => getComputedStyle(tr).backgroundColor);
    assert.equal(isGreenDominant(parseRgb(clearRowBg)), false, `report tr.clear must not be green (${clearRowBg})`);
    await page.close();
  }
});
