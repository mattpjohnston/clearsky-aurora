import { read } from "./sky.js";
const el = (id) => document.getElementById(id);
const map = el("map"),
  land = el("land"),
  markers = el("markers");
let air = el("air");
const merc = (lat) => (Math.asinh(Math.tan((lat * Math.PI) / 180)) * 180) / Math.PI;
const inverse = (y) => (Math.atan(Math.sinh((y * Math.PI) / 180)) * 180) / Math.PI;
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const style = getComputedStyle(document.documentElement);
function channels(name) {
  const hex = style.getPropertyValue(name).trim().slice(1);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
const cloudRGB = channels("--cloud"),
  auroraRGB = channels("--aurora");
const rings = fetch("/coast.json").then((r) => r.json());
// Decode once before drawing the terrain in strips. Coastlines and sky work without it.
const relief = fetch("/relief.jpg", { priority: "low" })
  .then((response) => response.blob())
  .then((blob) => createImageBitmap(blob))
  .catch(() => null);
const noise = new Float32Array(256 * 256);
let seed = 7832;
for (let i = 0; i < noise.length; i++) {
  seed = (seed * 16807) % 2147483647;
  noise[i] = seed / 2147483647;
}
function value(x, y) {
  return noise[(x & 255) + ((y & 255) << 8)];
}
function n(x, y) {
  const i = Math.floor(x),
    j = Math.floor(y);
  const a = x - i,
    b = y - j;
  return (
    (value(i, j) * (1 - a) + value(i + 1, j) * a) * (1 - b) + (value(i, j + 1) * (1 - a) + value(i + 1, j + 1) * a) * b
  );
}
function fog(x, y) {
  return (
    0.48 * n(x, y) + 0.26 * n(x * 2, y * 2) + 0.15 * n(x * 4, y * 4) + 0.08 * n(x * 8, y * 8) + 0.03 * n(x * 16, y * 16)
  );
}
// Sample the forecast at geographic nodes. Interpolate between them at display resolution.
let texture;
function atmosphere(data, h, replay, w, height, at) {
  const W = Math.min(w, 960),
    Y = Math.max(1, Math.round((height * W) / w));
  const origin = at(0, 0);
  const key = [W, Y, ...origin, ...at(w, height)].join();
  const changed = texture?.key !== key;
  if (changed) texture = { key, shape: new Float32Array(W * Y * 2), pixels: new ImageData(W, Y) };
  const { shape, pixels } = texture,
    buf = pixels.data;
  const step = 16,
    rows = [];
  for (let j = 0; j < Y + step; j += step) {
    const row = [];
    for (let i = 0; i < W + step; i += step) {
      const [lat, lon] = at((i * w) / W, (j * w) / W);
      row.push(read(data, lat, lon, h, replay));
    }
    rows.push(row);
  }
  const longitudes = Array.from({ length: W }, (_, i) => at((i * w) / W, 0)[1]);
  const show = el("aurora").checked,
    clouds = el("clouds").checked;
  for (let j = 0, k = 0; j < Y; j++) {
    const [lat] = at(0, (j * w) / W),
      y = lat * 0.42;
    const b = (j % step) / step,
      r = rows[j >> 4],
      s = rows[(j >> 4) + 1];
    for (let i = 0; i < W; i++, k += 4) {
      const f = i >> 4,
        a = (i % step) / step;
      const l = r[f],
        m = r[f + 1],
        o = s[f],
        p = s[f + 1];
      const v = ((l.visible * (1 - a) + m.visible * a) * (1 - b) + (o.visible * (1 - a) + p.visible * a) * b) / 100;
      const c = ((l.cloud * (1 - a) + m.cloud * a) * (1 - b) + (o.cloud * (1 - a) + p.cloud * a) * b) / 100;
      const offset = (j * W + i) * 2;
      if (changed) {
        const x = longitudes[i] * 0.2;
        const bend = fog(x * 0.63, y * 0.6);
        const grain = fog(x * 2 + bend * 3, y * 2);
        const z =
          lat -
          65 -
          1.4 * Math.sin(x * 0.95) -
          2.1 * Math.sin(x * 0.49 + 1.4) +
          4 * (bend - 0.5) -
          0.45 * Math.sin(x * 3 + bend * 6);
        const ribbon =
          Math.exp(-Math.abs(z) * 1.1) +
          0.65 * Math.exp(-Math.abs(z - 1.65) * 1.8) +
          0.42 * Math.exp(-Math.abs(z + 2) * 2.2);
        const rays = 0.46 + 0.4 * n(x * 13 + z * 0.5, y * 0.7) + 0.28 * n(x * 48 + z * 2, y);
        shape[offset] = grain;
        shape[offset + 1] = clamp(rays * (ribbon + grain * 0.4));
      }
      // Cover sets opacity against either land or sea. Noise changes the opacity by at most 8% of cover.
      const deck = clouds ? c * (0.72 + 0.16 * (shape[offset] - 0.5)) : 0;
      const aurora = show ? v * shape[offset + 1] : 0;
      const grain = 0.015 + noise[(i & 255) + ((j & 255) << 8)] * 0.035;
      const haze = deck + grain * (1 - deck);
      const alpha = aurora + haze * (1 - aurora);
      // Store straight alpha for ImageData. WebGPU premultiplies in the shader.
      for (let ch = 0; ch < 3; ch++) {
        const cloudLight = cloudRGB[ch] * deck + 96 * grain * (1 - deck);
        buf[k + ch] = (auroraRGB[ch] * aurora + cloudLight * (1 - aurora)) / alpha;
      }
      buf[k + 3] = 255 * alpha;
    }
  }
  return pixels;
}
function canvas2d(pixels, watch) {
  let context;
  try {
    context = air.getContext("2d", { willReadFrequently: true });
  } catch {
    context = null;
  }
  const target = context ? air : air.cloneNode(false);
  const ctx = context ?? target.getContext("2d", { willReadFrequently: true });
  function ready() {
    return Boolean(ctx && !ctx.isContextLost?.());
  }
  function paint(image) {
    if (!ready()) return false;
    if (target.width !== image.width || target.height !== image.height) {
      target.width = image.width;
      target.height = image.height;
    }
    ctx.putImageData(image, 0, 0);
    return ready();
  }
  paint.ready = ready;
  if (target !== air) {
    const previous = air;
    air = target;
    watch(target);
    // Publish a painted replacement in the same turn as device loss.
    paint.painted = pixels ? paint(pixels) : false;
    previous.replaceWith(target);
  } else {
    paint.painted = pixels ? paint(pixels) : false;
  }
  return paint;
}
async function renderer(watch, onStale) {
  let device;
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return canvas2d(undefined, watch);
    device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule({
      code: `
 @group(0) @binding(0) var field:texture_2d<f32>;
 @group(0) @binding(1) var<uniform> time:f32;
 @vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 let xy=array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
 return vec4f(xy[i],0,1);}
 @fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f{
 let c=textureLoad(field,vec2i(pos.xy),0);
 let light=sin(pos.x*.046+sin(pos.y*.034+time)+time*1.6);
  let shimmer=light*.08*max(0.,c.g-c.b);
 return vec4f(clamp(c.rgb*(1.+shimmer),vec3f(0.),vec3f(1.))*c.a,c.a);
 }`,
    });
    const pipeline = await Promise.race([
      device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "vertex" },
        fragment: { module, entryPoint: "fragment", targets: [{ format }] },
      }),
      device.lost.then(() => null),
    ]);
    if (!pipeline) {
      device.destroy();
      return canvas2d(undefined, watch);
    }
    const clock = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const gpu = air.getContext("webgpu");
    if (!gpu) throw Error();
    let texture, group, frame, latest, fallback;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const time = new Float32Array(1);
    function recover() {
      if (fallback) return;
      cancelAnimationFrame(frame);
      fallback = canvas2d(latest, watch);
      if (!fallback.painted) onStale();
      device.destroy();
    }
    void device.lost.then(recover);
    device.addEventListener("uncapturederror", recover);
    function draw(t) {
      if (fallback) return;
      try {
        time[0] = t / 1000;
        device.queue.writeBuffer(clock, 0, time);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: gpu.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
        if (!motion.matches) frame = requestAnimationFrame(draw);
      } catch {
        recover();
      }
    }
    function paint(pixels) {
      latest = pixels;
      if (fallback) return fallback(pixels);
      cancelAnimationFrame(frame);
      try {
        device.pushErrorScope("validation");
      } catch {
        recover();
        return fallback ? fallback.painted : false;
      }
      try {
        const { width, height } = pixels;
        const resized = texture?.width !== width || texture.height !== height;
        if (resized) {
          texture?.destroy();
          air.width = width;
          air.height = height;
          gpu.configure({ device, format, alphaMode: "premultiplied" });
          texture = device.createTexture({
            size: [width, height],
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: texture.createView() },
              { binding: 1, resource: { buffer: clock } },
            ],
          });
        }
        device.queue.writeTexture({ texture }, pixels.data, { bytesPerRow: width * 4 }, [width, height]);
        // The first presentation must use the configured dimensions in a browser frame.
        frame = requestAnimationFrame(draw);
        return true;
      } catch {
        recover();
        return fallback ? fallback.painted : false;
      } finally {
        void device.popErrorScope().then((error) => {
          if (error) recover();
        }, recover);
      }
    }
    paint.ready = () => (fallback ? fallback.ready() : true);
    return paint;
  } catch {
    device?.destroy();
    return canvas2d(undefined, watch);
  }
}
export async function setup(select) {
  let w = 0,
    height = 0,
    scale = 1,
    cx = 0,
    cy = 0,
    zoom = 1,
    dx = 0,
    dy = 0,
    data,
    h,
    replay,
    pin,
    bestPin,
    bestLabel,
    frame = 0,
    coast,
    paint;
  let landVersion = 1,
    landPainted = 0,
    markersVersion = 0,
    markersPainted = 0,
    airVersion = 0,
    airPainted = 0;
  function watchCanvas(canvas, onLost, onRestored) {
    // Do not preventDefault on Canvas 2D contextlost; canceling blocks browser restoration.
    canvas.addEventListener("contextlost", () => {
      onLost(canvas);
    });
    canvas.addEventListener("contextrestored", () => {
      onRestored(canvas);
    });
  }
  function watchAir(canvas) {
    watchCanvas(
      canvas,
      (target) => {
        if (target === air) airPainted = 0;
      },
      (target) => {
        if (target !== air) return;
        airPainted = 0;
        schedule();
      },
    );
  }
  watchCanvas(
    land,
    () => {
      landPainted = 0;
    },
    () => {
      landPainted = 0;
      schedule();
    },
  );
  watchAir(air);
  [coast, paint] = await Promise.all([
    rings,
    renderer(watchAir, () => {
      airPainted = 0;
      schedule();
    }),
  ]);
  let terrain;
  void relief.then((image) => {
    if (!image) return;
    terrain = image;
    invalidate({ land: true });
  });
  const x = (lon) => cx + lon * scale,
    y = (lat) => cy - merc(lat) * scale;
  const at = (a, b) => [inverse((cy - b) / scale), (a - cx) / scale];
  function layout() {
    w = map.clientWidth;
    height = map.clientHeight;
    scale = (w < 840 ? Math.max(5, height / 45) : clamp(w / 67, height / 36, height / 25)) * zoom;
    cx = w * (w < 840 ? 0.6 : 0.62) + dx;
    cy = height * 0.51 + merc(w < 840 ? 58.8 : 56.75) * scale + dy;
  }
  function paintLand() {
    if (!coast || landPainted === landVersion || !w || !height) return;
    const ctx = land.getContext("2d", { willReadFrequently: true });
    if (!ctx || ctx.isContextLost?.()) return;
    const dpr = Math.min(2, devicePixelRatio);
    const width = Math.round(w * dpr);
    const rows = Math.round(height * dpr);
    if (land.width !== width || land.height !== rows) {
      land.width = width;
      land.height = rows;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#050d19";
    ctx.fillRect(0, 0, w, height);
    ctx.strokeStyle = "#698cb31c";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let i = -90; i <= 90; i += 5) {
      ctx.moveTo(x(i), 0);
      ctx.lineTo(x(i), height);
      ctx.moveTo(0, y(i));
      ctx.lineTo(w, y(i));
    }
    ctx.stroke();
    ctx.beginPath();
    for (const ring of coast) {
      for (const [i, [lon, lat]] of ring.entries()) ctx[i ? "lineTo" : "moveTo"](x(lon), y(lat));
      ctx.closePath();
    }
    ctx.fillStyle = "#162b40";
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (terrain) {
      ctx.globalAlpha = 0.55;
      ctx.globalCompositeOperation = "overlay";
      for (let j = 0; j < height; j += 2) {
        const lat = at(0, j)[0];
        ctx.drawImage(
          terrain,
          0,
          ((84 - lat) * terrain.height) / 54,
          terrain.width,
          Math.max(1, ((lat - at(0, j + 2)[0]) * terrain.height) / 54),
          x(-55),
          j,
          120 * scale,
          2,
        );
      }
    }
    ctx.restore();
    ctx.lineWidth = 0.95;
    ctx.strokeStyle = "#80a6c4";
    ctx.stroke();
    if (!ctx.isContextLost?.()) landPainted = landVersion;
  }
  function label(name, lat, lon, spot, active, west, above = false) {
    const item = document.createElement(spot ? "button" : "span");
    if (spot) {
      const caption = document.createElement("b");
      caption.textContent = name;
      item.append(caption);
    } else item.textContent = name;
    item.style.left = x(lon) + (spot ? (west ? 4 : -4) : 0) + "px";
    item.style.top = y(lat) + "px";
    if (spot) {
      item.classList.toggle("west", west);
      item.classList.toggle("active", active);
      item.classList.toggle("above", above);
      item.onclick = () => select(spot);
    }
    markers.append(item);
    return item;
  }
  function refreshMarkers() {
    el("reset").hidden = zoom === 1 && dx === 0 && dy === 0;
    const bounds = map.getBoundingClientRect();
    const chrome = ["tools", "panel", "key", "target"]
      .map((id) => el(id).getBoundingClientRect())
      .filter((r) => r.width > 0);
    const occupied = [...chrome];
    const buttons = [];
    const overlaps = (a, b, pad = 0) =>
      a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
    function fits(item, strict = false) {
      const box = item.getBoundingClientRect();
      if (item.tagName === "BUTTON") {
        const pill = item.firstElementChild.getBoundingClientRect();
        const vis = {
          left: box.left,
          right: box.right,
          top: pill.top,
          bottom: item.classList.contains("above") ? Math.max(pill.bottom, box.bottom) : pill.bottom,
        };
        const outOfBounds = strict
          ? box.left < bounds.left || box.right > bounds.right || box.top < bounds.top || box.bottom > bounds.bottom
          : vis.left < bounds.left || vis.right > bounds.right || vis.top < bounds.top || vis.bottom > bounds.bottom;
        const collides = strict
          ? chrome.some((b) => overlaps(box, b, 0) || overlaps(vis, b, 4)) ||
            buttons.some(({ box: b }) => overlaps(box, b, 2))
          : occupied.some((b) => overlaps(vis, b, 4));
        if (outOfBounds || collides) {
          item.remove();
          return false;
        }
        occupied.push(vis);
        buttons.push({ item, box, vis });
        return true;
      }
      if (
        box.left < bounds.left ||
        box.right > bounds.right ||
        box.top < bounds.top ||
        box.bottom > bounds.bottom ||
        occupied.some((b) => overlaps(box, b, 4))
      ) {
        item.remove();
        return false;
      }
      occupied.push(box);
      return true;
    }
    function trimOverlaps() {
      // Split any overlapping invisible 48px vertical padding at the midpoint between visible pills.
      for (const a of buttons) {
        let clipTop = 0;
        let clipBottom = 0;
        for (const b of buttons) {
          if (a === b || !overlaps(a.box, b.box, 0)) continue;
          if (b.vis.bottom <= a.vis.top) {
            const mid = (b.vis.bottom + a.vis.top) / 2;
            clipTop = Math.max(clipTop, mid - a.box.top);
          } else if (a.vis.bottom <= b.vis.top) {
            const mid = (a.vis.bottom + b.vis.top) / 2;
            clipBottom = Math.max(clipBottom, a.box.bottom - mid);
          }
        }
        for (const c of chrome) {
          if (!overlaps(a.box, c, 0)) continue;
          if (c.bottom <= a.vis.top) clipTop = Math.max(clipTop, c.bottom - a.box.top);
          else if (a.vis.bottom <= c.top) clipBottom = Math.max(clipBottom, a.box.bottom - c.top);
        }
        if (clipTop > 0) a.item.style.setProperty("--clip-top", clipTop.toFixed(2) + "px");
        if (clipBottom > 0) a.item.style.setProperty("--clip-bottom", clipBottom.toFixed(2) + "px");
      }
    }
    function atSpot(spot, name, active) {
      const west =
        x(spot.lon) > w * 0.7 ||
        ["Donegal", "Snowdonia", "Orkney", "Abisko", "Brecon Beacons", "Lewis"].includes(spot.name);
      return (
        fits(label(name, spot.lat, spot.lon, spot, active, west), true) ||
        fits(label(name, spot.lat, spot.lon, spot, active, !west), true) ||
        fits(label(name, spot.lat, spot.lon, spot, active, west), false) ||
        fits(label(name, spot.lat, spot.lon, spot, active, !west), false) ||
        (active && fits(label(name, spot.lat, spot.lon, spot, active, false, true), false))
      );
    }
    const samePlace = (a, b) => a && b && a.lat === b.lat && a.lon === b.lon;
    markers.replaceChildren();
    const highlighted = bestPin && bestPin.name + ",\n" + bestLabel;
    atSpot(pin, samePlace(pin, bestPin) ? highlighted : pin.name, true);
    if (bestPin && !samePlace(bestPin, pin)) atSpot(bestPin, highlighted, true);
    if (el("labels").checked)
      for (const i of [0, 1, 2, 8, 9, 10, 11, 4, 6, 7, 5, 3]) {
        const spot = data.places[i];
        if (spot && !samePlace(spot, pin) && !samePlace(spot, bestPin)) atSpot(spot, spot.name, false);
      }
    trimOverlaps();
    for (const region of [
      ["Iceland", 65, -18],
      ["Ireland", 53, -8.6],
      ["Great Britain", 52.4, -1],
      ["Norway", 61.7, 9],
      ["Sweden", 60, 16],
      ["Finland", 64, 26],
      ["North Sea", 56.9, 3.1],
      ["Norwegian Sea", 66, 1],
      ["Atlantic Ocean", 55, -21],
      ["Denmark", 56, 9.5],
      ["France", 47, 2],
    ])
      fits(label(...region));
  }
  function paintAir() {
    if (!paint || !data || airPainted === airVersion || !w || !height) return;
    if (!paint.ready()) return;
    if (paint(atmosphere(data, h, replay, w, height, at))) airPainted = airVersion;
  }
  function sync() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    const resized = w !== map.clientWidth || height !== map.clientHeight;
    layout();
    if (resized) {
      landVersion++;
      if (data) {
        markersVersion++;
        airVersion++;
      }
    }
    paintLand();
    if (data && markersPainted !== markersVersion) {
      refreshMarkers();
      markersPainted = markersVersion;
    }
    paintAir();
  }
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      sync();
    });
  }
  function invalidate(layers = { land: true, markers: true, air: true }) {
    if (layers.land) landVersion++;
    if (layers.markers && data) markersVersion++;
    if (layers.air && data) airVersion++;
    schedule();
  }
  function zoomBy(factor, x = 0, y = 0) {
    const next = factor ? clamp(zoom * factor, 0.75, 5) : 1;
    dx = factor ? x + ((dx - x) * next) / zoom : 0;
    dy = factor ? y + ((dy - y) * next) / zoom : 0;
    zoom = next;
    invalidate();
  }
  const pointers = new Map();
  let drag, pinch;
  function distance() {
    const [a, b] = pointers.values();
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }
  map.onpointerdown = (e) => {
    if (e.target.closest("button") || pointers.size >= 2) return;
    map.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
    if (pointers.size === 1) {
      drag = [e.clientX, e.clientY, dx, dy];
      return;
    }
    drag = null;
    map.style.transform = "";
    pinch = distance();
  };
  map.onpointermove = (e) => {
    const previous = pointers.get(e.pointerId);
    if (!previous) return;
    pointers.set(e.pointerId, e);
    if (pointers.size === 2) {
      const [a, b] = pointers.values();
      const bounds = map.getBoundingClientRect();
      const span = distance();
      // Each pointer contributes half the movement of the pinch centre.
      dx += (e.clientX - previous.clientX) / 2;
      dy += (e.clientY - previous.clientY) / 2;
      if (pinch && span)
        zoomBy(
          span / pinch,
          (a.clientX + b.clientX) / 2 - bounds.left - w * (w < 840 ? 0.6 : 0.62),
          (a.clientY + b.clientY) / 2 - bounds.top - height * 0.51,
        );
      pinch = span;
      return;
    }
    if (!drag) return;
    dx = clamp(drag[2] + e.clientX - drag[0], -30 * scale, 28 * scale);
    dy = clamp(drag[3] + e.clientY - drag[1], -24 * scale, 29 * scale);
    map.style.transform = "translate(" + (dx - drag[2]) + "px," + (dy - drag[3]) + "px)";
  };
  map.onpointerup = map.onpointercancel = (e) => {
    if (!pointers.delete(e.pointerId) || !drag) return;
    map.style.transform = "";
    if (e.type === "pointercancel") {
      dx = drag[2];
      dy = drag[3];
    } else if (Math.hypot(e.clientX - drag[0], e.clientY - drag[1]) < 5) {
      const bounds = map.getBoundingClientRect();
      const [lat, lon] = at(e.clientX - bounds.left, e.clientY - bounds.top);
      select({ lat, lon, name: "Dropped pin" });
    }
    drag = null;
    invalidate();
  };
  for (const [id, factor] of [
    ["plus", 1.32],
    ["minus", 1 / 1.32],
    ["reset", 0],
  ])
    el(id).onclick = () => zoomBy(factor);
  el("options").onchange = () => invalidate({ land: false, markers: true, air: true });
  const resize = new ResizeObserver(() => {
    const page = document.documentElement;
    map.classList.toggle("pan-both", page.scrollHeight <= page.clientHeight);
    if (w !== map.clientWidth || height !== map.clientHeight) invalidate();
  });
  resize.observe(map);
  resize.observe(document.body);
  layout();
  sync();
  return (state, focus = false) => {
    const moved =
      pin !== state.pin ||
      bestPin?.lat !== state.bestPin?.lat ||
      bestPin?.lon !== state.bestPin?.lon ||
      bestLabel !== state.bestLabel ||
      focus;
    ({ data, h, replay, pin, bestPin, bestLabel } = state);
    const resized = w !== map.clientWidth || height !== map.clientHeight;
    if (resized || !w || !height) {
      layout();
      landVersion++;
    }
    if (focus) {
      dx = (w < 840 ? 0.45 : 0.62) * w - x(pin.lon) + dx;
      dy = height * 0.56 - y(pin.lat) + dy;
      layout();
      landVersion++;
    }
    if (moved || resized || !markersVersion) markersVersion++;
    airVersion++;
    sync();
  };
}
