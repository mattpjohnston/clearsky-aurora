import assert from "node:assert/strict";
import { chromium } from "playwright";

async function sample(page, png, patch) {
  return page.evaluate(
    async ({ base64, patch }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(...(patch ?? [0, 0, image.width, image.height])).data;
      let painted = 0;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] && (pixels[i] || pixels[i + 1] || pixels[i + 2])) {
          painted++;
          colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
        }
      }
      return { fraction: (painted * 4) / pixels.length, distinct: colors.size };
    },
    { base64: png.toString("base64"), patch },
  );
}

export async function cold(port) {
  const browser = await chromium.launch({
    args: [
      "--enable-unsafe-webgpu",
      "--enable-features=Vulkan",
      "--use-angle=swiftshader",
      "--use-webgpu-adapter=swiftshader",
    ],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]) {
        const page = await browser.newPage({ viewport, reducedMotion });
        await page.addInitScript(() => {
          const configure = Object.getOwnPropertyDescriptor(GPUCanvasContext.prototype, "configure").value;
          GPUCanvasContext.prototype.configure = function (...args) {
            this.canvas.dataset.configuredSize = this.canvas.width + "x" + this.canvas.height;
            this.canvas.dataset.alphaMode = args[0]?.alphaMode ?? "";
            return configure.apply(this, args);
          };
        });
        const origin = "http://localhost:" + port;
        const demo = await (await page.request.get(origin + "/api/demo")).json();
        const now = Date.UTC(2026, 11, 28, 22);
        await page.clock.setFixedTime(now);
        await page.route("**/api/grid", (route) =>
          route.fulfill({
            json: {
              ...demo,
              start: now,
              mode: "live",
              field: Array(81 * 39).fill(65),
              places: demo.places.map((place) => ({ ...place, cloud: Array(49).fill(99) })),
              observed: new Date(now).toISOString(),
              kpObserved: now,
              metUpdated: now,
            },
          }),
        );
        await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
        await page.goto(origin);
        await page.locator("#markers button").first().waitFor();
        await page.waitForFunction(() => performance.now() >= 2000);
        const dimensions = await page.locator("#air").evaluate((canvas) => ({
          configured: canvas.dataset.configuredSize,
          actual: canvas.width + "x" + canvas.height,
          alphaMode: canvas.getContext("webgpu")?.getConfiguration?.()?.alphaMode ?? canvas.dataset.alphaMode,
        }));
        assert.equal(
          dimensions.configured,
          dimensions.actual,
          "WebGPU must configure the final canvas size before painting",
        );
        assert.equal(dimensions.alphaMode, "premultiplied", "The cold-load overlay must use WebGPU with alpha");
        if (viewport.width === 390) {
          // Open Atlantic west of Scotland and south of Iceland in the initial framing.
          const map = await page.locator("#map").boundingBox();
          const patch = [Math.round(map.x + map.width * 0.08), Math.round(map.y + map.height * 0.38), 30, 24];
          const composite = await sample(page, await page.screenshot({ fullPage: true }), patch);
          const terrain = await sample(
            page,
            await page.screenshot({ fullPage: true, style: "#air { visibility: hidden !important; }" }),
            patch,
          );
          assert.ok(
            composite.distinct > 20 && composite.distinct > terrain.distinct * 2,
            `390px ${reducedMotion} composited ocean colors: ${composite.distinct}, terrain alone: ${terrain.distinct}`,
          );
        }
        for (const id of ["land", "air"]) {
          // Exclude the page and other layers so a blank canvas cannot inherit opaque pixels.
          const png = await page.locator("#" + id).screenshot({
            omitBackground: true,
            style: `html, body { background: transparent !important; }
            body * { visibility: hidden !important; }
            #${id} { visibility: visible !important; }`,
          });
          const stats = await sample(page, png);
          assert.ok(
            stats.fraction > 0.5 && stats.distinct > 20,
            `${viewport.width}px ${reducedMotion} #${id} cold-load pixels: ${JSON.stringify(stats)}`,
          );
        }
        await page.close();
        console.log(viewport.width, reducedMotion, "WebGPU cold load passed");
      }
    }
  } finally {
    await browser.close();
  }
}
