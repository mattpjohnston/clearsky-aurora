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
    [390, 844],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/grid", (route) => route.fulfill({ status: 503, body: "" }));
    await page.goto("http://localhost:" + port);
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function check() {
      const { violations } = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(
        violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
        [],
      );
    }
    await page.locator("#markers button").first().waitFor();
    await button("Demo data").waitFor();
    await check();
    await button("Use my location or postcode").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await button("Use my location or postcode").evaluate((e) => e === document.activeElement));
    const map = page.locator("#map");
    await map.click({ position: { x: Math.round(width * 0.61), y: Math.round(height * 0.46) } });
    await page.getByRole("heading", { name: "Dropped pin" }).waitFor();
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
    assert.deepEqual(errors, []);
    await context.close();
    console.log(width, "passed");
  }
} finally {
  await browser.close();
  await server.close();
}
