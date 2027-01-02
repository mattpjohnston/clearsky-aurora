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

// Catches dark green tokens such as --ink (#09271e -> rgb(9,39,30), g-b=9) and old --chart-clear (#194639).
function isGreenDominant([r, g, b]) {
  return g > r + 4 && g > b + 4;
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
    const buttons = [...document.querySelectorAll("#markers button")].map((btn) => {
      const r = btn.getBoundingClientRect();
      const pill = btn.querySelector("b").getBoundingClientRect();
      const clipTop = Number.parseFloat(btn.style.getPropertyValue("--clip-top") || "0");
      const clipBottom = Number.parseFloat(btn.style.getPropertyValue("--clip-bottom") || "0");
      return {
        text: btn.innerText.replace(/\s+/g, " ").trim(),
        active: btn.classList.contains("active"),
        r: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
        hit: {
          left: r.left,
          right: r.right,
          top: Math.max(mapRect.top, r.top + clipTop),
          bottom: Math.min(mapRect.bottom, r.bottom - clipBottom),
        },
        pill: { left: pill.left, right: pill.right, top: pill.top, bottom: pill.bottom },
      };
    });
    const hitOverlaps = [];
    const pillOverlaps = [];
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i].hit;
        const b = buttons[j].hit;
        if (a.left < b.right && a.right > b.left && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) {
          hitOverlaps.push([buttons[i].text, buttons[j].text]);
        }
        const pa = buttons[i].pill;
        const pb = buttons[j].pill;
        if (pa.left < pb.right && pa.right > pb.left && pa.top < pb.bottom && pa.bottom > pb.top) {
          pillOverlaps.push([buttons[i].text, buttons[j].text]);
        }
      }
    }
    const undersized = buttons
      .filter((b) => b.r.width < 48 || b.r.height < 48)
      .map((b) => [b.text, b.r.width, b.r.height]);
    const clippedPills = buttons
      .filter(
        (b) =>
          b.r.left < mapRect.left - 0.5 ||
          b.r.right > mapRect.right + 0.5 ||
          b.pill.top < mapRect.top - 0.5 ||
          b.pill.bottom > mapRect.bottom + 0.5,
      )
      .map((b) => b.text);
    const pillStolen = [];
    const hitStolen = [];
    for (const btn of document.querySelectorAll("#markers button")) {
      const r = btn.getBoundingClientRect();
      const pill = btn.querySelector("b").getBoundingClientRect();
      const clipTop = Number.parseFloat(btn.style.getPropertyValue("--clip-top") || "0");
      const clipBottom = Number.parseFloat(btn.style.getPropertyValue("--clip-bottom") || "0");
      const name = btn.innerText.replace(/\s+/g, " ").trim();
      for (const fy of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        for (const fx of [0.05, 0.5, 0.95]) {
          const hit = document
            .elementFromPoint(pill.left + pill.width * fx, pill.top + pill.height * fy)
            ?.closest("button");
          if (hit !== btn) {
            pillStolen.push({ intended: name, got: hit?.innerText?.replace(/\s+/g, " ").trim() ?? null, fx, fy });
          }
        }
      }
      const hTop = Math.max(mapRect.top, r.top + clipTop) + 0.5;
      const hBot = Math.min(mapRect.bottom, r.bottom - clipBottom) - 0.5;
      if (hBot > hTop) {
        for (const fy of [0.05, 0.5, 0.95]) {
          for (const fx of [0.1, 0.5, 0.9]) {
            const hit = document.elementFromPoint(r.left + r.width * fx, hTop + (hBot - hTop) * fy)?.closest("button");
            if (hit !== btn) {
              hitStolen.push({ intended: name, got: hit?.innerText?.replace(/\s+/g, " ").trim() ?? null, fx, fy });
            }
          }
        }
      }
    }
    return {
      count: buttons.length,
      names: buttons.map((b) => b.text),
      hitOverlaps,
      pillOverlaps,
      undersized,
      clippedPills,
      pillStolen,
      hitStolen,
    };
  });
  assert.ok(audit.count > 0, `${label}: expected visible markers`);
  assert.deepEqual(audit.pillOverlaps, [], `${label}: overlapping visible marker pills`);
  assert.deepEqual(audit.hitOverlaps, [], `${label}: overlapping effective marker hit regions`);
  assert.deepEqual(audit.undersized, [], `${label}: marker buttons below 48x48`);
  assert.deepEqual(audit.clippedPills, [], `${label}: marker pills clipped by map bounds`);
  assert.deepEqual(audit.pillStolen, [], `${label}: taps inside visible marker pill stolen by another button`);
  assert.deepEqual(audit.hitStolen, [], `${label}: taps inside marker hit region stolen by another control`);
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

    // --- 1. P2 #1 ("Clearest dark spell tonight") + P2 #3 (non-green chart, top edge & honest key) + cold #air ---
    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();
    await page.evaluate(() => document.fonts.ready);

    const air = await isolatedStats(page, "air");
    assert.ok(
      air.opaque > 0 && air.fraction > 0.5 && air.distinct > 20,
      `${viewport.name} cold #air must paint: ${JSON.stringify(air)}`,
    );

    // Cairngorms stays visible on a 0% night on both desktop and 390px mobile (same as main).
    await page.getByRole("button", { name: "Cairngorms", exact: true }).waitFor();
    await auditMarkers(page, `${viewport.name} 0% night`);

    assert.equal(await page.locator("#bestTitle").innerText(), "Clearest dark spell tonight");
    assert.equal(await page.locator("#bestName").innerText(), "Belfast");
    assert.match(await page.locator("#summary").innerText(), /Clearest dark spell tonight in Belfast/);
    const bestBox = await page.locator("#best").boundingBox();
    assert.ok(
      bestBox.width >= 48 && bestBox.height >= 48,
      `${viewport.name} #best tap target: ${JSON.stringify(bestBox)}`,
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);

    // P2 #3: On a 0% aurora night, neither #chartKey nor the rendered #graph canvas may use green,
    // and the clear-and-dark band must draw its silver top edge (and not on cloudy dark hours).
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
      const scale = Math.min(devicePixelRatio, 2);
      const fontSize = Number.parseFloat(getComputedStyle(canvas).fontSize) * scale;
      const spacing = fontSize / 2;
      ctx.font = fontSize + "px Paper Mono";
      const left = ctx.measureText("100%").width + spacing;
      const right = width - scale;
      const top = spacing + 2 * scale;
      const plotW = right - left;
      const style = getComputedStyle(document.documentElement);
      const hexToRgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16));
      const [cr, cg, cb] = hexToRgb(style.getPropertyValue("--chart-clear").trim());
      const [dr, dg, db] = hexToRgb(style.getPropertyValue("--chart-dark").trim());
      const [sr, sg, sb] = hexToRgb(style.getPropertyValue("--subtle").trim());
      let greenPixels = 0;
      let clearPixels = 0;
      let darkPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (g > r + 4 && g > b + 4) greenPixels++;
        if (Math.abs(r - cr) <= 2 && Math.abs(g - cg) <= 2 && Math.abs(b - cb) <= 2) clearPixels++;
        if (Math.abs(r - dr) <= 2 && Math.abs(g - dg) <= 2 && Math.abs(b - db) <= 2) darkPixels++;
      }
      // Sample the second pixel row of the 2*scale top cap (below the 1*scale 100% gridline).
      const capY = Math.floor(top + scale);
      const countCap = (x0, x1) => {
        let hits = 0;
        for (let px = Math.ceil(x0); px < Math.floor(x1); px++) {
          const idx = (capY * width + px) * 4;
          if (Math.abs(data[idx] - sr) <= 6 && Math.abs(data[idx + 1] - sg) <= 6 && Math.abs(data[idx + 2] - sb) <= 6) {
            hits++;
          }
        }
        return hits;
      };
      // Hours 1..3 are clear and dark (skipping selected-hour hairline at hour 0); hours 25..28 are cloudy dark.
      const clearTopCapPixels = countCap(left + (plotW * 0.5) / 48, left + (plotW * 3.2) / 48);
      const cloudyTopCapPixels = countCap(left + (plotW * 25) / 48, left + (plotW * 28) / 48);
      return {
        swatches,
        greenPixels,
        clearPixels,
        darkPixels,
        clearTopCapPixels,
        cloudyTopCapPixels,
        total: width * height,
      };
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
    assert.ok(
      zeroChart.clearTopCapPixels >= 10,
      `${viewport.name}: clear-and-dark top edge cap missing from chart (${zeroChart.clearTopCapPixels} px)`,
    );
    assert.equal(
      zeroChart.cloudyTopCapPixels,
      0,
      `${viewport.name}: cloudy dark band must not draw the clear-and-dark top edge (${zeroChart.cloudyTopCapPixels} px)`,
    );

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
        if (g > r + 4 && g > b + 4) greenPixels++;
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

    // --- 5. P2 #4: Cairngorms and Northumberland stay visible at 1x on both desktop and mobile without stealing taps ---
    await page.getByRole("button", { name: "Cairngorms", exact: true }).waitFor();
    await page.getByRole("button", { name: "Northumberland", exact: true }).waitFor();
    await auditMarkers(page, `${viewport.name} active (1x zoom, Cairngorms + Northumberland)`);

    // Sweep every 2px vertically from Cairngorms's visible pill to Northumberland's visible pill at their shared x:
    // inside either 48px button box, points above the midpoint must hit Cairngorms and below must hit Northumberland.
    const pairCheck = await page.evaluate(() => {
      const c = [...document.querySelectorAll("#markers button")].find((b) => b.innerText === "Cairngorms");
      const n = [...document.querySelectorAll("#markers button")].find((b) => b.innerText === "Northumberland");
      const cr = c.getBoundingClientRect();
      const nr = n.getBoundingClientRect();
      const cp = c.querySelector("b").getBoundingClientRect();
      const np = n.querySelector("b").getBoundingClientRect();
      const sharedX = (Math.max(cp.left, np.left) + Math.min(cp.right, np.right)) / 2;
      const midY = (cp.bottom + np.top) / 2;
      const wrong = [];
      for (let y = Math.ceil(cp.top); y <= Math.floor(np.bottom); y += 2) {
        if (Math.abs(y - midY) < 1) continue;
        const inC = y >= cr.top && y <= cr.bottom;
        const inN = y >= nr.top && y <= nr.bottom;
        const expected = y < midY ? (inC ? "Cairngorms" : null) : inN ? "Northumberland" : null;
        const actual = document.elementFromPoint(sharedX, y)?.closest("button")?.innerText ?? null;
        if (actual !== expected) wrong.push({ y, expected, actual });
      }
      return {
        wrong,
        cTap: { x: sharedX, y: cp.bottom - 1 },
        nTap: { x: sharedX, y: np.top + 1 },
      };
    });
    assert.deepEqual(pairCheck.wrong, [], `${viewport.name}: Cairngorms/Northumberland midpoint hit split failed`);

    // Real pointer tap inside the lower edge of Cairngorms's visible pill must select Cairngorms, not Northumberland.
    await page.mouse.click(pairCheck.cTap.x, pairCheck.cTap.y);
    await page.getByRole("heading", { name: "Cairngorms", exact: true }).waitFor();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.locator("#overview").waitFor();

    // Real pointer tap inside the upper edge of Northumberland's visible pill must select Northumberland.
    await page.mouse.click(pairCheck.nTap.x, pairCheck.nTap.y);
    await page.getByRole("heading", { name: "Northumberland", exact: true }).waitFor();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.locator("#overview").waitFor();

    // --- 5b. Dropped pin in top strip of 1280px map keeps its marker when the visible label fits ---
    if (viewport.name === "desktop") {
      const mapBox = await page.locator("#map").boundingBox();
      let shown = 0;
      for (let i = 0; i < 12; i++) {
        const x = mapBox.x + mapBox.width * (0.42 + i * 0.04);
        const y = mapBox.y + mapBox.height * 0.03;
        await page.mouse.click(x, y);
        await page.getByRole("heading", { name: "Dropped pin", exact: true }).waitFor();
        if (await page.getByRole("button", { name: "Dropped pin", exact: true }).count()) shown++;
        await page.getByRole("button", { name: "Overview", exact: true }).click();
        await page.locator("#overview").waitFor();
      }
      assert.ok(shown >= 11, `top-strip dropped pins at 3% map height must show markers (got ${shown}/12)`);
    }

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
    const reportRow = await page
      .locator("tbody tr.clear")
      .first()
      .evaluate((tr) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--chart-clear)";
        document.body.append(probe);
        const expectedBg = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { bg: getComputedStyle(tr).backgroundColor, expectedBg };
      });
    assert.equal(isGreenDominant(parseRgb(reportRow.bg)), false, `report tr.clear must not be green (${reportRow.bg})`);
    assert.equal(reportRow.bg, reportRow.expectedBg, "report tr.clear must use --chart-clear");
    await page.close();
  }
});
