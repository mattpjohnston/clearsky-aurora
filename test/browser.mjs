import { cold } from "./cold.mjs";
import { createServer } from "vite";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const port = Number(process.env.E2E_PORT ?? 5182);
const server = await createServer({ server: { port, strictPort: true } });
await server.listen();
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [390, 844],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
    await page.goto("http://localhost:" + port);
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function fits() {
      const sizes = await page.evaluate(async () => {
        await document.fonts.ready;
        return {
          clipped: Array.from(document.querySelectorAll("#panel, .metrics>div, #timeline"))
            .filter((n) => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight)
            .map((n) => [n.id, n.scrollWidth, n.clientWidth, n.scrollHeight, n.clientHeight]),
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
          fonts: Array.from(document.fonts)
            .filter((font) => font.status === "loaded")
            .map((font) => font.family.replaceAll('"', ""))
            .sort(),
        };
      });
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
    await button("Demo data").waitFor();
    await fits();
    await check();
    await button("Use my location or postcode").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await button("Use my location or postcode").evaluate((e) => e === document.activeElement));
    const map = page.locator("#map");
    const bounds = await map.boundingBox();
    await map.click({ position: { x: Math.round(bounds.width * 0.61), y: Math.round(bounds.height * 0.91) } });
    await page.getByRole("heading", { name: "Dropped pin" }).waitFor();
    await fits();
    await button("Save pin").click();
    const download = page.waitForEvent("download");
    await button("Export 4K card").click();
    const png = await readFile(await (await download).path());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [3840, 2160]);
    await button("72h replay").click();
    await page.getByRole("slider").press("End");
    assert.equal(await page.getByRole("slider").inputValue(), "72");
    await button("Play").click();
    await button("Pause").click();
    await button("Alerts. Alert me only when skies are clear").click();
    await button("Open test checkout").click();
    await page.getByText(/Test checkout is unavailable/).waitFor();
    await check();
    await page.keyboard.press("Escape");
    const now = Date.UTC(2026, 11, 28, 22);
    await page.clock.setFixedTime(now);
    const demo = await (await page.request.get("http://localhost:" + port + "/api/demo")).json();
    const data = {
      ...demo,
      start: now,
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
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#status").waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator("#kp").textContent(), "—");
    assert.equal(await page.locator("#status").textContent(), "Loading");
    const stage = await page.locator("#map").boundingBox();
    release();
    await button("Live data").waitFor();
    await page.getByText("-12.5", { exact: false }).first().waitFor();
    assert.equal(await page.locator("#bz").textContent(), "-12.5nT");
    assert.equal(await page.locator("#noaaAge").textContent(), "NOAA 4m ago");
    assert.equal(await page.locator("#metAge").textContent(), "MET Norway 12m ago");
    await fits();
    await check();
    assert.equal(demos, 0);
    assert.equal(await page.locator("#speed").textContent(), "428km/s");
    assert.equal(await page.locator("#density").textContent(), "3.5p/cm³");
    assert.equal(await page.locator("#windAge").textContent(), "ACE 1m ago");
    assert.deepEqual(await page.locator("#map").boundingBox(), stage);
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
    assert.equal(await page.locator("#kp").textContent(), "2.00");
    assert.equal(await page.locator("#cVal").textContent(), "25%");
    await button("48h forecast").click();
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
    assert.equal(await page.locator("#kp").textContent(), "5.00");
    await fits();
    await check();
    await page.locator("#markers button").first().click();
    assert.match(await page.locator("#cloudLayers").textContent(), /High 100%/);
    await fits();
    await button("48h forecast").click();
    assert.equal(await page.locator("#status").textContent(), "Live data");
    data.metUpdated = now - 180 * 60000;
    await page.reload();
    await button("Stale data").waitFor();
    assert.match(await page.locator("#metAge").textContent(), /Stale/);
    await fits();
    assert.deepEqual(errors, []);
    await context.close();
    console.log(width, "passed");
  }
  await cold(port);
} finally {
  await browser.close();
  await server.close();
}
