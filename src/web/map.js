import { read } from "./sky.js";
const el = (id) => document.getElementById(id);
const map = el("map"),
  land = el("land"),
  markers = el("markers");
let air = el("air");
const terrain = new Image();
terrain.src = "RELIEF";
const merc = (lat) => (Math.asinh(Math.tan((lat * Math.PI) / 180)) * 180) / Math.PI;
const inverse = (y) => (Math.atan(Math.sinh((y * Math.PI) / 180)) * 180) / Math.PI;
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const relief = terrain.decode().catch(() => {});
const rings = fetch("/coast.json").then((r) => r.json());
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
  if (changed) texture = { key, shape: new Float32Array(W * Y * 3), pixels: new ImageData(W, Y) };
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
      const offset = (j * W + i) * 3;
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
        shape[offset + 1] = rays * (ribbon * 2.3 + grain * 0.82);
        shape[offset + 2] =
          (0.35 + grain) *
          rays *
          (0.93 * ribbon + 1.25 * Math.exp(-Math.abs(z - 3) * 0.6) + 0.74 * Math.exp(-Math.abs(z + 2.4) * 0.86));
      }
      const deck = clouds ? clamp((shape[offset] + c * 0.31 - 0.62) * 2) * c * 0.39 : 0;
      const raw =
        ((l.aurora * l.dark * (1 - a) + m.aurora * m.dark * a) * (1 - b) +
          (o.aurora * o.dark * (1 - a) + p.aurora * p.dark * a) * b) /
        100;
      const green = show ? Math.sqrt(v) * shape[offset + 1] : 0;
      const violet = show ? Math.sqrt(raw * (1 - c)) * shape[offset + 2] * (1 - clamp(green)) : 0;
      const grain = (noise[(i & 255) + ((j & 255) << 8)] - 0.5) * 9;
      buf[k] = grain + green * 27 + violet * 119 + deck * 72;
      buf[k + 1] = grain + green * 270 + violet * 63 + deck * 93;
      buf[k + 2] = grain + green * 185 + violet * 255 + deck * 121;
      buf[k + 3] = 255;
    }
  }
  return pixels;
}
async function renderer(onFallback) {
  const canvas2d = () => {
    let ctx = null;
    try {
      ctx = air.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) {
      const replacement = air.cloneNode(false);
      replacement.width = air.width;
      replacement.height = air.height;
      air.replaceWith(replacement);
      air = replacement;
      ctx = air.getContext("2d");
    }
    return (pixels) => ctx.putImageData(pixels, 0, 0);
  };
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw Error();
    const device = await adapter.requestDevice();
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
 return vec4f(c.rgb*(1.+light*.14*max(0.,c.g-c.r)*2.),1.);
 }`,
    });
    const pipeline = await device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format }] },
    });
    const gpu = air.getContext("webgpu");
    if (!gpu) throw Error();
    const clock = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    let texture, group, frame, latest, fallback;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const time = new Float32Array(1);
    function recover() {
      if (fallback) return;
      cancelAnimationFrame(frame);
      fallback = canvas2d();
      if (latest) fallback(latest);
      onFallback?.();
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
    return (pixels) => {
      latest = pixels;
      if (fallback) return fallback(pixels);
      cancelAnimationFrame(frame);
      device.pushErrorScope("validation");
      try {
        const { width, height } = pixels;
        const resized = texture?.width !== width || texture.height !== height;
        if (resized) {
          texture?.destroy();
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
        draw(performance.now());
        // Present again after Chromium has applied the new backing dimensions.
        if (resized && motion.matches && !fallback) frame = requestAnimationFrame(draw);
      } catch {
        recover();
      } finally {
        void device.popErrorScope().then((error) => {
          if (error) recover();
        }, recover);
      }
    };
  } catch {
    return canvas2d();
  }
}
export async function setup(select) {
  let repaintLand = () => {};
  const [coast, paint] = await Promise.all([rings, renderer(() => repaintLand()), relief]);
  let w,
    height,
    scale,
    cx,
    cy,
    zoom = 1,
    dx = 0,
    dy = 0,
    data,
    h,
    replay,
    pin,
    frame;
  const x = (lon) => cx + lon * scale,
    y = (lat) => cy - merc(lat) * scale;
  const at = (a, b) => [inverse((cy - b) / scale), (a - cx) / scale];
  function base() {
    w = map.clientWidth;
    height = map.clientHeight;
    const dpr = Math.min(2, devicePixelRatio);
    land.width = w * dpr;
    land.height = height * dpr;
    scale = Math.max(5, height / 48) * zoom;
    cx = w * (w < 840 ? 0.54 : 0.55) + dx;
    cy = height * 0.51 + merc(61.5) * scale + dy;
    const ctx = land.getContext("2d", { willReadFrequently: true });
    ctx.scale(dpr, dpr);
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
    if (terrain.naturalWidth) {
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
  }
  function label(name, lat, lon, spot, active) {
    const west = ["Donegal", "Snowdonia", "Orkney", "Abisko", "Brecon Beacons", "Lewis"].includes(name);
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
      item.onclick = () => select(spot);
    }
    markers.append(item);
    return item;
  }
  function refreshMarkers() {
    const bounds = map.getBoundingClientRect();
    const occupied = ["tools", "panel", "key", "target"]
      .map((id) => el(id).getBoundingClientRect())
      .filter((r) => r.width > 0);
    function fits(item) {
      const r = item.getBoundingClientRect();
      if (
        r.left < bounds.left ||
        r.right > bounds.right ||
        r.top < bounds.top ||
        r.bottom > bounds.bottom ||
        occupied.some((b) => b.left < r.right + 4 && b.right > r.left - 4 && b.top < r.bottom && b.bottom > r.top)
      ) {
        item.remove();
        return false;
      }
      occupied.push(r);
      return true;
    }
    markers.replaceChildren();
    fits(label(pin.name, pin.lat, pin.lon, pin, true));
    if (el("labels").checked)
      for (const i of [0, 1, 2, 8, 9, 10, 11, 4, 6, 7, 5, 3]) {
        const spot = data.places[i];
        if (spot.lat !== pin.lat || spot.lon !== pin.lon) fits(label(spot.name, spot.lat, spot.lon, spot, false));
      }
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
  function redraw() {
    if (!w || !height) return;
    const pixels = atmosphere(data, h, replay, w, height, at);
    if (air.width !== pixels.width || air.height !== pixels.height) {
      air.width = pixels.width;
      air.height = pixels.height;
    }
    paint(pixels);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      base();
      refreshMarkers();
      redraw();
    });
  }
  let drag;
  map.onpointerdown = (e) => {
    if (e.target.closest("button")) return;
    map.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, dx, dy];
  };
  map.onpointermove = (e) => {
    if (!drag) return;
    dx = clamp(drag[2] + e.clientX - drag[0], -30 * scale, 28 * scale);
    dy = clamp(drag[3] + e.clientY - drag[1], -24 * scale, 29 * scale);
    map.style.transform = "translate(" + (dx - drag[2]) + "px," + (dy - drag[3]) + "px)";
  };
  map.onpointerup = (e) => {
    if (!drag) return;
    map.style.transform = "";
    refresh();
    if (Math.hypot(e.clientX - drag[0], e.clientY - drag[1]) < 5) {
      const [lat, lon] = at(e.clientX, e.clientY - map.getBoundingClientRect().top);
      select({ lat, lon, name: "Dropped pin" });
    }
    drag = null;
  };
  map.onpointercancel = () => {
    drag = null;
    map.style.transform = "";
    refresh();
  };
  for (const [id, factor] of [
    ["plus", 1.32],
    ["minus", 1 / 1.32],
    ["reset", 0],
  ])
    el(id).onclick = () => {
      const next = factor ? clamp(zoom * factor, 0.75, 5) : 1;
      dx = factor ? (dx * next) / zoom : 0;
      dy = factor ? (dy * next) / zoom : 0;
      zoom = next;
      refresh();
    };
  el("options").onchange = refresh;
  new ResizeObserver(() => {
    if (data) refresh();
  }).observe(map);
  base();
  // The first WebGPU present can drop the land bitmap painted before it. Repaint once that frame has landed.
  repaintLand = () => base();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => base());
  });
  setTimeout(() => base(), 250);
  setTimeout(() => base(), 1000);
  return (state, focus = false) => {
    const moved = pin !== state.pin || focus;
    ({ data, h, replay, pin } = state);
    if (focus) {
      dx = (w < 840 ? 0.45 : 0.62) * w - x(pin.lon) + dx;
      dy = height * 0.56 - y(pin.lat) + dy;
      base();
    }
    if (moved) refreshMarkers();
    redraw();
  };
}
