import { validateDestination } from "./destination.js";
import { read, H, darkWindow, ukOutlook, ukPeak, verdict } from "./sky.js";
import { locations } from "./locations.js";
import { setup } from "./map.js";
const el = (id) => document.getElementById(id);
const paths = {
  target: "M12 2v3m0 14v3M2 12h3m14 0h3M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  bell: "M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 20q2 3 4 0",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.1",
  pin: "M20 10q0 5-8 12Q4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  layers: "m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  back: "M20 12H4m7-7-7 7 7 7",
  plus: "M4 12h16M12 4v16",
  minus: "M4 12h16",
  reset: "M4 10a8 8 0 1 1 2 8M4 4v6h6",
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
  clearHours,
  saved = [],
  timer;
try {
  saved = JSON.parse(localStorage.getItem("pins") || "[]")
    .filter((p) => typeof p?.name === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .slice(0, 5);
} catch {}
const modal = el("modal");
function open(title, id) {
  set("title", title);
  set("message", "");
  for (const name of ["search", "options", "payment", "info", "access"]) el(name).hidden = name !== id;
  modal.showModal();
}
el("close").onclick = () => modal.close();
el("layers").onclick = () => open("Map layers", "options");
el("about").onclick = () => open("Map information", "info");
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
function ageText(minutes) {
  if (minutes < 1) return "just now";
  return (minutes < 60 ? minutes + "m" : Math.round(minutes / 60) + "h") + " ago";
}
let magnetic = null;
let frames = [];
function currentFrame() {
  return state.replay ? frames[state.h] : undefined;
}
function showStatus() {
  const frame = currentFrame();
  const data = frame ?? state.data;
  const demo = data.mode === "demo";
  const wind = frame ?? magnetic;
  const now = Date.now();
  const bzTime = frame ? frame.bzObserved : wind?.observed;
  const hasBz = !demo && Number.isFinite(wind?.bz) && (frame || now - bzTime < 15 * 60000);
  const plasma =
    !demo &&
    Number.isFinite(wind?.speed) &&
    Number.isFinite(wind.density) &&
    (frame || now - wind.windObserved < 30 * 60000);
  if (hasBz) {
    const bz = Number(wind.bz.toFixed(1));
    reading("bz", (bz > 0 ? "+" : "") + bz.toFixed(1), " nT");
    set(
      "direction",
      bz === 0
        ? "Bz is neutral."
        : bz > 0
          ? "Northward Bz is unfavourable for aurora."
          : "Southward Bz is favourable for aurora.",
    );
  } else {
    set("bz", "—");
    set("direction", "");
  }
  if (plasma) {
    reading("speed", Math.round(wind.speed), " km/s");
    reading("density", wind.density.toFixed(1), " p/cm³");
  } else {
    set("speed", "—");
    set("density", "—");
  }
  const solar = Math.min(
    Date.parse(data.observed),
    data.kpObserved ?? Infinity,
    hasBz ? bzTime : Infinity,
    plasma ? wind.windObserved : Infinity,
  );
  const ages = [
    ["NOAA", solar, 60],
    ["MET Norway", data.metUpdated, 180],
  ].map(([name, stamp, limit]) => ({
    name,
    limit,
    age: Number.isFinite(stamp) ? Math.max(0, Math.floor((now - stamp) / 60000)) : Infinity,
  }));
  const oldest = Math.max(...ages.map((a) => a.age));
  const late = ages.filter((a) => a.age >= a.limit);
  const stale = late.length || data.mode === "stale";
  const label = frame
    ? "Recorded " + date(frame.start) + " " + time(frame.start) + " UTC"
    : demo
      ? state.replay
        ? "Simulated storm preview — live 72h archive unavailable"
        : "Demo data"
      : stale
        ? "Stale " +
          (late.map((a) => a.name).join(" and ") || "data") +
          (Number.isFinite(oldest) ? ", oldest reading " + ageText(oldest) : ", age unknown")
        : "Updated " + ageText(oldest);
  set("status", label);
  el("status").hidden = !!frame;
  el("status").classList.toggle("exception", demo || (!frame && !!stale));
  set("freshness", demo ? "These readings are simulated." : label + ".");
}
function measurements(data) {
  const kp = Number(data.kp.toFixed(1));
  set("kp", kp + "/9");
  set("activity", kp >= 5 ? "Storm" : kp >= 4 ? "Active" : kp >= 3 ? "Unsettled" : "Quiet");
  const peak = ukPeak(data);
  set("peak", peak + "%");
  el("peak").classList.toggle("positive", peak > 0);
}
function overview(row) {
  const { replay } = state;
  const clear = !replay && best.clearest;
  const frame = currentFrame();
  set("outlook", replay ? verdict(row) : best.label);
  el("best").hidden = !clear;
  if (clear) {
    set("bestName", best.clearestPin.name);
    set("windowTime", date(clear.time) + " " + time(clear.time) + " UTC");
  }
  set(
    "summary",
    replay ? state.pin.name + " at " + time(row.time) + " UTC" : clear ? "" : "No clear, dark hours in 48h.",
  );
  el("overview").querySelector(".metrics").hidden = replay && !frame;
  if (!replay || frame) measurements(frame ?? state.data);
}
function updateDetails() {
  const { pin } = state;
  set("place", pin.name);
  set("coords", coord(pin));
  set(
    "save",
    saved.some((p) => coord(p) === coord(pin)) ? "Remove pin" : saved.length >= 5 ? "Manage pins" : "Save pin",
  );
  icon(el("save"));
}
const theme = getComputedStyle(document.documentElement);
const tokenColor = (key) => theme.getPropertyValue("--" + key).trim();
const chartColors = () => ({ moon: tokenColor("moon"), cloud: tokenColor("cloud"), aurora: tokenColor("aurora") });
const graph = el("graph");
let graphVersion = 0,
  graphPainted = 0,
  graphFrame = 0;
function paintGraph() {
  if (graphFrame) {
    cancelAnimationFrame(graphFrame);
    graphFrame = 0;
  }
  if (!series || graphPainted === graphVersion) return;
  const scale = Math.min(devicePixelRatio, 2);
  const width = Math.round(graph.clientWidth * scale);
  const height = Math.round(graph.clientHeight * scale);
  if (!width || !height) return;
  const ctx = graph.getContext("2d", { willReadFrequently: true });
  if (!ctx || ctx.isContextLost?.()) return;
  if (graph.width !== width || graph.height !== height) {
    graph.width = width;
    graph.height = height;
  }
  plot(ctx, width, height, scale);
  if (!ctx.isContextLost?.()) graphPainted = graphVersion;
}
function scheduleGraph() {
  if (graphFrame || !series || graphPainted === graphVersion) return;
  graphFrame = requestAnimationFrame(() => {
    graphFrame = 0;
    paintGraph();
  });
}
function chart() {
  graphVersion++;
  paintGraph();
}
function plot(ctx, width, height, scale) {
  const fontSize = Number.parseFloat(getComputedStyle(el("graph")).fontSize) * scale;
  const spacing = fontSize / 2;
  ctx.font = fontSize + "px Paper Mono";
  const left = ctx.measureText("100%").width + spacing;
  const right = width - ctx.measureText("00:00").width / 2;
  const top = spacing + 2 * scale;
  const bottom = height - 2.5 * fontSize;
  const first = series[0].time;
  const last = series.at(-1).time;
  const x = (time) => left + ((right - left) * (time - first)) / Math.max(H / 4, last - first);
  const y = (percent) => bottom - ((bottom - top) * percent) / 100;
  const cadence = state.replay && currentFrame() ? H / 4 : H;
  const gap = (i) => !i || series[i].time - series[i - 1].time > cadence;
  const colors = chartColors();
  const quiet = series.every((row) => Math.round(row.aurora) === 0);
  if (quiet) colors.aurora = tokenColor("muted");
  if (ctx.canvas === el("graph")) el("legend").classList.toggle("quiet", quiet);

  ctx.fillStyle = tokenColor("surface");
  ctx.fillRect(0, 0, width, height);
  for (const row of series) {
    if (row.dark < 1) continue;
    const start = Math.round(x(Math.max(first, row.time - cadence / 2)));
    const end = Math.round(x(Math.min(last, row.time + cadence / 2)));
    ctx.fillStyle = tokenColor(row.cloud <= 25 ? "chart-clear" : "chart-dark");
    ctx.fillRect(start, top, end - start || (first === last ? scale : 0), bottom - top);
  }
  for (const percent of [0, 50, 100]) {
    ctx.fillStyle = tokenColor("grid");
    ctx.fillRect(left, y(percent), right - left, scale);
    ctx.fillStyle = tokenColor("subtle");
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(percent + "%", left - spacing, y(percent));
  }

  const midnight = 24 * H;
  const count = width / scale < 450 ? 4 : 8;
  const step =
    [H / 4, H / 2, H, 2 * H, 3 * H, 6 * H, 12 * H, midnight].find((interval) => interval * count >= last - first) ??
    midnight;
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
  const ticks = new Set([first]);
  for (let stamp = Math.ceil(first / step) * step; stamp <= last; stamp += step) ticks.add(stamp);
  for (let stamp = Math.ceil(first / midnight) * midnight; stamp <= last; stamp += midnight) ticks.add(stamp);
  let timeEdge = 0;
  let dayEdge = 0;
  for (const stamp of [...ticks].sort((a, b) => a - b)) {
    const day = (state.replay && stamp === first) || stamp % midnight === 0;
    const label = stamp === first && !state.replay ? "Now" : time(stamp);
    const center = Math.round(x(stamp));
    const half = ctx.measureText(label).width / 2;
    ctx.fillStyle = tokenColor("grid");
    ctx.fillRect(center, top, scale, bottom - top);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = tokenColor("subtle");
    if (center - half >= timeEdge) {
      ctx.fillText(label, center, bottom + spacing);
      timeEdge = center + half + spacing;
    }
    if (day) {
      const dayLabel = weekday.format(stamp);
      const dayHalf = ctx.measureText(dayLabel).width / 2;
      if (center - dayHalf >= dayEdge) {
        ctx.fillText(dayLabel, center, bottom + 1.5 * fontSize);
        dayEdge = center + dayHalf + spacing;
      }
    }
  }

  const selected = series[state.h];
  const markerSize = 4 * scale;
  if (selected) {
    ctx.fillStyle = tokenColor("subtle");
    const selectedX = Math.round(x(selected.time));
    ctx.fillRect(selectedX, top, scale, bottom - top);
    if (ctx.canvas === el("graph")) {
      el("thumb").style.left = (selectedX / width) * 100 + "%";
      el("thumb").hidden = false;
    }
  }
  for (const key of ["aurora", "cloud"]) {
    ctx.beginPath();
    series.forEach((row, i) => {
      ctx[gap(i) ? "moveTo" : "lineTo"](x(row.time), y(row[key]));
    });
    ctx.strokeStyle = colors[key];
    ctx.lineWidth = 1.5 * scale;
    ctx.stroke();
    ctx.fillStyle = colors[key];
    series.forEach((row, i) => {
      if (i !== state.h && !(gap(i) && (i === series.length - 1 || gap(i + 1)))) return;
      ctx.fillRect(x(row.time) - markerSize / 2, y(row[key]) - markerSize / 2, markerSize, markerSize);
    });
  }
  if (ctx.canvas === el("graph")) {
    setChartPointer(left / scale, right / scale);
  }
}
function setChartPointer(left, right) {
  const slider = el("hour");
  const pick = (event) => {
    const position = event.clientX - slider.getBoundingClientRect().left;
    const fraction = Math.max(0, Math.min(1, (position - left) / (right - left)));
    const stamp = series[0].time + fraction * (series.at(-1).time - series[0].time);
    const index = series.findIndex((row, i) => i === series.length - 1 || stamp < (row.time + series[i + 1].time) / 2);
    if (index === Number(slider.value)) return;
    slider.value = index;
    slider.dispatchEvent(new Event("input"));
  };
  slider.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    slider.focus({ preventScroll: true });
    slider.setPointerCapture(event.pointerId);
    pick(event);
  };
  slider.onpointermove = (event) => {
    if (slider.hasPointerCapture(event.pointerId)) pick(event);
  };
}
function scrub(focus = false) {
  const { replay, h } = state;
  const row = series[h];
  el("hour").value = h;
  const day = h === 0 && !replay ? "Now" : date(row.time);
  parts("stamp", day, time(row.time) + " UTC");
  el("hour").setAttribute("aria-valuetext", day + " " + time(row.time) + " UTC");
  reading("aVal", Math.round(row.aurora), "%");
  reading("cVal", Math.round(row.cloud), "%");
  reading("mVal", Math.round(row.moon), "%");
  const frame = currentFrame();
  overview(row);
  set("verdict", !replay && !clearHours ? "No clear, dark hours" : verdict(row));
  parts("reason", time(row.time) + " UTC", pct(row.aurora) + " aurora", pct(row.cloud) + " cloud");
  const noon = new Date(row.time).setUTCHours(12, 0, 0, 0);
  const night = darkWindow(state.pin, row.time < noon - 5 * H ? noon - 24 * H : noon);
  parts("night", "Full darkness", night ? night.map(time).join(" to ") + " UTC" : "None");
  set(
    "pinInfo",
    state.pin.name +
      " (" +
      coord(state.pin) +
      "). " +
      (replay ? "" : "Full darkness: " + (night ? night.map(time).join(" to ") + " UTC" : "none") + "."),
  );
  chart();
  const layers = [row.low, row.mid, row.high];
  el("cloudLayers").hidden = !layers.every(Number.isFinite);
  if (!el("cloudLayers").hidden)
    parts("cloudLayers", "Low " + pct(row.low), "Mid " + pct(row.mid), "High " + pct(row.high));
  showStatus();
  render?.(
    frame
      ? { data: frame, h: 0, replay: false, pin: state.pin }
      : replay
        ? { ...state, h: h - 72 }
        : { ...state, bestPin: best.clearestPin },
    focus,
  );
}
function update(focus = false) {
  const { data, pin, replay } = state;
  series =
    replay && frames.length
      ? frames.map((frame) => read(frame, pin.lat, pin.lon, 0, false))
      : Array.from({ length: replay ? 73 : 49 }, (_, i) => read(data, pin.lat, pin.lon, i - (replay ? 72 : 0), replay));
  clearHours = !replay && series.some((row) => row.time < data.start + 48 * H && row.dark >= 1 && row.cloud <= 25);
  el("hour").max = series.length - 1;
  el("hour").disabled = el("play").disabled = series.length === 1;
  el("hour").ariaLabel = currentFrame() ? "Archived frame" : "Hour";
  el("night").hidden = replay;
  set(
    "chartNote",
    replay
      ? currentFrame()
        ? "Recorded observations"
        : "Simulated storm"
      : "Aurora shown at its latest reading, not forecast",
  );
  el("target").ariaLabel = pin.name + ", selected place";
  set("target", pin.name);
  icon(el("target"));
  updateDetails();
  scrub(focus);
}
function select(pin, focus = false) {
  if (!inForecastArea(pin.lat, pin.lon)) {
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
function chooseSpell() {
  stop();
  state.h = (best.clearest.time - state.data.start) / H;
  select(best.clearestPin, true);
}
el("best").onclick = chooseSpell;
el("back").onclick = () => {
  el("details").hidden = true;
  el("overview").hidden = false;
  el("locate").focus({ preventScroll: true });
};

const towns = [...locations, { name: "Newcastle", lat: 54.97, lon: -1.61 }];
const searchKey = (name) =>
  name
    .toLowerCase()
    .replaceAll("ø", "o")
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
let lookup = 0;
function inForecastArea(lat, lon) {
  return lat >= 40 && lat <= 78 && lon >= -35 && lon <= 45;
}
function searchMessage(message, invalid = false) {
  set("searchMessage", message);
  if (invalid) el("code").setAttribute("aria-invalid", "true");
  else el("code").removeAttribute("aria-invalid");
}
function chooseLocation(pin, request) {
  if (request !== lookup || !modal.open || el("search").hidden) return;
  if (!inForecastArea(pin.lat, pin.lon)) {
    searchMessage("Choose a location in the UK, Ireland, Iceland or Scandinavia.", true);
    return;
  }
  select(pin, true);
}
el("locate").onclick = () => {
  ++lookup;
  searchMessage("");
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
  const request = ++lookup;
  const unavailable = () => {
    if (request === lookup && modal.open && !el("search").hidden)
      searchMessage("Location unavailable. Try a place, postcode or coordinates.");
  };
  if (!navigator.geolocation) return unavailable();
  searchMessage("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => chooseLocation({ lat: coords.latitude, lon: coords.longitude, name: "My location" }, request),
    unavailable,
    { timeout: 8000 },
  );
};
el("code").oninput = () => {
  ++lookup;
  searchMessage("");
};
el("code").oninvalid = (e) => {
  e.preventDefault();
  searchMessage("Enter a place, UK postcode or coordinates.", true);
  el("code").focus();
};
el("postcode").onsubmit = async (e) => {
  e.preventDefault();
  const request = ++lookup;
  const text = el("code").value.trim();
  const query = searchKey(text);
  const named = [...saved, ...state.data.places, ...towns].find((p) => searchKey(p.name) === query);
  if (named) return chooseLocation(named, request);
  const coordinates = text.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/);
  if (coordinates) {
    const lat = Number(coordinates[1]);
    const lon = Number(coordinates[2]);
    return chooseLocation({ lat, lon, name: "Dropped pin" }, request);
  }
  const postcode = text.toUpperCase().match(/^(GIR|[A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/);
  if (!postcode) {
    searchMessage("Place not found. Try a nearby town, a UK postcode or coordinates.", true);
    return;
  }
  const name = postcode[1] + " " + postcode[2];
  searchMessage("Looking up postcode…");
  try {
    const response = await fetch("https://api.postcodes.io/postcodes/" + encodeURIComponent(name), {
      signal: AbortSignal.timeout(5000),
    });
    if (request !== lookup || !modal.open || el("search").hidden) return;
    if (response.status === 404) {
      searchMessage("Postcode not found. Check it and try again.", true);
      return;
    }
    if (!response.ok) throw Error();
    const { result } = await response.json();
    if (!Number.isFinite(result?.latitude) || !Number.isFinite(result?.longitude)) throw Error();
    chooseLocation({ name, lat: result.latitude, lon: result.longitude }, request);
  } catch {
    if (request === lookup && modal.open && !el("search").hidden)
      searchMessage("Postcode lookup unavailable. Try a place or coordinates.");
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
  scrub();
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
const deliveryFields = {
  Email: ["Email address", "email", "person@example.test"],
  Pushover: ["Pushover user key", "text", "30 letters or digits"],
  Telegram: ["Telegram handle", "text", "@username"],
  Webhook: ["Webhook URL", "url", "https://example.test/webhook"],
};
el("channel").onchange = () => {
  const [label, type, hint] = deliveryFields[el("channel").value];
  set("destinationLabel", label);
  el("destination").type = type;
  el("destination").placeholder = hint;
  el("destination").value = "";
  el("destination").setCustomValidity("");
};
el("destination").oninput = () => el("destination").setCustomValidity("");
el("payment").onsubmit = async (e) => {
  e.preventDefault();
  const pins = new FormData(el("payment")).getAll("pin");
  if (!pins.length) return set("message", "Select at least one pin.");
  const channel = el("channel").value;
  const destination = validateDestination(channel, el("destination").value);
  if (!destination) {
    el("destination").setCustomValidity("Enter a valid " + deliveryFields[channel][0] + ".");
    el("destination").reportValidity();
    return;
  }
  el("pay").disabled = true;
  try {
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan: el("plan").value,
        channel,
        destination,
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
  ctx.fillText("ClearSky Aurora   /   " + el("status").textContent, 200, 260, 3440);
  ctx.fillStyle = tokenColor("text");
  ctx.font = "bold 175px Instrument Sans";
  ctx.fillText(state.pin.name, 200, 550, 3350);
  ctx.font = "76px Paper Mono";
  const row = series[+el("hour").value];
  const rows = [
    coord(state.pin) + "    " + new Date(row.time).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    "",
    currentFrame() ? el("archive").textContent : Array.from(el("night").children, (s) => s.textContent).join("  "),
    el("verdict").textContent,
  ];
  rows.forEach((line, i) => ctx.fillText(line, 200, 740 + i * 155, 3430));
  for (const [i, key] of ["Aurora", "Cloud", "Moon"].entries()) {
    ctx.fillStyle = key === "Aurora" && !Math.round(row.aurora) ? tokenColor("text") : chartColors()[key.toLowerCase()];
    ctx.fillText(key + " " + pct(row[key.toLowerCase()]), 200 + i * 1100, 895);
  }
  ctx.save();
  ctx.translate(200, 1320);
  plot(ctx, 3440, 480, 4);
  ctx.restore();
  ctx.fillStyle = tokenColor("text");
  ctx.font = "54px Instrument Sans";
  ctx.fillText(
    el("replay").ariaPressed === "true"
      ? currentFrame()
        ? "Recorded observations"
        : "Simulated 72h replay"
      : "48h outlook. Aurora shown at its latest reading, not forecast.   " +
          date(series[0].time) +
          " " +
          time(series[0].time) +
          " UTC",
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
// Do not preventDefault on Canvas 2D contextlost; canceling blocks browser restoration.
graph.addEventListener("contextlost", () => {
  graphPainted = 0;
});
graph.addEventListener("contextrestored", () => {
  graphPainted = 0;
  scheduleGraph();
});
requestAnimationFrame(() => {
  if (series) chart();
});
const get = async (path) => {
  const res = await fetch("/api/" + path, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw Error();
  return res.json();
};
const ready = setup((pin) => {
  if (!state.replay && pin.lat === best?.clearestPin?.lat && pin.lon === best.clearestPin.lon) chooseSpell();
  else select(pin);
}).catch(() => null);
async function refresh() {
  let data;
  try {
    data = await get("grid");
  } catch {
    if (!state.data) data = await get("demo").catch(() => null);
  }
  if (!data && !state.data) {
    if (modal.open) return;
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
  best = ukOutlook(data);
  state.pin ??= best.clearestPin ?? data.places[0];
  update();
  document.querySelector("header").inert = false;
  document.querySelector("main").inert = false;
  if (data.mode === "live") {
    magnetic = await get("bz").catch(() => null);
    showStatus();
  }
}
function checkoutReturn() {
  if (location.pathname === "/checkout/cancel") {
    history.replaceState(null, "", "/");
    open("Checkout cancelled");
    set("message", "Your saved pins are still on this device.");
    return;
  }
  if (location.pathname !== "/checkout/success") return;
  const params = new URLSearchParams(location.search);
  const field = params.has("session_id") ? "session_id" : "token";
  const query = new URLSearchParams({ [field]: params.get(field) ?? "" });
  open("Checking access", "access");
  let timer;
  const controller = new AbortController();
  modal.addEventListener(
    "close",
    () => {
      controller.abort();
      clearTimeout(timer);
      history.replaceState(null, "", "/");
      el("magic").removeAttribute("href");
      el("accessUrl").value = "";
    },
    { once: true },
  );
  async function check(attempt = 0) {
    el("retry").hidden = true;
    set("message", "Checking your plan…");
    let result;
    try {
      const res = await fetch("/api/entitlement?" + query, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      });
      result = await res.json();
    } catch {
      result = { status: "unavailable" };
    }
    if (controller.signal.aborted) return;
    if (result.active && result.token) {
      const url = new URL("/checkout/success", location.origin);
      url.searchParams.set("token", result.token);
      set("title", "Access confirmed");
      set(
        "planStatus",
        result.plan === "season_pass"
          ? "Your winter pass is active through 30 April 2027."
          : "Your monthly plan is active.",
      );
      el("magic").href = url.href;
      el("accessUrl").value = url.href;
      el("accessUrl").onclick = () => el("accessUrl").select();
      el("confirmed").hidden = false;
      set("message", "Notification delivery is not yet available.");
      return;
    }
    if (result.status === "pending") {
      set("title", "Awaiting payment confirmation");
      set("message", "Keep this page to check again. You do not need to pay again.");
      if (attempt < 5) {
        timer = setTimeout(() => check(attempt + 1), 2000);
        return;
      }
    } else {
      set(
        "title",
        result.status === "revoked"
          ? "Subscription ended"
          : result.status === "expired"
            ? "Winter pass expired"
            : "Access unavailable",
      );
      set("message", "Check your link or contact support@clearsky-aurora.uk.");
    }
    el("retry").hidden = false;
  }
  el("retry").onclick = () => check();
  void check();
}
checkoutReturn();
const loading = refresh();
render = await ready;
if (render && state.data) scrub();
await loading;
if (!render && !modal.open) {
  open("Map unavailable");
  set("message", "Reload to try again. You can still choose a location and check its forecast.");
}
setInterval(refresh, 300000);
setInterval(() => {
  if (state.data) showStatus();
}, 60000);
