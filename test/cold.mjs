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
        opaque = 0,
        light = 0;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3]) {
          opaque++;
          if (pixels[i] || pixels[i + 1] || pixels[i + 2]) {
            painted++;
            light += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
            colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
          }
        }
      }
      return {
        opaque,
        fraction: (painted * 4) / pixels.length,
        distinct: colors.size,
        brightness: light / (pixels.length / 4),
      };
    },
    { base64: png.toString("base64"), patch },
  );
}

export async function isolatedStats(page, id) {
  // Exclude the page and other layers so a blank canvas cannot inherit opaque pixels.
  const png = await page.locator("#" + id).screenshot({
    omitBackground: true,
    style: `html, body { background: transparent !important; }
      body * { visibility: hidden !important; }
      #${id} { visibility: visible !important; }`,
  });
  return sample(page, png);
}

async function canvas2dStats(page, id) {
  return page.evaluate((canvasId) => {
    const canvas = document.getElementById(canvasId);
    let ctx = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return { has2d: false };
    const lost = Boolean(ctx.isContextLost?.());
    const willReadFrequently = Boolean(ctx.getContextAttributes?.()?.willReadFrequently);
    if (lost) return { has2d: true, willReadFrequently, lost: true, opaque: 0, fraction: 0, distinct: 0 };
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let painted = 0;
    const colors = new Set();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) {
        opaque++;
        if (data[i] || data[i + 1] || data[i + 2]) {
          painted++;
          colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        }
      }
    }
    return {
      has2d: true,
      willReadFrequently,
      lost: false,
      opaque,
      fraction: (painted * 4) / data.length,
      distinct: colors.size,
    };
  }, id);
}

async function routeLiveGrid(page, origin, fieldValue, getCover) {
  const demo = await (await page.request.get(origin + "/api/demo")).json();
  const now = Date.UTC(2026, 11, 28, 22);
  await page.clock.setFixedTime(now);
  await page.route("**/api/grid", (route) =>
    route.fulfill({
      json: {
        ...demo,
        start: now,
        mode: "live",
        field: Array(81 * 39).fill(fieldValue),
        places: demo.places.map((place) => ({ ...place, cloud: Array(49).fill(getCover()) })),
        observed: new Date(now).toISOString(),
        kpObserved: now,
        metUpdated: now,
      },
    }),
  );
  await page.route("**/api/bz", (route) => route.fulfill({ json: {} }));
}

async function waitFrames(page, count = 3) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const step = (left) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    count,
  );
}

async function outOfOrderContextRecovery(browser, port) {
  const origin = "http://localhost:" + port;
  for (const scenario of [
    {
      name: "replacement #air after WebGPU loss",
      viewport: { width: 1280, height: 800 },
      reducedMotion: "no-preference",
      disableWebGPU: false,
    },
    {
      name: "direct Canvas2D #air",
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
      disableWebGPU: true,
    },
  ]) {
    const page = await browser.newPage({ viewport: scenario.viewport, reducedMotion: scenario.reducedMotion });
    if (scenario.disableWebGPU) {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "gpu", { value: undefined, configurable: true });
      });
    }
    await routeLiveGrid(page, origin, 65, () => 40);
    await page.goto(origin);
    await page.locator("#markers button").first().waitFor();
    if (!scenario.disableWebGPU) {
      // Trigger genuine WebGPU device loss so #air swaps to its replacement 2D canvas.
      await page.evaluate(async () => {
        const device = document.getElementById("air").getContext("webgpu")?.getConfiguration()?.device;
        if (!device) return;
        await device.queue.onSubmittedWorkDone();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        device.destroy();
        await device.lost;
      });
      await page.waitForFunction(() => Boolean(document.getElementById("air").getContext("2d")));
    }
    await waitFrames(page);
    for (const id of ["land", "graph", "air"]) {
      const stats = await canvas2dStats(page, id);
      assert.equal(stats.has2d, true, `${scenario.name}: #${id} must use 2D context`);
      assert.equal(stats.willReadFrequently, true, `${scenario.name}: #${id} must use willReadFrequently`);
      assert.ok(stats.opaque > 0, `${scenario.name}: #${id} blank before context loss`);
    }

    // Deterministically simulate contextlost on all three canvases, then restore #land BEFORE #air.
    const lossState = await page.evaluate(() => {
      const ids = ["land", "graph", "air"];
      const lost = { land: false, graph: false, air: false };
      window.__contextLoss = lost;
      const prevented = {};
      for (const id of ids) {
        const canvas = document.getElementById(id);
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        Object.defineProperty(ctx, "isContextLost", {
          configurable: true,
          value: () => lost[id],
        });
        lost[id] = true;
      }
      for (const id of ids) {
        const event = new Event("contextlost", { cancelable: true });
        document.getElementById(id).dispatchEvent(event);
        prevented[id] = event.defaultPrevented;
      }
      return prevented;
    });
    assert.deepEqual(
      lossState,
      { land: false, graph: false, air: false },
      `${scenario.name}: Canvas 2D contextlost must not be canceled or browsers suppress contextrestored`,
    );

    // Restore #land first while #air and #graph are still lost.
    await page.evaluate(() => {
      window.__contextLoss.land = false;
      document.getElementById("land").dispatchEvent(new Event("contextrestored"));
    });
    await waitFrames(page, 4);
    assert.ok((await canvas2dStats(page, "land")).opaque > 0, `${scenario.name}: #land failed to repaint on restore`);
    assert.equal(
      (await canvas2dStats(page, "air")).opaque,
      0,
      `${scenario.name}: #air must remain lost until its own contextrestored fires`,
    );

    // Restore #graph second while #air is still lost.
    await page.evaluate(() => {
      window.__contextLoss.graph = false;
      document.getElementById("graph").dispatchEvent(new Event("contextrestored"));
    });
    await waitFrames(page, 4);
    assert.ok((await canvas2dStats(page, "graph")).opaque > 0, `${scenario.name}: #graph failed to repaint on restore`);
    assert.equal((await canvas2dStats(page, "air")).opaque, 0);

    // Restore #air last with zero user interaction.
    await page.evaluate(() => {
      window.__contextLoss.air = false;
      document.getElementById("air").dispatchEvent(new Event("contextrestored"));
    });
    await waitFrames(page, 4);
    const air2d = await canvas2dStats(page, "air");
    assert.ok(
      air2d.opaque > 0 && air2d.fraction > 0.5 && air2d.distinct > 20,
      `${scenario.name}: #air stayed blank after out-of-order contextrestored: ${JSON.stringify(air2d)}`,
    );
    const airShot = await isolatedStats(page, "air");
    assert.ok(
      airShot.opaque > 0 && airShot.fraction > 0.5 && airShot.distinct > 20,
      `${scenario.name}: #air screenshot blank after out-of-order contextrestored: ${JSON.stringify(airShot)}`,
    );

    // Verify the reverse restore order (#air before #land) is also independent of event order.
    await page.evaluate(() => {
      for (const id of ["land", "graph", "air"]) {
        const canvas = document.getElementById(id);
        canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
        window.__contextLoss[id] = true;
      }
      for (const id of ["land", "graph", "air"]) {
        document.getElementById(id).dispatchEvent(new Event("contextlost", { cancelable: true }));
      }
      window.__contextLoss.air = false;
      document.getElementById("air").dispatchEvent(new Event("contextrestored"));
    });
    await waitFrames(page, 4);
    assert.ok((await canvas2dStats(page, "air")).opaque > 0, `${scenario.name}: #air failed when restored first`);
    assert.equal((await canvas2dStats(page, "land")).opaque, 0);
    await page.evaluate(() => {
      window.__contextLoss.land = false;
      window.__contextLoss.graph = false;
      document.getElementById("land").dispatchEvent(new Event("contextrestored"));
      document.getElementById("graph").dispatchEvent(new Event("contextrestored"));
    });
    await waitFrames(page, 4);
    for (const id of ["land", "graph", "air"]) {
      assert.ok((await canvas2dStats(page, id)).opaque > 0, `${scenario.name}: #${id} blank after reverse restore`);
    }
    await page.close();
    console.log(scenario.name, "out-of-order contextlost/contextrestored passed");
  }
}

async function genuineSwiftShaderColdLoad(port) {
  // Genuine SwiftShader WebGPU cold load with NO simulated device.lost and zero user interaction.
  const browser = await chromium.launch({
    args: ["--enable-unsafe-webgpu"],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    const origin = "http://localhost:" + port;
    for (const reducedMotion of ["no-preference", "reduce"]) {
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]) {
        const page = await browser.newPage({ viewport, reducedMotion });
        await routeLiveGrid(page, origin, 65, () => 40);
        await page.goto(origin);
        await page.locator("#markers button").first().waitFor();
        const loadedAt = await page.evaluate(() => performance.now());
        const firstCheckAt = Math.max(3000, loadedAt + 2000);
        for (const [label, targetMs] of [
          ["3s", firstCheckAt],
          ["15s", Math.max(15000, firstCheckAt + 1000)],
        ]) {
          await page.waitForFunction((ms) => performance.now() >= ms, targetMs, { timeout: 30000 });
          const airShot = await isolatedStats(page, "air");
          assert.ok(
            airShot.opaque > 0 && airShot.fraction > 0.5 && airShot.distinct > 20,
            `Genuine SwiftShader ${viewport.width}px ${reducedMotion} #air blank at ${label}: ${JSON.stringify(airShot)}`,
          );
          const air2d = await canvas2dStats(page, "air");
          if (air2d.has2d) {
            assert.equal(
              air2d.willReadFrequently,
              true,
              `Genuine SwiftShader ${viewport.width}px #air missing willReadFrequently`,
            );
            assert.equal(air2d.lost, false, `Genuine SwiftShader ${viewport.width}px #air still lost at ${label}`);
            assert.ok(
              air2d.opaque > 0 && air2d.fraction > 0.5 && air2d.distinct > 20,
              `Genuine SwiftShader ${viewport.width}px ${reducedMotion} #air 2D blank at ${label}: ${JSON.stringify(air2d)}`,
            );
          }
          for (const id of ["land", "graph"]) {
            const layer = await canvas2dStats(page, id);
            assert.ok(
              layer.has2d && !layer.lost && layer.opaque > 0,
              `Genuine SwiftShader ${viewport.width}px ${reducedMotion} #${id} blank at ${label}: ${JSON.stringify(layer)}`,
            );
          }
        }
        await page.close();
        console.log(viewport.width, reducedMotion, "genuine SwiftShader cold load (3s + 15s) passed");
      }
    }
  } finally {
    await browser.close();
  }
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
          const stats = await isolatedStats(page, id);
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
                  willReadFrequently: Boolean(context.getContextAttributes?.()?.willReadFrequently),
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
          assert.ok(
            swap.sameSize && swap.willReadFrequently && swap.fraction > 0.5 && swap.distinct > 20,
            "blank or GPU-backed first Canvas2D frame",
          );
          assert.ok(swap.elapsed < 2000, "Canvas2D recovery exceeded two seconds");
          const air = page.locator("#air");
          assert.deepEqual(await air.boundingBox(), await page.locator("#land").boundingBox());
          const stats = await isolatedStats(page, "air");
          assert.ok(stats.fraction > 0.5 && stats.distinct > 20, "recovered Canvas2D frame is blank");
          console.log(viewport.width, reducedMotion, "repainted after WebGPU device loss");
        }
        await page.close();
        console.log(viewport.width, reducedMotion, "WebGPU cold load passed");
      }
    }
    await outOfOrderContextRecovery(browser, port);
  } finally {
    await browser.close();
  }
  await genuineSwiftShaderColdLoad(port);
}
