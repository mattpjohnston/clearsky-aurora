import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { hub, report, withoutSnapshot } from "./reports.mjs";

const port = Number(process.env.TAP_TARGETS_PORT ?? 5186);
const origin = "http://localhost:" + port;
const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const now = Date.UTC(2026, 11, 28, 22);

async function auditTapTargets(page, label, maxWidth) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const selector = 'a, button, input, select, summary, [role="button"]';
    const failures = [];
    let checked = 0;
    for (const el of document.querySelectorAll(selector)) {
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails && !el.matches("summary") && !el.closest("summary")) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const target = el.matches('input[type="checkbox"]') ? (el.closest("label") ?? el) : el;
      const rect = target.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      checked++;
      if (rect.width < 48 || rect.height < 48) {
        failures.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          text: (el.innerText || el.getAttribute("aria-label") || el.value || "").replace(/\s+/g, " ").trim(),
          width: Number(rect.width.toFixed(2)),
          height: Number(rect.height.toFixed(2)),
        });
      }
    }
    return {
      checked,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      failures,
    };
  });
  assert.ok(result.checked > 0, `${label}: expected visible interactive elements`);
  assert.ok(result.scrollWidth <= maxWidth, `${label}: horizontal overflow (${result.scrollWidth}px > ${maxWidth}px)`);
  assert.deepEqual(result.failures, [], `${label}: tap targets below 48x48`);
}

await test("mobile interactive elements meet 48x48 tap targets across /, /aurora-tonight-uk and local reports", async () => {
  const server = await createServer({ server: { port, strictPort: true } });
  await server.listen();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    const richReadings = {
      forecast: new Date(now + 46 * 60000).toISOString(),
      metUpdated: now - 3 * 3600000,
      places: [
        { name: "London", lat: 51.51, lon: -0.13, cloud: Array(49).fill(15), updated: now - 3 * 3600000 },
        { name: "Shetland", lat: 60.32, lon: -1.25, cloud: Array(49).fill(20), updated: now - 30 * 60000 },
      ],
    };
    const reportHtml = new Map();
    mock.timers.enable({ apis: ["Date"], now });
    try {
      for (const path of [hub, "/tonight/edinburgh", "/tonight/cairngorms"]) {
        reportHtml.set(path, await (await report(path, "GET", "live", richReadings)).text());
      }
    } finally {
      mock.timers.reset();
    }

    const page = await browser.newPage({ viewport: mobile });
    await withoutSnapshot(page, origin);
    await page.clock.setFixedTime(now);
    const demo = await (await page.request.get(origin + "/api/demo")).json();
    const liveData = {
      ...demo,
      start: now,
      kp: 2.67,
      mode: "live",
      field: Array(81 * 39).fill(0),
      places: demo.places.map((p) => ({ ...p, cloud: Array(49).fill(p.name === "London" ? 15 : 100) })),
      observed: new Date(now - 4 * 60000).toISOString(),
      forecast: new Date(now + 46 * 60000).toISOString(),
      kpObserved: now - 2 * 60000,
      metUpdated: now - 12 * 60000,
    };
    await page.route("**/api/grid", (route) => route.fulfill({ json: liveData }));
    await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await page.route("https://api.postcodes.io/**", (route) =>
      route.fulfill({ json: { result: { latitude: 55.95, longitude: -3.19 } } }),
    );

    // 1. Home (/): London selected in #target + cold load audit
    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();
    assert.equal(await page.locator("#target").textContent(), "London");
    await auditTapTargets(page, "Home / (cold load, London)", mobile.width);

    const homeMetrics = await page.evaluate(() => {
      const target = document.getElementById("target");
      const targetRect = target.getBoundingClientRect();
      const stampRect = document.getElementById("stamp").getBoundingClientRect();
      const range = document.createRange();
      const textNode = [...target.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      range.selectNodeContents(textNode);
      const textRect = range.getBoundingClientRect();
      return {
        targetWidth: targetRect.width,
        targetHeight: targetRect.height,
        textRightDelta: Math.abs(textRect.right - stampRect.right),
        scrollHeight: document.documentElement.scrollHeight,
      };
    });
    assert.ok(homeMetrics.targetWidth >= 48 && homeMetrics.targetHeight >= 48, JSON.stringify(homeMetrics));
    assert.ok(
      homeMetrics.textRightDelta <= 2,
      `compact #target text aligns flush right: ${JSON.stringify(homeMetrics)}`,
    );
    assert.equal(homeMetrics.scrollHeight, mobile.height);

    // Open Places directory and audit all 25 revealed links
    await page.locator("#directory summary").click();
    await auditTapTargets(page, "Home / (Places directory open)", mobile.width);
    await page.locator("#directory summary").click();

    // Search a short outward code ("EH1") to verify short map marker buttons and #target stay >= 48px wide
    await page.getByRole("button", { name: "Find a place", exact: true }).click();
    await page.locator("#code").fill("EH1");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "EH1", exact: true }).waitFor();
    await auditTapTargets(page, "Home / (EH1 selected)", mobile.width);

    const eh1Geometry = await page.evaluate(() => {
      const marker = [...document.querySelectorAll("#markers button")].find((b) => b.innerText.includes("EH1"));
      const markerRect = marker.getBoundingClientRect();
      const labelRect = marker.querySelector("b").getBoundingClientRect();
      const target = document.getElementById("target");
      const targetRect = target.getBoundingClientRect();
      const stampRect = document.getElementById("stamp").getBoundingClientRect();
      const range = document.createRange();
      const textNode = [...target.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      range.selectNodeContents(textNode);
      const textRect = range.getBoundingClientRect();
      return {
        markerWidth: markerRect.width,
        markerHeight: markerRect.height,
        labelOffsetFromAnchor: marker.classList.contains("west")
          ? markerRect.right - labelRect.right
          : labelRect.left - markerRect.left,
        targetWidth: targetRect.width,
        targetHeight: targetRect.height,
        targetTextRightDelta: Math.abs(textRect.right - stampRect.right),
      };
    });
    assert.ok(eh1Geometry.markerWidth >= 48 && eh1Geometry.markerHeight >= 48, JSON.stringify(eh1Geometry));
    assert.ok(eh1Geometry.labelOffsetFromAnchor <= 18, `EH1 marker dot stays anchored: ${JSON.stringify(eh1Geometry)}`);
    assert.ok(eh1Geometry.targetWidth >= 48 && eh1Geometry.targetHeight >= 48, JSON.stringify(eh1Geometry));
    assert.ok(
      eh1Geometry.targetTextRightDelta <= 2,
      `short #target aligns flush right: ${JSON.stringify(eh1Geometry)}`,
    );

    // 2. Report pages: /aurora-tonight-uk, /tonight/edinburgh, /tonight/cairngorms
    const expectedSources = [
      "NOAA SWPC OVATION",
      "NOAA Kp index",
      "NOAA solar wind SOLAR1",
      "MET Norway Locationforecast 2.0",
    ];
    for (const path of [hub, "/tonight/edinburgh", "/tonight/cairngorms"]) {
      await page.route(origin + path, (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body: reportHtml.get(path) }),
      );
      await page.goto(origin + path);
      await auditTapTargets(page, `Report ${path}`, mobile.width);

      const reportCheck = await page.evaluate((sourceNames) => {
        const headerLinks = [...document.querySelectorAll("header a")];
        const alerts = headerLinks.find((a) => a.textContent.trim() === "Alerts");
        const alertsRect = alerts.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(alerts);
        const alertsTextRect = range.getBoundingClientRect();

        const sourceRows = [...document.querySelectorAll("main > section p")].filter((p) =>
          p.querySelector(":scope > a"),
        );
        const sources = sourceRows.map((p) => {
          const pRect = p.getBoundingClientRect();
          const link = p.querySelector(":scope > a");
          const linkRect = link.getBoundingClientRect();
          const times = [...p.querySelectorAll("time")].map((t) => t.getBoundingClientRect());
          return {
            name: link.textContent.trim(),
            width: linkRect.width,
            height: linkRect.height,
            fullRowWidth: linkRect.width >= pRect.width - 1,
            stackedAboveTimes: times.length > 0 && times.every((t) => t.top >= linkRect.bottom - 1),
          };
        });
        return {
          alerts: {
            width: alertsRect.width,
            height: alertsRect.height,
            textRightDelta: Math.abs(alertsRect.right - alertsTextRect.right),
          },
          sources,
          missing: sourceNames.filter((name) => !sources.some((s) => s.name === name)),
        };
      }, expectedSources);

      assert.ok(
        reportCheck.alerts.width >= 48 && reportCheck.alerts.height >= 48,
        `${path} Alerts link: ${JSON.stringify(reportCheck.alerts)}`,
      );
      assert.ok(
        reportCheck.alerts.textRightDelta <= 2,
        `${path} Alerts text aligns flush right: ${JSON.stringify(reportCheck.alerts)}`,
      );
      assert.deepEqual(reportCheck.missing, [], `${path}: missing source links`);
      for (const source of reportCheck.sources) {
        assert.ok(
          source.width >= 48 && source.height >= 48,
          `${path} source ${source.name}: ${JSON.stringify(source)}`,
        );
        assert.ok(source.fullRowWidth, `${path} source ${source.name} should span a full stacked row`);
        assert.ok(
          source.stackedAboveTimes,
          `${path} source ${source.name} should stack above its timestamp without inline collision`,
        );
      }
    }

    // 3. Preserve desktop 1280x800 layout and clarity
    const desktopPage = await browser.newPage({ viewport: desktop });
    await desktopPage.clock.setFixedTime(now);
    await desktopPage.route("**/api/grid", (route) => route.fulfill({ json: liveData }));
    await desktopPage.route("**/api/bz", (route) => route.fulfill({ json: {} }));
    await desktopPage.goto(origin);
    await desktopPage.locator("#markers button").first().waitFor();
    const homeDesktop = await desktopPage.evaluate(async () => {
      await document.fonts.ready;
      return {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        mapHeight: document.getElementById("map").getBoundingClientRect().height,
      };
    });
    assert.equal(homeDesktop.scrollWidth, desktop.width);
    assert.equal(homeDesktop.scrollHeight, desktop.height);
    assert.ok(homeDesktop.mapHeight >= 400);

    for (const path of [hub, "/tonight/edinburgh"]) {
      await desktopPage.route(origin + path, (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body: reportHtml.get(path) }),
      );
      await desktopPage.goto(origin + path);
      const desktopReport = await desktopPage.evaluate(async () => {
        await document.fonts.ready;
        const article = document.querySelector("main > article").getBoundingClientRect();
        const nav = document.querySelector("main > nav").getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          sidebarToRight: nav.left >= article.right,
        };
      });
      assert.equal(desktopReport.scrollWidth, desktop.width);
      assert.ok(desktopReport.sidebarToRight, `${path}: desktop 2-column report layout preserved`);
    }
    await desktopPage.close();
    await page.close();
  } finally {
    await browser.close();
    await server.close();
  }
});
