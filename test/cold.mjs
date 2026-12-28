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
      let painted = 0,
        light = 0;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] && (pixels[i] || pixels[i + 1] || pixels[i + 2])) {
          painted++;
          light += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
          colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
        }
      }
      return {
        fraction: (painted * 4) / pixels.length,
        distinct: colors.size,
        brightness: light / (pixels.length / 4),
      };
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
        const checkContrast = viewport.width === 1280 && reducedMotion === "reduce";
        let cover = 99;
        await page.route("**/api/grid", (route) =>
          route.fulfill({
            json: {
              ...demo,
              start: now,
              mode: "live",
              field: Array(81 * 39).fill(checkContrast ? 0 : 65),
              places: demo.places.map((place) => ({ ...place, cloud: Array(49).fill(cover) })),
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
        if (checkContrast) {
          const map = page.locator("#map");
          const { width, height } = await map.boundingBox();
          const ground = [
            ["Atlantic west of Scotland", Math.round(width * 0.43), Math.round(height * 0.52)],
            ["Scottish Highlands", Math.round(width * 0.58), Math.round(height * 0.55)],
          ];
          const capture = (style = "") => map.screenshot({ style: "#markers { visibility: hidden; } " + style });
          const dense = await capture();
          const terrain = await capture("#air { visibility: hidden; }");
          cover = 25;
          await page.reload();
          await page.locator("#markers button").first().waitFor();
          await page.waitForFunction(() => performance.now() >= 2000);
          const thin = await capture();
          const baseLight = [];
          for (const [name, x, y] of ground) {
            const patch = [x, y, 12, 12];
            const base = await sample(page, terrain, patch);
            const high = await sample(page, dense, patch);
            const low = await sample(page, thin, patch);
            baseLight.push(base.brightness);
            assert.ok(
              high.brightness - low.brightness > 45,
              `${name} cloud contrast: 25% ${low.brightness.toFixed(1)}, 99% ${high.brightness.toFixed(1)}`,
            );
            console.log(name, "cloud brightness", low.brightness.toFixed(1), "to", high.brightness.toFixed(1));
          }
          assert.ok(
            baseLight[1] - baseLight[0] > 12,
            "The land patch must be brighter than the sea patch in terrain alone",
          );
        }
        if (viewport.width === 1280) {
          await page.addInitScript(() => {
            let configuredAt;
            const replace = Object.getOwnPropertyDescriptor(Element.prototype, "replaceWith").value;
            HTMLCanvasElement.prototype.replaceWith = function (replacement) {
              if (this.id === "air") {
                const context = replacement.getContext("2d");
                const pixels = context.getImageData(0, 0, replacement.width, replacement.height).data;
                const colors = new Set();
                let painted = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                  if (!pixels[i + 3]) continue;
                  painted++;
                  colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
                }
                document.documentElement.dataset.airSwap = JSON.stringify({
                  fraction: (painted * 4) / pixels.length,
                  distinct: colors.size,
                  sameSize: replacement.width === this.width && replacement.height === this.height,
                  elapsed: performance.now() - configuredAt,
                });
              }
              return replace.call(this, replacement);
            };
            const configure = Object.getOwnPropertyDescriptor(GPUCanvasContext.prototype, "configure").value;
            GPUCanvasContext.prototype.configure = function (options) {
              configure.call(this, options);
              configuredAt ??= performance.now();
              setTimeout(() => options.device.destroy(), 300);
            };
          });
          await page.reload();
          await page.waitForFunction(() => document.documentElement.dataset.airSwap, null, { timeout: 2000 });
          const swap = await page.evaluate(() => JSON.parse(document.documentElement.dataset.airSwap));
          assert.ok(swap.sameSize && swap.fraction > 0.5 && swap.distinct > 20, "blank first Canvas2D frame");
          assert.ok(swap.elapsed < 2000, "Canvas2D recovery exceeded two seconds");
          const air = page.locator("#air");
          assert.deepEqual(await air.boundingBox(), await page.locator("#land").boundingBox());
          const png = await air.screenshot({
            omitBackground: true,
            style: `html, body { background: transparent !important; }
              body * { visibility: hidden !important; }
              #air { visibility: visible !important; }`,
          });
          const stats = await sample(page, png);
          assert.ok(stats.fraction > 0.5 && stats.distinct > 20, "recovered Canvas2D frame is blank");
          console.log(viewport.width, reducedMotion, "repainted after WebGPU device loss");
        }
        await page.close();
        console.log(viewport.width, reducedMotion, "WebGPU cold load passed");
      }
    }
  } finally {
    await browser.close();
  }
}
