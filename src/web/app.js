import { read, H, darkWindow, tonight } from "./sky.js";
import { setup } from "./map.js";
const el = (id) => document.getElementById(id);
const paths = {
  target: "M12 2v3m0 14v3M2 12h3m14 0h3M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  bell: "M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 20q2 3 4 0",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.1",
  pin: "M20 10q0 5-8 12Q4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  layers: "m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  back: "M20 12H4m7-7-7 7 7 7",
  plus: "M4 12h16M12 4v16",
  minus: "M4 12h16",
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 7l-2 7-6 3 2-7z",
  play: "M7 4v16l13-8z",
  pause: "M7 4h3v16H7zM15 4h3v16h-3z",
  close: "M5 5l14 14M5 19 19 5",
  download: "M12 3v13m-6-6 6 6 6-6M4 17v4h16v-4",
};
function icon(node, key = node.dataset.icon) {
  node.insertAdjacentHTML(
    "afterbegin",
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="' +
      (["play", "pause"].includes(key) ? "currentColor" : "none") +
      '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
      paths[key] +
      '"/></svg>',
  );
}
for (const item of document.querySelectorAll("[data-icon]")) icon(item);
const set = (id, text) => (el(id).textContent = text);
const pct = (x) => Math.round(x) + "%";
const time = (t) => new Date(t).toISOString().slice(11, 16);
const date = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const coord = (p) => [p.lat, p.lon].map((n) => n.toFixed(3)).join(",");
const state = { h: 0, replay: false };
let render,
  series,
  best,
  saved = [],
  timer,
  start;
try {
  saved = JSON.parse(localStorage.getItem("pins") || "[]")
    .filter((p) => typeof p?.name === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .slice(0, 5);
} catch {}
const modal = el("modal");
function open(title, id) {
  set("title", title);
  set("message", "");
  for (const name of ["search", "options", "payment", "info"]) el(name).hidden = name !== id;
  modal.showModal();
}
el("close").onclick = () => modal.close();
el("layers").onclick = () => open("Map layers", "options");
el("about").onclick = el("status").onclick = () => open("Map information", "info");
function parts(id, ...labels) {
  el(id).replaceChildren(
    ...labels.map((label) => {
      const span = document.createElement("span");
      span.textContent = label;
      return span;
    }),
  );
}
function reading(id, value, unit) {
  const field = el(id);
  field.textContent = value;
  const suffix = document.createElement("small");
  suffix.textContent = unit;
  field.append(suffix);
}
function source(id, name, stamp, limit) {
  const age = Math.floor((Date.now() - stamp) / 60000);
  const archived = !!currentFrame();
  const known = Number.isFinite(stamp) && age >= 0;
  const stale = !archived && known && age >= limit;
  const field = el(id);
  field.textContent = name + " ";
  const time = document.createElement("time");
  time.textContent =
    known && archived
      ? new Date(stamp).toISOString().slice(11, 16) + " UTC"
      : known
        ? (stale ? "Stale " : "") + age + "m ago"
        : "Age unknown";
  if (known) time.dateTime = new Date(stamp).toISOString();
  time.classList.toggle("stale", stale);
  field.append(time);
  return stale || !known;
}
let magnetic = null;
let frames = [];
function currentFrame() {
  return state.replay ? frames[state.h] : undefined;
}
function showStatus() {
  const { h, replay } = state;
  const frame = currentFrame();
  const data = frame ?? state.data;
  const demo = data.mode === "demo";
  const wind = frame ?? magnetic;
  const bzTime = frame ? frame.bzObserved : wind?.observed;
  const hasBz = !demo && Number.isFinite(wind?.bz) && (frame || Date.now() - bzTime < 15 * 60000);
  if (hasBz) reading("bz", wind.bz.toFixed(1), "nT");
  else set("bz", "—");
  const plasma =
    !demo &&
    Number.isFinite(wind?.speed) &&
    Number.isFinite(wind.density) &&
    (frame || Date.now() - wind.windObserved < 30 * 60000);
  if (plasma) {
    reading("speed", Math.round(wind.speed), "km/s");
    reading("density", wind.density.toFixed(1), "p/cm³");
    source("windAge", wind.source || "NOAA plasma", wind.windObserved, 30);
  } else {
    set("speed", "—");
    set("density", "—");
    set("windAge", "");
  }
  el("ages").hidden = demo;
  const noaa = Math.min(Date.parse(data.observed), data.kpObserved ?? Infinity, hasBz ? bzTime : Infinity);
  const oldSolar = !demo && source("noaaAge", "NOAA", noaa, 60);
  const oldMet = !demo && source("metAge", "MET Norway", data.metUpdated, 180);
  const stale = data.mode === "stale" || oldMet || oldSolar;
  const label = replay
    ? frame
      ? "Archive"
      : "Demo replay"
    : demo
      ? "Demo data"
      : stale
        ? "Stale data"
        : h
          ? "Projection"
          : "Live data";
  parts("status", label);
  el("status").classList.toggle("exception", label.startsWith("Demo") || label.startsWith("Stale"));
  set(
    "freshness",
    demo
      ? "Live readings unavailable. Conditions are simulated."
      : (stale ? "Readings may be out of date. " : "") + "NOAA aurora observation " + data.observed + ".",
  );
}
const ukPlaces = (data) => data.places.filter((_, i) => i < 8 || [17, 19, 21, 22, 23].includes(i));
function measurements(data) {
  const places = ukPlaces(data);
  set("kp", data.kp.toFixed(2));
  reading("peak", Math.round(Math.max(...places.map((p) => read(data, p.lat, p.lon, 0, false).aurora))), "%");
}
function overview() {
  const { data } = state;
  const places = ukPlaces(data);
  start = new Date(data.start).setUTCHours(12, 0, 0, 0);
  if (data.start < start - 5 * H) start -= 24 * H;
  const findWindow = (from, hours) =>
    places
      .map((p) => ({ p, ...tonight(data, p, from, hours) }))
      .filter((b) => b.clear?.visible > 0)
      .sort((a, b) => b.clear.visible - a.clear.visible)[0];
  best = findWindow(start, 24);
  set("bestLabel", best ? "Best clear window tonight" : "Best clear window");
  if (!best) best = findWindow(data.start, 48);
  set("bestName", best?.p.name ?? "No clear window in 48h");
  if (best)
    parts("windowTime", date(best.clear.time), time(best.clear.time) + " UTC", pct(best.clear.cloud) + " cloud");
  else set("windowTime", "");
}
function updateDetails() {
  const { pin, data } = state;
  set("place", pin.name);
  set("coords", coord(pin));
  const { clear, best } = tonight(data, pin, start);
  set("verdict", clear ? (clear.aurora >= 30 ? "Favourable" : "Possible") : best ? "Cloud blocked" : "No darkness");
  if (clear) parts("reason", time(clear.time) + " UTC", pct(clear.aurora) + " aurora", pct(clear.cloud) + " cloud");
  else set("reason", best ? "Cloud cover exceeds 25% during dark hours." : "No fully dark hour remains tonight.");
  el("reason").classList.toggle("measure", !!clear);
  const night = darkWindow(pin, start);
  parts("night", "Astronomical darkness", night ? night.map(time).join(" to ") + " UTC" : "None");
  set(
    "save",
    saved.some((p) => coord(p) === coord(pin)) ? "Remove pin" : saved.length >= 5 ? "Manage pins" : "Save pin",
  );
  icon(el("save"));
}
const theme = getComputedStyle(document.documentElement);
const tokenColor = (key) => theme.getPropertyValue("--" + key).trim();
const chartColors = () => ({ moon: tokenColor("moon"), cloud: tokenColor("cloud"), aurora: tokenColor("aurora") });
function chart() {
  const canvas = el("graph");
  const w = (canvas.width = canvas.clientWidth * 2),
    height = (canvas.height = canvas.clientHeight * 2);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const count = Math.min(series.length - 1, innerWidth < 840 ? 4 : 8);
  el("ticks").replaceChildren();
  for (let i = 0; i <= count; i++) {
    const t = document.createElement("span");
    const row = series[Math.round((i * (series.length - 1)) / (count || 1))];
    t.textContent = i === 0 && !state.replay ? "Now" : time(row.time);
    el("ticks").append(t);
  }
  plot(ctx, w, height, count, 1);
}
function plot(ctx, w, height, count, scale) {
  for (let i = 0; i <= count; i++) {
    ctx.fillStyle = tokenColor("grid");
    ctx.fillRect((i * w) / (count || 1), 0, 2, height);
  }
  for (const [key, color] of Object.entries(chartColors())) {
    const size = (key === "moon" ? 6 : 8) * scale;
    const points = series.map((p, i) => [
      Math.round(((w - size) * i) / Math.max(1, series.length - 1) + size / 2),
      Math.round((height - size) * (1 - p[key] / 100) + size / 2),
    ]);
    ctx.beginPath();
    points.forEach(([x, y], i) => {
      if (!i || (currentFrame() && series[i].time - series[i - 1].time > H / 4)) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = (key === "aurora" ? 4 : 3) * scale;
    ctx.setLineDash(key === "moon" ? [9 * scale, 8 * scale] : []);
    ctx.stroke();
    ctx.fillStyle = color;
    for (const [x, y] of points) ctx.fillRect(x - size / 2, y - size / 2, size, size);
  }
}
function scrub(focus = false) {
  const { replay, h } = state;
  const i = h,
    row = series[i];
  el("hour").value = i;
  el("needle").style.left = (i / Math.max(1, series.length - 1)) * 100 + "%";
  const day = i === 0 && !replay ? "Now" : date(row.time);
  parts("stamp", day, time(row.time) + " UTC");
  el("hour").setAttribute("aria-valuetext", day + " " + time(row.time) + " UTC");
  reading("aVal", Math.round(row.aurora), "%");
  reading("cVal", Math.round(row.cloud), "%");
  reading("mVal", Math.round(row.moon), "%");
  const frame = currentFrame();
  measurements(frame ?? state.data);
  const layers = [row.low, row.mid, row.high];
  el("cloudLayers").hidden = !layers.every(Number.isFinite);
  if (!el("cloudLayers").hidden)
    parts("cloudLayers", "Low " + pct(row.low), "Mid " + pct(row.mid), "High " + pct(row.high));
  if (frame) {
    set("verdict", date(row.time) + " " + time(row.time) + " UTC");
    parts("reason", pct(row.aurora) + " aurora", pct(row.cloud) + " cloud");
    el("reason").classList.add("measure");
    el("night").hidden = true;
  }
  showStatus();
  render?.(
    frame ? { data: frame, h: 0, replay: false, pin: state.pin } : replay ? { ...state, h: h - 72 } : state,
    focus,
  );
}
function update(focus = false) {
  const { data, pin, replay } = state;
  series =
    replay && frames.length
      ? frames.map((frame) => read(frame, pin.lat, pin.lon, 0, false))
      : Array.from({ length: replay ? 73 : 49 }, (_, i) => read(data, pin.lat, pin.lon, i - (replay ? 72 : 0), replay));
  el("hour").max = series.length - 1;
  el("hour").disabled = el("play").disabled = series.length === 1;
  el("hour").ariaLabel = currentFrame() ? "Archived frame" : "Hour";
  el("night").hidden = el("best").hidden = !!currentFrame();
  set("outlook", currentFrame() ? "Recorded sky" : "Tonight’s outlook");
  set("target", pin.name);
  icon(el("target"));
  updateDetails();
  chart();
  scrub(focus);
}
function select(pin, focus = false) {
  if (
    !Number.isFinite(pin.lat) ||
    !Number.isFinite(pin.lon) ||
    pin.lat < 40 ||
    pin.lat > 78 ||
    pin.lon < -35 ||
    pin.lon > 45
  ) {
    open("Outside the forecast area");
    set("message", "Choose a location in the UK, Ireland, Iceland or Scandinavia.");
    return;
  }
  modal.close();
  state.pin = pin;
  el("overview").hidden = true;
  el("details").hidden = false;
  update(focus || innerWidth < 840);
  el("back").focus({ preventScroll: true });
}
el("target").onclick = () => select(state.pin, true);
el("best").onclick = () => (best ? select(best.p, true) : el("choose").click());
el("back").onclick = () => {
  el("details").hidden = true;
  el("overview").hidden = false;
  el("choose").focus({ preventScroll: true });
};
el("choose").onclick = el("locate").onclick = () => {
  open("Find a location", "search");
  el("spots").replaceChildren();
  for (const p of [...saved, ...state.data.places.slice(0, 12)]) {
    const button = document.createElement("button");
    button.textContent = p.name;
    button.onclick = () => select(p, true);
    el("spots").append(button);
  }
};
el("gps").onclick = () => {
  set("message", "Finding your location…");
  if (!navigator.geolocation) return set("message", "Location unavailable. Try a postcode or choose a spot.");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (modal.open && !el("search").hidden)
        select({ lat: coords.latitude, lon: coords.longitude, name: "My location" }, true);
    },
    () => set("message", "Location unavailable. Try a postcode or choose a spot."),
    { timeout: 8000 },
  );
};
el("postcode").onsubmit = async (e) => {
  e.preventDefault();
  const name = el("code").value.toUpperCase().trim();
  set("message", "Looking up postcode…");
  try {
    const response = await fetch("https://api.postcodes.io/postcodes/" + encodeURIComponent(name), {
      signal: AbortSignal.timeout(5000),
    });
    const { result } = await response.json();
    if (!response.ok || !Number.isFinite(result?.latitude) || !Number.isFinite(result?.longitude)) throw Error();
    if (modal.open && !el("search").hidden) select({ name, lat: result.latitude, lon: result.longitude }, true);
  } catch {
    set("message", "Could not find that postcode. Check it or choose a spot.");
  }
};
function store() {
  try {
    localStorage.setItem("pins", JSON.stringify(saved));
  } catch {
    open("Storage unavailable");
    set("message", "Pins will only last until you reload.");
  }
  updateDetails();
  if (currentFrame()) scrub();
}
el("save").onclick = () => {
  const i = saved.findIndex((p) => coord(p) === coord(state.pin));
  if (i >= 0) saved.splice(i, 1);
  else if (saved.length < 5) {
    const { lat, lon, name } = state.pin;
    saved.push({ lat, lon, name });
  } else return el("alerts").click();
  store();
};
el("alerts").onclick = () => {
  open("Clear-sky alerts", "payment");
  el("pins").replaceChildren();
  for (const p of saved.length ? saved : [state.pin]) {
    const label = document.createElement("label"),
      check = document.createElement("input");
    check.type = "checkbox";
    check.checked = true;
    check.name = "pin";
    check.value = coord(p);
    const coordinates = document.createElement("code");
    coordinates.textContent = coord(p);
    label.append(check, p.name, coordinates);
    el("pins").append(label);
  }
};
el("payment").onsubmit = async (e) => {
  e.preventDefault();
  const pins = new FormData(el("payment")).getAll("pin");
  if (!pins.length) return set("message", "Select at least one pin.");
  el("pay").disabled = true;
  try {
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan: el("plan").value,
        channel: el("channel").value,
        aurora: +el("min").value,
        cloud: +el("max").value,
        pins,
      }),
    });
    const result = await res.json();
    if (!res.ok) return set("message", result.error);
    location.assign(result.url);
  } catch {
    set("message", "Could not reach checkout. Try again.");
  } finally {
    el("pay").disabled = false;
  }
};
el("export").onclick = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 3840;
  canvas.height = 2160;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = tokenColor("surface");
  ctx.fillRect(0, 0, 3840, 2160);
  ctx.fillStyle = tokenColor("primary");
  ctx.font = "96px Instrument Sans";
  ctx.fillText("ClearSky Aurora   /   " + el("status").textContent, 200, 260);
  ctx.fillStyle = tokenColor("text");
  ctx.font = "bold 175px Instrument Sans";
  ctx.fillText(state.pin.name, 200, 550, 3350);
  ctx.font = "76px Paper Mono";
  const row = series[+el("hour").value];
  const rows = [
    coord(state.pin) + "    " + new Date(row.time).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    "",
    currentFrame() ? el("archive").textContent : Array.from(el("night").children, (s) => s.textContent).join("  "),
    (currentFrame()
      ? "Recorded"
      : state.data.mode === "demo"
        ? "Demo tonight"
        : state.data.mode === "stale"
          ? "Stale outlook"
          : "Tonight") +
      "   " +
      el("verdict").textContent +
      "   " +
      el("reason").innerText.replace(/\n/g, " "),
  ];
  rows.forEach((line, i) => ctx.fillText(line, 200, 740 + i * 155, 3430));
  for (const [i, key] of ["Aurora", "Cloud", "Moon"].entries()) {
    ctx.fillStyle = chartColors()[key.toLowerCase()];
    ctx.fillText(key + " " + pct(row[key.toLowerCase()]), 200 + i * 1100, 895);
  }
  ctx.save();
  ctx.translate(200, 1320);
  plot(ctx, 3440, 330, 8, 2);
  ctx.fillStyle = tokenColor("text");
  ctx.fillRect((3440 * Number(el("hour").value)) / Math.max(1, series.length - 1), 0, 5, 330);
  ctx.font = "48px Paper Mono";
  ctx.textAlign = "center";
  const ticks = Math.min(8, series.length - 1);
  for (let i = 0; i <= ticks; i++)
    ctx.fillText(
      time(series[Math.round((i * (series.length - 1)) / (ticks || 1))].time),
      (3440 * i) / (ticks || 1),
      410,
    );
  ctx.restore();
  ctx.fillStyle = tokenColor("text");
  ctx.font = "54px Instrument Sans";
  ctx.fillText(
    el("replay").ariaPressed === "true"
      ? currentFrame()
        ? "Recorded observations"
        : "Simulated 72h replay"
      : "48h projection   " + date(series[0].time) + " " + time(series[0].time) + " UTC",
    200,
    1900,
  );
  ctx.fillText(Array.from(el("source").children, (s) => s.textContent).join("    "), 200, 2030);
  const a = document.createElement("a");
  a.download = "ClearSky-Aurora.png";
  a.href = canvas.toDataURL();
  a.click();
};
function stop() {
  clearInterval(timer);
  timer = null;
  set("play", "");
  icon(el("play"), "play");
  el("play").ariaLabel = "Play";
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
el("play").onclick = () => {
  if (timer) return stop();
  set("play", "");
  icon(el("play"), "pause");
  el("play").ariaLabel = "Pause";
  timer = setInterval(() => {
    state.h = (state.h + 1) % series.length;
    scrub();
  }, 680);
};
el("hour").oninput = () => {
  stop();
  state.h = +el("hour").value;
  scrub();
};
function archiveMessage(message) {
  el("archive").hidden = !message;
  set("archive", message);
}
function switchView(replay) {
  stop();
  state.replay = replay;
  state.h = 0;
  el("forecast").ariaPressed = String(!replay);
  el("replay").ariaPressed = String(replay);
  update();
}
let request = 0;
el("forecast").onclick = () => {
  request++;
  frames = [];
  archiveMessage("");
  switchView(false);
};
el("replay").onclick = async () => {
  if (state.replay) return;
  stop();
  const id = ++request;
  if (state.data.mode !== "demo") {
    archiveMessage("Loading archive");
    try {
      const history = await get("history");
      if (id !== request) return;
      frames = Object.values(history)
        .filter((f) => f.mode === "live" && f.field && f.start >= Date.now() - 72 * H && f.start <= Date.now())
        .sort((a, b) => a.start - b.start);
      if (!frames.length) return archiveMessage("Archive building");
      const minutes = Math.round((frames.at(-1).start - frames[0].start) / 60000);
      const span = [minutes >= 60 ? Math.floor(minutes / 60) + "h" : "", minutes % 60 ? (minutes % 60) + "m" : ""]
        .filter(Boolean)
        .join(" ");
      archiveMessage(frames.length === 1 ? "1 archived frame" : frames.length + " archived frames (" + span + ")");
    } catch {
      if (id === request) archiveMessage("Archive unavailable");
      return;
    }
  }
  switchView(true);
};
window.addEventListener("resize", () => {
  if (series) chart();
});
new ResizeObserver(() => {
  if (series) chart();
}).observe(el("plot"));
el("graph").addEventListener("contextrestored", () => {
  if (series) chart();
});
requestAnimationFrame(() => {
  if (series) chart();
});
const get = async (path) => {
  const res = await fetch("/api/" + path, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw Error();
  return res.json();
};
const ready = setup(select).catch(() => null);
async function refresh() {
  let data;
  try {
    data = await get("grid");
  } catch {
    if (!state.data) data = await get("demo").catch(() => null);
  }
  if (!data && !state.data) {
    open("Map unavailable");
    set("message", "Check your connection and reload the page.");
    return;
  }
  if (state.data && (!data || (data.mode === "demo" && state.data.mode !== "demo"))) {
    if (state.data.mode === "live") state.data.mode = "stale";
    showStatus();
    return;
  }
  if (state.replay && state.data.mode === "demo" && data.mode === "live") {
    el("forecast").click();
  }
  state.data = data;
  state.pin ??= data.places[0];
  overview();
  update();
  document.querySelector("header").inert = false;
  document.querySelector("main").inert = false;
  if (data.mode === "live") {
    magnetic = await get("bz").catch(() => null);
    showStatus();
  }
}
const loading = refresh();
render = await ready;
if (render && state.data) scrub();
await loading;
if (!render) {
  open("Map unavailable");
  set("message", "Reload to try again. You can still choose a location and check its forecast.");
}
setInterval(refresh, 300000);
setInterval(() => {
  if (state.data) showStatus();
}, 60000);
if (location.pathname.startsWith("/checkout/")) {
  open(location.pathname.endsWith("success") ? "Test checkout returned" : "Checkout cancelled");
  set("message", "No charges or alerts. Your saved pins are still on this device.");
  history.replaceState(null, "", "/");
}
