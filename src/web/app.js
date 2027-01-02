import { inForecastGrid } from "./destination.js";
import {
  activity,
  clearHour,
  freshness,
  read,
  H,
  formatHour,
  isIsoHour,
  linkedPlace,
  linkedHour,
  cloudUpdates,
  placeOutlook,
  date,
  time,
  stamp,
  ukOutlook,
  ukPeak,
  verdict,
} from "./sky.js";
import { locations } from "./locations.js";
const absolute = (t) =>
  Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "time unknown";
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
const coord = (p) => [p.lat, p.lon].map((n) => n.toFixed(3)).join(",");
const placeName = (pin) => (pin.county ? pin.name + ", " + pin.county : pin.name);
const state = { h: 0, offset: 0, replay: false, hourChosen: false };
const start = () => state.data.start + state.offset * H;
let render,
  series,
  best,
  tonight,
  saved = [],
  timer;
try {
  saved = JSON.parse(localStorage.getItem("pins") || "[]")
    .filter((p) => typeof p?.name === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .slice(0, 5);
} catch {}
const modal = el("modal");
let alertsRequest = 0;
let alertsConfig = null;
let activeSetup = null;
function setModalMessage(text, tone = "warning") {
  const node = el("message");
  node.textContent = text;
  node.classList.toggle("confirmed", tone === "confirmed");
  node.classList.toggle("pending", tone === "pending");
}
function open(title, id) {
  set("title", title);
  setModalMessage("");
  for (const name of ["search", "options", "payment", "info", "access"]) el(name).hidden = name !== id;
  modal.showModal();
}
modal.addEventListener("close", () => {
  ++alertsRequest;
});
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
  const solar = plasma ? wind : data;
  const { label: update, stale } = freshness(
    data,
    now,
    Math.min(hasBz ? bzTime : Infinity, solar.windObserved ?? Infinity),
  );
  const label = frame
    ? "Recorded " + stamp(frame.start)
    : demo
      ? state.replay
        ? "Simulated storm preview. Live 72h archive unavailable"
        : "Demo data"
      : update;
  set("status", label);
  el("status").hidden = !!frame;
  el("status").classList.toggle("exception", demo || (!frame && !!stale));
  set("freshness", demo ? "These readings are simulated." : label + ".");
  const cloud = cloudUpdates(data, state.pin);
  const valid = Date.parse(data.forecast);
  const dates = [
    "OVATION observed " + absolute(Date.parse(data.observed)),
    Number.isFinite(valid) ? "forecast valid for " + absolute(valid) : "forecast time unavailable",
    "Kp observed " + absolute(data.kpObserved),
    solar.windObserved != null && (solar.source || "Solar wind") + " observed " + absolute(solar.windObserved),
    hasBz && "Bz observed " + absolute(bzTime),
    "Oldest MET Norway grid input " + absolute(data.metUpdated),
    cloud.local != null
      ? state.pin.name + " updated " + absolute(cloud.local)
      : cloud.newest != null && "Latest grid input " + absolute(cloud.newest),
  ];
  set("sourceTimes", demo ? "" : dates.filter(Boolean).join(". ") + ".");
}
function measurements(data) {
  const kp = Number(data.kp.toFixed(1));
  set("kp", kp + "/9");
  set("activity", activity(kp));
  const { peak } = state.replay ? ukPeak(data) : best;
  set("peak", peak + "%");
  el("peak").classList.toggle("positive", peak > 0);
}
function overview(row) {
  const { replay } = state;
  const demo = state.data.mode === "demo";
  const clear = !replay && !demo && best.clear;
  const frame = currentFrame();
  set("outlook", demo ? "Live readings unavailable" : replay ? verdict(row) : best.label);
  el("best").hidden = !clear;
  if (clear) {
    set("bestTitle", best.title);
    set("bestName", best.pin.name);
    set("windowTime", stamp(clear.time));
  }
  set(
    "summary",
    demo
      ? "This map is a simulated example. Don’t use it to plan a trip."
      : replay
        ? state.pin.name + " at " + stamp(row.time)
        : best.summary,
  );
  el("overview").querySelector(".metrics").hidden = demo;
  el("source").hidden = demo;
  if (!demo) measurements(frame ?? state.data);
}
function namedPlace({ lat, lon, name }) {
  return locations.find((place) => place.lat === lat && place.lon === lon && place.name === name);
}
function updateReportLink() {
  const report = el("localReport");
  const local = namedPlace(state.pin);
  report.hidden = !local || state.replay;
  if (!local) {
    report.removeAttribute("href");
    return;
  }
  const row = series?.[state.h];
  const iso = isIsoHour(new URLSearchParams(location.search).get("hour"));
  report.href =
    "/tonight/" + local.slug + (row && !state.replay && state.hourChosen ? "?hour=" + formatHour(row.time, iso) : "");
}
function updateDetails() {
  const { pin } = state;
  set("place", pin.name);
  updateReportLink();
  set("county", pin.county ?? "");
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
const forecastNote = el("chartNote").textContent;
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
  const right = width - scale;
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
    const span = end - start || (first === last ? scale : 0);
    const clear = clearHour(row);
    ctx.fillStyle = tokenColor(clear ? "chart-clear" : "chart-dark");
    ctx.fillRect(start, top, span, bottom - top);
    if (clear) {
      ctx.fillStyle = tokenColor("chart-clear-cap");
      ctx.fillRect(start, top, span, 2 * scale);
    }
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
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "Europe/London" });
  const ticks = new Set([first]);
  for (let stamp = Math.ceil(first / step) * step; stamp <= last; stamp += step) ticks.add(stamp);
  for (const row of series) if (time(row.time).startsWith("00:00")) ticks.add(row.time);
  let timeEdge = 0;
  let dayEdge = 0;
  for (const stamp of [...ticks].sort((a, b) => a - b)) {
    const day = (state.replay && stamp === first) || time(stamp).startsWith("00:00");
    const label = stamp === first && !state.replay && Date.now() < first + H ? "Now" : time(stamp).slice(0, 5);
    const center = Math.round(x(stamp));
    const half = ctx.measureText(label).width / 2;
    ctx.fillStyle = tokenColor("grid");
    ctx.fillRect(center, top, scale, bottom - top);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = tokenColor("subtle");
    const labelX = Math.min(center, width - half);
    if (labelX - half >= timeEdge) {
      ctx.fillText(label, labelX, bottom + spacing);
      timeEdge = labelX + half + spacing;
    }
    if (day) {
      const dayLabel = weekday.format(stamp);
      const dayHalf = ctx.measureText(dayLabel).width / 2;
      const dayX = Math.min(center, width - dayHalf);
      if (dayX - dayHalf >= dayEdge) {
        ctx.fillText(dayLabel, dayX, bottom + 1.5 * fontSize);
        dayEdge = dayX + dayHalf + spacing;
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
    if (index === Number(slider.value)) {
      if (index === 0 && !state.replay && state.hourChosen) setHour(0);
      return;
    }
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
  updateReportLink();
  const day = h === 0 && !replay && Date.now() < row.time + H ? "Now" : date(row.time);
  parts("stamp", day, time(row.time));
  reading("aVal", Math.round(row.aurora), "%");
  reading("cVal", Math.round(row.cloud), "%");
  reading("mVal", Math.round(row.moon), "%");
  const frame = currentFrame();
  overview(row);
  const demo = state.data.mode === "demo";
  const hourly = row.dark < 1 ? "Not fully dark" : verdict(row);
  const answer = demo ? "Live readings unavailable" : replay ? hourly : tonight.label;
  const readings = [pct(row.aurora) + " aurora", pct(row.cloud) + " cloud"];
  el("hour").setAttribute(
    "aria-valuetext",
    [demo ? "Simulated" : "", day + " " + time(row.time), ...readings, hourly].filter(Boolean).join(", "),
  );
  if (el("verdict").textContent !== answer) set("verdict", answer);
  const selected = (row.dark < 1 ? "Not fully dark at " : "") + time(row.time);
  parts("reason", demo ? "Simulated at " + time(row.time) : selected, ...readings);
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
        : {
            ...state,
            h: h + state.offset,
            bestPin: best.pin,
            bestLabel: best.marker,
          },
    focus,
  );
}
function update(focus = false) {
  const { data, pin, replay } = state;
  series =
    replay && frames.length
      ? frames.map((frame) => read(frame, pin.lat, pin.lon, 0, false))
      : Array.from({ length: replay ? 73 : 49 - state.offset }, (_, i) =>
          read(data, pin.lat, pin.lon, replay ? i - 72 : i + state.offset, replay),
        );
  tonight = placeOutlook(data, pin, start());
  const darkness = tonight.night ? tonight.night.map(time).join(" to ") : "None";
  parts("night", "Full darkness tonight", darkness);
  set("pinInfo", pin.name + " (" + coord(pin) + "). " + (replay ? "" : "Full darkness " + darkness + "."));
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
      : data.mode === "demo"
        ? "Simulated readings"
        : forecastNote,
  );
  el("target").ariaLabel = pin.name + ", selected place";
  set("target", pin.name);
  icon(el("target"));
  updateDetails();
  scrub(focus);
}
let opener;
function writeView(entry) {
  if (location.pathname !== "/") return;
  const url = new URL("/", location.origin);
  if (!el("details").hidden) {
    const { lat, lon, name, county } = state.pin;
    const spot = namedPlace(state.pin);
    if (spot) url.searchParams.set("spot", spot.slug);
    // A postcode or GPS fix belongs in the fragment so it never reaches the server.
    else url.hash = new URLSearchParams(county ? { lat, lon, name, county } : { lat, lon, name });
  }
  const iso = isIsoHour(new URLSearchParams(location.search).get("hour"));
  if (!state.replay && state.hourChosen) url.searchParams.set("hour", formatHour(series[state.h].time, iso));
  if (location.href === url.href) return;
  if (entry) history.pushState(entry, "", url);
  else history.replaceState(el("details").hidden ? null : history.state, "", url);
}
function select(pin, focus = false, push = true) {
  if (!inForecastArea(pin.lat, pin.lon)) {
    open("Outside the forecast area");
    set("message", "Choose a location in the UK, Ireland, Iceland or Scandinavia.");
    return;
  }
  modal.close();
  if (push) opener = document.activeElement;
  const fromOverview = el("details").hidden;
  state.pin = pin;
  el("overview").hidden = true;
  el("details").hidden = false;
  update(focus || innerWidth < 840);
  writeView(push ? { fromOverview } : null);
  if (push || fromOverview) el("place").focus({ preventScroll: true });
  if (push && el("verdict").getBoundingClientRect().bottom > innerHeight)
    el("details").scrollIntoView({ block: "nearest" });
}
el("target").onclick = () => select(state.pin, true);
function chooseSpell() {
  stop();
  state.h = (best.clear.time - start()) / H;
  state.hourChosen = true;
  select(best.pin, true);
}
el("best").onclick = chooseSpell;
function overviewView() {
  el("details").hidden = true;
  el("overview").hidden = false;
  state.pin = best.location;
  update();
  writeView();
  const marker = [...el("markers").querySelectorAll("button")].find((b) => b.textContent === opener?.textContent);
  const target = opener?.isConnected && opener.matches("button") ? opener : marker;
  (target ?? el("locate")).focus();
  opener = null;
}
// Overview closes the place but keeps the timeline. Browser Back restores the previous URL.
let closingPlace = false;
el("back").onclick = () => {
  if (!history.state?.fromOverview) return overviewView();
  if (closingPlace) return;
  closingPlace = true;
  history.back();
};

const towns = [
  ...locations,
  { name: "Newcastle", lat: 54.97, lon: -1.61 },
  { name: "Birmingham", lat: 52.48, lon: -1.9 },
  { name: "Liverpool", lat: 53.41, lon: -2.98 },
  { name: "Leeds", lat: 53.8, lon: -1.55 },
  { name: "Bristol", lat: 51.45, lon: -2.59 },
  { name: "Durham", lat: 54.78, lon: -1.58 },
  { name: "Derry", lat: 55, lon: -7.32 },
  { name: "Omagh", lat: 54.6, lon: -7.3 },
  { name: "Newry", lat: 54.18, lon: -6.34 },
  { name: "Lisburn", lat: 54.51, lon: -6.04 },
  { name: "Armagh", lat: 54.35, lon: -6.65 },
  { name: "Ballymena", county: "County Antrim", lat: 54.86, lon: -6.28 },
  { name: "Enniskillen", county: "County Fermanagh", lat: 54.34, lon: -7.64 },
  { name: "Coleraine", county: "County Londonderry", lat: 55.13, lon: -6.67 },
  { name: "Larne", county: "County Antrim", lat: 54.85, lon: -5.81 },
  { name: "Strabane", county: "County Tyrone", lat: 54.83, lon: -7.47 },
];
const searchKey = (name) =>
  name
    .toLowerCase()
    .replaceAll("ø", "o")
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .replace(/['’]/g, "")
    .replace(/[\s-]+/g, " ")
    .trim();
const aliases = new Map([
  ["skye", "isle of skye"],
  ["londonderry", "derry"],
  ["hull", "kingston upon hull"],
  ["southend", "southend on sea"],
  ["berwick", "berwick upon tweed"],
  ["barrow", "barrow in furness"],
]);
let lookup = 0;
function inForecastArea(lat, lon) {
  return inForecastGrid(lat, lon);
}
function searchMessage(message, invalid = false) {
  el("matches").replaceChildren();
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
// Open Names omits metropolitan counties and sometimes repeats the town as its unitary authority.
const countyDistricts = {
  "Greater Manchester": [
    "Bolton",
    "Bury",
    "Manchester",
    "Oldham",
    "Rochdale",
    "Salford",
    "Stockport",
    "Tameside",
    "Trafford",
    "Wigan",
  ],
  Merseyside: ["Knowsley", "Liverpool", "Sefton", "St Helens", "Wirral"],
  "South Yorkshire": ["Barnsley", "Doncaster", "Rotherham", "Sheffield"],
  "Tyne and Wear": ["Gateshead", "Newcastle upon Tyne", "North Tyneside", "South Tyneside", "Sunderland"],
  "West Midlands": ["Birmingham", "Coventry", "Dudley", "Sandwell", "Solihull", "Walsall", "Wolverhampton"],
  "West Yorkshire": ["Bradford", "Calderdale", "Kirklees", "Leeds", "Wakefield"],
  Bedfordshire: ["Luton"],
  Berkshire: ["Slough"],
  Wiltshire: ["Swindon"],
};
function countyFor(place) {
  const area = place.county_unitary || place.district_borough;
  return (
    Object.keys(countyDistricts).find((county) => countyDistricts[county].includes(area)) ||
    area ||
    place.region ||
    place.country
  );
}
function placeMatches(places, query) {
  const rank = (p) => ({ "Capital City": 0, City: 0, Town: 1 })[p.local_type] ?? 2;
  const exact = places.filter((p) => [p.name_1, p.name_2].some((name) => name && searchKey(name) === query));
  const towns = exact.filter((p) => rank(p) < 2);
  return towns.length ? towns.sort((a, b) => rank(a) - rank(b)) : exact;
}
function showMatches(matches, name, request) {
  if (matches.length > 1) searchMessage("Which " + name + " do you mean?");
  for (const match of matches) {
    const { latitude: lat, longitude: lon } = match;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw Error();
    const pin = { name, lat, lon, county: countyFor(match) };
    if (matches.length === 1) return chooseLocation(pin, request);
    const button = document.createElement("button");
    const detail = document.createElement("span");
    detail.textContent = [match.local_type, match.outcode || (!pin.county && coord(pin))].filter(Boolean).join(" · ");
    button.append(placeName(pin) + " ", detail);
    button.onclick = () => chooseLocation(pin, request);
    el("matches").append(button);
  }
  el("matches").firstElementChild.focus();
}
el("locate").onclick = () => {
  ++lookup;
  searchMessage("");
  open("Find a location", "search");
  el("spots").replaceChildren();
  for (const p of [...saved, ...state.data.places.slice(0, 12)]) {
    const button = document.createElement("button");
    button.textContent = placeName(p);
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
  const key = searchKey(text);
  const query = aliases.get(key) ?? key;
  const named = [...towns, ...state.data.places].find((p) => searchKey(p.name) === query);
  if (named) return chooseLocation(named, request);
  const coordinates = text.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/);
  if (coordinates) {
    const lat = Number(coordinates[1]);
    const lon = Number(coordinates[2]);
    return chooseLocation({ lat, lon, name: "Dropped pin" }, request);
  }
  const postcode = text.toUpperCase().match(/^(GIR|[A-Z]{1,2}\d[A-Z\d]?)(?:\s*(\d[A-Z]{2}))?$/);
  const missing = postcode
    ? "Postcode not found. Check it and try again."
    : "Place not found. Try a UK postcode or coordinates.";
  if (!postcode && !/^\p{L}[\p{L} .'’-]{1,79}$/u.test(text)) return searchMessage(missing, true);
  const name = postcode ? postcode.slice(1).filter(Boolean).join(" ") : text;
  const savedCode = postcode && saved.find((p) => p.name === name);
  if (savedCode) return chooseLocation(savedCode, request);
  const path = postcode ? (postcode[2] ? "postcodes/" : "outcodes/") : "places?limit=100&q=";
  searchMessage(postcode ? "Looking up postcode…" : "Looking up place…");
  try {
    const response = await fetch("https://api.postcodes.io/" + path + encodeURIComponent(name), {
      signal: AbortSignal.timeout(5000),
    });
    if (request !== lookup || !modal.open || el("search").hidden) return;
    if (response.status === 404) return searchMessage(missing, true);
    if (!response.ok) throw Error();
    const { result } = await response.json();
    if (request !== lookup || !modal.open || el("search").hidden) return;
    const matches = postcode ? [result].filter(Boolean) : placeMatches(result, query);
    if (!matches.length) return searchMessage(missing, true);
    showMatches(matches, name, request);
  } catch {
    if (request === lookup && modal.open && !el("search").hidden)
      searchMessage(
        (postcode ? "Postcode" : "Place") + " lookup unavailable. Try coordinates or select a point on the map.",
      );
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
    const { lat, lon, name, county } = state.pin;
    saved.push({ lat, lon, name, county });
  } else {
    el("locate").click();
    searchMessage("You can save up to five pins. Pick a saved pin to remove it.");
    return;
  }
  store();
};
function decodeVapidKey(value) {
  const unpadded = value.replace(/=+$/, "");
  const padded = unpadded.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (unpadded.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function setDeliveryStatus(text, tone = "warning") {
  const node = el("deliveryStatus");
  node.textContent = text;
  node.classList.toggle("confirmed", tone === "confirmed");
  node.classList.toggle("pending", tone === "pending");
}
function setFieldInvalid(id, invalid) {
  el(id).setAttribute("aria-invalid", invalid ? "true" : "false");
}
function sameKeyBytes(existingKey, expectedBytes) {
  if (!existingKey) return false;
  const bytes = ArrayBuffer.isView(existingKey)
    ? new Uint8Array(existingKey.buffer, existingKey.byteOffset, existingKey.byteLength)
    : existingKey instanceof ArrayBuffer
      ? new Uint8Array(existingKey)
      : null;
  if (!bytes || bytes.byteLength !== expectedBytes.byteLength) return false;
  for (let i = 0; i < bytes.byteLength; i++) if (bytes[i] !== expectedBytes[i]) return false;
  return true;
}
function setPaymentControlsDisabled(disabled) {
  el("pay").disabled = disabled;
  el("enablePush").disabled = disabled;
  el("plan").disabled = disabled;
  el("min").disabled = disabled;
  el("max").disabled = disabled;
  for (const box of el("pins").querySelectorAll('input[name="pin"]')) box.disabled = disabled;
}
function clearActiveSetup(reason = "") {
  activeSetup = null;
  el("deliveryAddress").value = "";
  setFieldInvalid("deliveryAddress", Boolean(reason));
  if (reason) setDeliveryStatus(reason);
}
function readAlertSettings() {
  const checked = [...el("pins").querySelectorAll('input[name="pin"]:checked')];
  if (!checked.length)
    return { ok: false, error: "Select at least one pin.", focusEl: el("pins").querySelector("input") };
  const pins = checked.map((input) => input.value);
  for (const pin of pins) {
    const [lat, lon] = pin.split(",").map(Number);
    if (!inForecastArea(lat, lon)) {
      return {
        ok: false,
        error: "Choose pins inside the UK, Ireland, Iceland or Scandinavia forecast grid.",
        focusEl: checked[0],
      };
    }
  }
  const minInput = el("min");
  const aurora = minInput.value.trim() === "" ? NaN : minInput.valueAsNumber;
  if (!Number.isFinite(aurora) || aurora < 1 || aurora > 100) {
    setFieldInvalid("min", true);
    return { ok: false, error: "Enter a minimum aurora probability between 1% and 100%.", focusEl: minInput };
  }
  setFieldInvalid("min", false);
  const maxInput = el("max");
  const cloud = maxInput.value.trim() === "" ? NaN : maxInput.valueAsNumber;
  if (!Number.isFinite(cloud) || cloud < 0 || cloud > 25) {
    setFieldInvalid("max", true);
    return { ok: false, error: "Enter a maximum cloud opacity between 0% and 25%.", focusEl: maxInput };
  }
  setFieldInvalid("max", false);
  return { ok: true, pins, aurora, cloud, signature: JSON.stringify([pins, aurora, cloud]) };
}
function updatePlanCopy() {
  const mode = alertsConfig?.mode;
  const ready = Boolean(alertsConfig?.ready);
  const testMode = mode === "test";
  const select = el("plan");
  const seasonOption = select.querySelector('option[value="season_pass"]');
  const monthlyOption = select.querySelector('option[value="monthly_alerts"]');
  seasonOption.textContent = testMode
    ? "£9 winter pass to 30 April 2027 — Test checkout, no charge"
    : "£9 winter pass to 30 April 2027";
  monthlyOption.textContent = testMode ? "£5 per month — Test checkout, no charge" : "£5 per month";
  el("planNote").hidden = !testMode;
  const monthly = select.value === "monthly_alerts";
  if (!alertsConfig) {
    set("pay", "Checking alert delivery…");
    setPaymentControlsDisabled(true);
    return;
  }
  if (!ready) {
    set("pay", "Alerts checkout unavailable");
    el("pay").disabled = true;
    el("enablePush").disabled = true;
    el("plan").disabled = false;
    el("min").disabled = false;
    el("max").disabled = false;
    for (const box of el("pins").querySelectorAll('input[name="pin"]')) box.disabled = false;
    return;
  }
  set(
    "pay",
    testMode
      ? monthly
        ? "Continue to test checkout (£5/month, no charge)"
        : "Continue to test checkout (£9, no charge)"
      : monthly
        ? "Pay £5/month for alerts"
        : "Pay £9 for winter alerts",
  );
  setPaymentControlsDisabled(false);
}
async function loadAlertsConfig() {
  try {
    const res = await fetch("/api/alerts/config", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw Error();
    const data = await res.json();
    return {
      mode: typeof data?.mode === "string" ? data.mode : "unavailable",
      ready: Boolean(data?.ready),
      vapidPublicKey: typeof data?.vapidPublicKey === "string" ? data.vapidPublicKey : null,
    };
  } catch {
    return { mode: "unavailable", ready: false, vapidPublicKey: null };
  }
}
async function waitForReadyServiceWorker(timeoutMs = 10000) {
  let timer;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Service worker ready timeout")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function subscribeBrowserPush(vapidPublicKey, { forceRefresh = false } = {}) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
    return { ok: false, error: "This browser does not support web push notifications." };
  let permission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    return { ok: false, error: "Could not request notification permission in this browser." };
  }
  if (permission !== "granted") {
    return {
      ok: false,
      error: "Notifications are blocked in this browser. Allow notifications for this site to enable alerts.",
    };
  }
  try {
    const expectedKey = decodeVapidKey(vapidPublicKey);
    await navigator.serviceWorker.register("/sw.js");
    const sw = await waitForReadyServiceWorker();
    let sub = await sw.pushManager.getSubscription();
    if (sub && (forceRefresh || !sameKeyBytes(sub.options?.applicationServerKey, expectedKey))) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    if (!sub) {
      sub = await sw.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
    }
    const json = typeof sub.toJSON === "function" ? sub.toJSON() : null;
    if (!json?.endpoint || !json.keys?.p256dh || !json.keys?.auth)
      return { ok: false, error: "This browser returned an incomplete push subscription." };
    return {
      ok: true,
      subscription: {
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      },
    };
  } catch {
    return { ok: false, error: "Could not register this browser for push alerts. Try again." };
  }
}
async function validateLivePushSetup(config) {
  if (!activeSetup?.setupId || !el("deliveryAddress").value.trim()) {
    return { ok: false, error: "Click Enable browser alerts to register this browser before checkout." };
  }
  if (activeSetup.vapidPublicKey !== config.vapidPublicKey || activeSetup.mode !== config.mode) {
    const error = "Alert delivery settings changed. Click Enable browser alerts again before checkout.";
    clearActiveSetup(error);
    return { ok: false, error };
  }
  if (!("Notification" in window) || Notification.permission !== "granted") {
    const error = "Notifications are blocked in this browser. Allow notifications for this site and re-enable alerts.";
    clearActiveSetup(error);
    return { ok: false, error };
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    const error = "This browser does not support web push notifications.";
    clearActiveSetup(error);
    return { ok: false, error };
  }
  try {
    const expectedKey = decodeVapidKey(config.vapidPublicKey);
    const sw = await waitForReadyServiceWorker(5000);
    const sub = await sw.pushManager.getSubscription();
    const json = typeof sub?.toJSON === "function" ? sub.toJSON() : null;
    const matchesCurrent =
      Boolean(sub) &&
      sameKeyBytes(sub.options?.applicationServerKey, expectedKey) &&
      json?.endpoint === activeSetup.subscription.endpoint &&
      json?.keys?.p256dh === activeSetup.subscription.keys.p256dh &&
      json?.keys?.auth === activeSetup.subscription.keys.auth;
    if (!matchesCurrent) {
      const error = "Your browser push subscription changed. Click Enable browser alerts again before checkout.";
      clearActiveSetup(error);
      return { ok: false, error };
    }
    return { ok: true };
  } catch {
    const error = "Could not verify your browser push subscription. Click Enable browser alerts again.";
    clearActiveSetup(error);
    return { ok: false, error };
  }
}
async function registerAlertSetup(subscription, settings) {
  const res = await fetch("/api/alerts/register-push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subscription,
      pins: settings.pins,
      aurora: settings.aurora,
      cloud: settings.cloud,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || !result?.setupId || !result?.maskedEndpoint) {
    return { ok: false, error: result?.error || "Could not save your browser push address. Try again." };
  }
  return { ok: true, setupId: result.setupId, maskedEndpoint: result.maskedEndpoint };
}
async function requestCheckoutSession(plan, setupId) {
  const res = await fetch("/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan, setupId }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await res.json().catch(() => null);
  return { res, result };
}
el("plan").onchange = () => updatePlanCopy();
el("min").oninput = () => setFieldInvalid("min", false);
el("max").oninput = () => setFieldInvalid("max", false);
el("alerts").onclick = async () => {
  const reqId = ++alertsRequest;
  alertsConfig = null;
  setDeliveryStatus("");
  setFieldInvalid("min", false);
  setFieldInvalid("max", false);
  setFieldInvalid("deliveryAddress", false);
  el("pins").replaceChildren();
  const candidates = (saved.length ? saved : [state.pin]).slice(0, 5);
  let hasOutOfGrid = false;
  for (const p of candidates) {
    const label = document.createElement("label");
    const check = document.createElement("input");
    const valid = inForecastArea(p.lat, p.lon);
    check.type = "checkbox";
    check.name = "pin";
    check.value = coord(p);
    check.checked = valid;
    if (!valid) hasOutOfGrid = true;
    const text = document.createElement("span");
    text.textContent = placeName(p);
    const coordinates = document.createElement("code");
    coordinates.textContent = coord(p);
    label.append(check, text, coordinates);
    el("pins").append(label);
  }
  el("deliveryAddress").value = activeSetup ? "Browser push · " + activeSetup.maskedEndpoint : "";
  if (activeSetup) setDeliveryStatus("This browser is registered for alerts.", "confirmed");
  else if (hasOutOfGrid) setDeliveryStatus("Only pins inside the UK and Nordics forecast grid can receive alerts.");
  updatePlanCopy();
  open("Clear-sky alerts", "payment");
  const config = await loadAlertsConfig();
  if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
  if (!config.ready) {
    alertsConfig = config;
    updatePlanCopy();
    setModalMessage("Browser alert delivery is unavailable right now. Checkout is disabled.");
    return;
  }
  if (activeSetup && config.vapidPublicKey) {
    await validateLivePushSetup(config);
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
  }
  alertsConfig = config;
  updatePlanCopy();
};
el("enablePush").onclick = async () => {
  if (!alertsConfig?.ready || !alertsConfig.vapidPublicKey) {
    setModalMessage("Browser alert delivery is unavailable right now. Checkout is disabled.");
    return;
  }
  const settings = readAlertSettings();
  if (!settings.ok) {
    setModalMessage(settings.error);
    settings.focusEl?.focus();
    return;
  }
  const reqId = ++alertsRequest;
  setModalMessage("");
  setFieldInvalid("deliveryAddress", false);
  setDeliveryStatus("Requesting browser notification permission…", "pending");
  setPaymentControlsDisabled(true);
  try {
    const subResult = await subscribeBrowserPush(alertsConfig.vapidPublicKey);
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    if (!subResult.ok) {
      clearActiveSetup(subResult.error);
      return;
    }
    setDeliveryStatus("Registering this browser for alerts…", "pending");
    const reg = await registerAlertSetup(subResult.subscription, settings);
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    if (!reg.ok) {
      clearActiveSetup(reg.error);
      return;
    }
    activeSetup = {
      setupId: reg.setupId,
      maskedEndpoint: reg.maskedEndpoint,
      signature: settings.signature,
      subscription: subResult.subscription,
      vapidPublicKey: alertsConfig.vapidPublicKey,
      mode: alertsConfig.mode,
    };
    el("deliveryAddress").value = "Browser push · " + reg.maskedEndpoint;
    setFieldInvalid("deliveryAddress", false);
    setDeliveryStatus("This browser is registered for alerts.", "confirmed");
  } catch {
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    clearActiveSetup("Could not register this browser. Try again.");
  } finally {
    if (reqId === alertsRequest && alertsConfig) updatePlanCopy();
  }
};
el("payment").onsubmit = async (e) => {
  e.preventDefault();
  if (!alertsConfig?.ready || !alertsConfig.vapidPublicKey) {
    setModalMessage("Browser alert delivery is unavailable right now. Checkout is disabled.");
    return;
  }
  const selectedPlan = el("plan").value;
  const submitMode = alertsConfig.mode;
  const settings = readAlertSettings();
  if (!settings.ok) {
    setModalMessage(settings.error);
    settings.focusEl?.focus();
    return;
  }
  if (!activeSetup?.setupId || !el("deliveryAddress").value.trim()) {
    setFieldInvalid("deliveryAddress", true);
    setDeliveryStatus("Click Enable browser alerts to register this browser before checkout.");
    el("enablePush").focus();
    return;
  }
  const reqId = ++alertsRequest;
  setModalMessage("Opening checkout…", "pending");
  setPaymentControlsDisabled(true);
  let focusTarget = null;
  try {
    const liveCheck = await validateLivePushSetup(alertsConfig);
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    if (!liveCheck.ok) {
      setModalMessage("");
      focusTarget = el("enablePush");
      return;
    }
    let setupId = activeSetup.setupId;
    if (activeSetup.signature !== settings.signature) {
      const refreshed = await registerAlertSetup(activeSetup.subscription, settings);
      if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
      if (!refreshed.ok) {
        setModalMessage(refreshed.error);
        return;
      }
      activeSetup = {
        ...activeSetup,
        setupId: refreshed.setupId,
        maskedEndpoint: refreshed.maskedEndpoint,
        signature: settings.signature,
      };
      setupId = refreshed.setupId;
      el("deliveryAddress").value = "Browser push · " + refreshed.maskedEndpoint;
    }
    let { res, result } = await requestCheckoutSession(selectedPlan, setupId);
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    if (res.status === 409) {
      const freshConfig = await loadAlertsConfig();
      if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
      alertsConfig = freshConfig;
      if (!freshConfig.ready || !freshConfig.vapidPublicKey) {
        clearActiveSetup("Browser alert delivery is unavailable right now.");
        setModalMessage("Browser alert delivery is unavailable right now. Checkout is disabled.");
        return;
      }
      if (freshConfig.mode !== submitMode) {
        clearActiveSetup(
          "Checkout mode changed. Review the updated price and click Enable browser alerts to continue.",
        );
        setModalMessage("Checkout mode changed. Review the updated price before continuing.");
        focusTarget = el("enablePush");
        return;
      }
      setModalMessage("Refreshing browser alert registration…", "pending");
      const subResult = await subscribeBrowserPush(freshConfig.vapidPublicKey, { forceRefresh: true });
      if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
      if (!subResult.ok) {
        clearActiveSetup(subResult.error);
        setModalMessage("");
        focusTarget = el("enablePush");
        return;
      }
      const reReg = await registerAlertSetup(subResult.subscription, settings);
      if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
      if (!reReg.ok) {
        clearActiveSetup(reReg.error);
        setModalMessage("");
        focusTarget = el("enablePush");
        return;
      }
      activeSetup = {
        setupId: reReg.setupId,
        maskedEndpoint: reReg.maskedEndpoint,
        signature: settings.signature,
        subscription: subResult.subscription,
        vapidPublicKey: freshConfig.vapidPublicKey,
        mode: freshConfig.mode,
      };
      el("deliveryAddress").value = "Browser push · " + reReg.maskedEndpoint;
      setFieldInvalid("deliveryAddress", false);
      setDeliveryStatus("This browser is registered for alerts.", "confirmed");
      setModalMessage("Opening checkout…", "pending");
      ({ res, result } = await requestCheckoutSession(selectedPlan, reReg.setupId));
      if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    }
    if (!res.ok || !result?.url) return setModalMessage(result?.error || "Could not reach checkout. Try again.");
    location.assign(result.url);
  } catch {
    if (reqId !== alertsRequest || !modal.open || el("payment").hidden) return;
    setModalMessage("Could not reach checkout. Try again.");
  } finally {
    if (reqId === alertsRequest && alertsConfig) updatePlanCopy();
    if (reqId === alertsRequest && modal.open && !el("payment").hidden) focusTarget?.focus();
  }
};
el("export").onclick = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 3840;
  canvas.height = 2160;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = tokenColor("surface");
  ctx.fillRect(0, 0, 3840, 2160);
  const frame = currentFrame();
  const data = frame ?? state.data;
  const demo = data.mode === "demo";
  const now = Date.now();
  const status = freshness(data, now, data.windObserved ?? Infinity);
  const warning = !frame && status.stale;
  ctx.fillStyle = tokenColor("primary");
  ctx.font = "96px Instrument Sans";
  ctx.fillText("ClearSky Aurora", 200, 160);
  ctx.fillStyle = tokenColor(demo || warning ? "warning" : "text");
  ctx.font = "76px Instrument Sans";
  ctx.fillText(
    demo
      ? "SIMULATED   /   Live readings unavailable"
      : (frame ? "Recorded observations" : status.label) + "    /    Exported " + absolute(now),
    200,
    292,
    3440,
  );
  ctx.fillStyle = tokenColor("text");
  ctx.font = "bold 175px Instrument Sans";
  ctx.fillText(placeName(state.pin), 200, 550, 3350);
  ctx.font = "76px Paper Mono";
  const row = series[+el("hour").value];
  const rows = [
    coord(state.pin) + "    " + stamp(row.time) + (row.dark < 1 ? "    Not fully dark" : ""),
    "",
    currentFrame() ? el("archive").textContent : Array.from(el("night").children, (s) => s.textContent).join("  "),
    (frame || demo ? "" : "Tonight    ") + el("verdict").textContent,
  ];
  rows.forEach((line, i) => ctx.fillText(line, 200, 740 + i * 155, 3430));
  for (const [i, key] of ["Aurora", "Cloud", "Moon"].entries()) {
    ctx.fillStyle =
      key === "Aurora" && (demo || warning || !Math.round(row.aurora))
        ? tokenColor("text")
        : chartColors()[key.toLowerCase()];
    ctx.fillText(key + " " + pct(row[key.toLowerCase()]), 200 + i * 1100, 895);
  }
  ctx.save();
  ctx.translate(200, 1320);
  plot(ctx, 3440, 480, 4);
  ctx.restore();
  ctx.fillStyle = tokenColor("text");
  ctx.font = "54px Instrument Sans";
  if (demo) {
    ctx.fillStyle = tokenColor("warning");
    ctx.fillText("SIMULATED   /   Example readings only. Don’t use this card to plan a trip.", 200, 1900);
  } else {
    const valid = Date.parse(data.forecast);
    const note = frame ? "Archive" : "Assumes unchanged aurora activity";
    const cloud = cloudUpdates(data, state.pin);
    const met =
      cloud.local == null
        ? "Oldest MET Norway grid input " + absolute(data.metUpdated)
        : "MET Norway local update " + absolute(cloud.local);
    ctx.fillText(
      note +
        "    /    NOAA observed " +
        absolute(Date.parse(data.observed)) +
        (Number.isFinite(valid) ? "    /    Valid for " + absolute(valid) : "    /    Forecast time unavailable") +
        "    /    " +
        met,
      200,
      1900,
      3440,
    );
    ctx.fillText(Array.from(el("source").children, (s) => s.textContent).join("    "), 200, 2030);
  }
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
  else updateClock();
});
el("play").onclick = () => {
  if (timer) return stop();
  set("play", "");
  icon(el("play"), "pause");
  el("play").ariaLabel = "Pause";
  timer = setInterval(() => {
    state.h = (state.h + 1) % series.length;
    state.hourChosen = !state.replay && state.h > 0;
    scrub();
    if (!state.replay) writeView();
  }, 680);
};
function setHour(h) {
  stop();
  state.h = h;
  state.hourChosen = h > 0;
  scrub();
  writeView();
}
el("hour").oninput = () => setHour(+el("hour").value);
el("hour").addEventListener("keydown", (event) => {
  if (event.key !== "Home") return;
  event.preventDefault();
  setHour(0);
});
function archiveMessage(message) {
  el("archive").hidden = !message;
  set("archive", message);
}
function switchView(replay) {
  stop();
  state.replay = replay;
  state.h = 0;
  state.hourChosen = false;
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
  writeView();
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
function restoreView() {
  const alerts = location.hash === "#alerts";
  const params = new URLSearchParams(location.search);
  const slug = params.get("spot") ?? params.get("place");
  const point = new URLSearchParams(location.hash.slice(1));
  const lat = Number(point.get("lat")?.trim() || NaN);
  const lon = Number(point.get("lon")?.trim() || NaN);
  const pin =
    slug != null
      ? linkedPlace(params)
      : inForecastArea(lat, lon)
        ? {
            lat,
            lon,
            name: point.get("name")?.slice(0, 80) || "Dropped pin",
            county: point.get("county")?.slice(0, 80),
          }
        : null;
  const h = linkedHour(params, start(), 48 - state.offset);
  state.h = h ?? 0;
  state.hourChosen = h != null && (params.get("hour") ?? "").trim() !== "";
  if (pin) select(pin, true, false);
  else if (!el("details").hidden) overviewView();
  else {
    update();
    if (state.hourChosen && !slug) writeView();
  }
  if (!pin && (slug != null || point.has("lat") || point.has("lon"))) {
    el("locate").click();
    el("code").value = slug ?? "";
    searchMessage("We don’t know that place. Try a town, UK postcode or coordinates.", true);
    el("code").focus();
  } else if (h == null) {
    open("Hour unavailable");
    set("message", "That hour is outside this outlook. The map shows the current hour.");
  } else if (alerts) {
    el("alerts").focus();
    el("alerts").click();
  }
}
window.addEventListener("popstate", () => {
  if (!state.data || location.pathname !== "/") return;
  modal.close();
  if (closingPlace) {
    closingPlace = false;
    return overviewView();
  }
  stop();
  if (state.replay) {
    frames = [];
    archiveMessage("");
    switchView(false);
  }
  restoreView();
});
function updateForecast(data) {
  const first = !state.data;
  const selected = !first && !state.replay && state.hourChosen ? series[state.h].time : null;
  state.data = data;
  state.offset = Math.max(0, Math.min(48, Math.floor((Date.now() - data.start) / H)));
  best = data.mode === "demo" ? { location: locations[0] } : ukOutlook(data, start());
  if (el("details").hidden) state.pin = best.location;
  if (!state.replay) {
    const raw = selected ? (selected - start()) / H : null;
    state.h = raw == null ? 0 : Math.max(0, Math.min(48 - state.offset, raw));
    if (raw != null && raw < 0) state.hourChosen = false;
  }
  if (first) {
    // Let the answer paint before fetching and initialising the interactive map.
    requestAnimationFrame(() => requestAnimationFrame(loadMap));
    for (const node of document.querySelectorAll("[inert]")) if (node.id !== "stage" || render) node.inert = false;
    if (location.pathname === "/") return restoreView();
  }
  update();
  if (selected) writeView();
}
async function refresh(data) {
  el("retryGrid").disabled = true;
  try {
    data ??= await get("grid");
  } catch {
    if (!state.data) data = await get("demo").catch(() => null);
  }
  el("retryGrid").disabled = false;
  el("retryGrid").hidden = !!(data || state.data);
  if (!data && !state.data) {
    set("status", "Live readings unavailable");
    el("status").classList.add("exception");
    set("summary", "Check your connection. We’ll try again in five minutes.");
    return;
  }
  if (state.data && (!data || (data.mode === "demo" && state.data.mode !== "demo"))) {
    if (state.data.mode === "live") state.data.mode = "stale";
    updateForecast(state.data);
    return;
  }
  if (state.replay && state.data.mode === "demo" && data.mode === "live") el("forecast").click();
  updateForecast(data);
  if (data.mode === "live") {
    magnetic = await get("bz").catch(() => null);
    showStatus();
  }
}
el("retryGrid").onclick = () => refresh();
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
  let activeToken = null;
  const controller = new AbortController();
  modal.addEventListener(
    "close",
    () => {
      controller.abort();
      clearTimeout(timer);
      activeToken = null;
      history.replaceState(null, "", "/");
      el("magic").removeAttribute("href");
      el("accessUrl").value = "";
      el("accessModeNote").hidden = true;
      el("accessDelivery").hidden = true;
      el("reconnectPush").hidden = true;
      el("confirmed").hidden = true;
    },
    { once: true },
  );
  el("sendTest").onclick = async () => {
    if (!activeToken) return;
    el("sendTest").disabled = true;
    setModalMessage("Sending test alert…", "pending");
    try {
      const res = await fetch("/api/alerts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: activeToken }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      const result = await res.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (res.ok && result?.ok) {
        const label = result.maskedEndpoint ? " (" + result.maskedEndpoint + ")" : "";
        setModalMessage("Alert accepted by push service" + label + ".", "confirmed");
        return;
      }
      if (res.status === 410 || result?.gone) {
        el("reconnectPush").hidden = false;
        setModalMessage(
          result?.error || "This browser subscription expired. Click Re-enable browser alerts to reconnect.",
        );
        return;
      }
      setModalMessage(result?.error || "The push service did not accept the test alert. Try again.");
    } catch {
      if (!controller.signal.aborted) setModalMessage("Could not reach the alert service. Try again.");
    } finally {
      if (!controller.signal.aborted) el("sendTest").disabled = false;
    }
  };
  el("reconnectPush").onclick = async () => {
    if (!activeToken) return;
    el("reconnectPush").disabled = true;
    setModalMessage("Reconnecting browser alerts…", "pending");
    try {
      const config = await loadAlertsConfig();
      if (controller.signal.aborted) return;
      if (!config.ready || !config.vapidPublicKey) {
        setModalMessage("Browser alert delivery is unavailable right now.");
        return;
      }
      const subResult = await subscribeBrowserPush(config.vapidPublicKey, { forceRefresh: true });
      if (controller.signal.aborted) return;
      if (!subResult.ok) {
        setModalMessage(subResult.error);
        return;
      }
      const res = await fetch("/api/alerts/update-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: activeToken, subscription: subResult.subscription }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      const result = await res.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!res.ok || !result?.ok) {
        setModalMessage(result?.error || "Could not update your browser subscription. Try again.");
        return;
      }
      set("accessDelivery", "Delivery address: Browser push · " + result.maskedEndpoint);
      el("accessDelivery").hidden = false;
      el("reconnectPush").hidden = true;
      setModalMessage("Browser alerts reconnected (" + result.maskedEndpoint + ").", "confirmed");
    } catch {
      if (!controller.signal.aborted) setModalMessage("Could not update your browser subscription. Try again.");
    } finally {
      if (!controller.signal.aborted) el("reconnectPush").disabled = false;
    }
  };
  async function check(attempt = 0) {
    el("retry").hidden = true;
    setModalMessage("Checking your plan…", "pending");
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
      activeToken = result.token;
      const url = new URL("/checkout/success", location.origin);
      url.searchParams.set("token", result.token);
      set("title", "Access confirmed");
      el("accessModeNote").hidden = result.mode !== "test";
      set(
        "planStatus",
        result.plan === "season_pass"
          ? "Your winter pass is active through 30 April 2027."
          : "Your monthly plan is active.",
      );
      if (result.maskedEndpoint) {
        set("accessDelivery", "Delivery address: Browser push · " + result.maskedEndpoint);
        el("accessDelivery").hidden = false;
      } else {
        el("accessDelivery").hidden = true;
      }
      el("reconnectPush").hidden = !result.pushGone;
      el("sendTest").disabled = false;
      el("magic").href = url.href;
      el("accessUrl").value = url.href;
      el("accessUrl").onclick = () => el("accessUrl").select();
      el("confirmed").hidden = false;
      if (result.pushGone) {
        setModalMessage("This browser subscription expired. Re-enable browser alerts to resume delivery.");
      } else {
        setModalMessage(
          result.maskedEndpoint ? "Browser alerts are active for " + result.maskedEndpoint + "." : "",
          "confirmed",
        );
      }
      return;
    }
    if (result.status === "pending") {
      set("title", "Awaiting payment confirmation");
      setModalMessage("Keep this page to check again. You do not need to pay again.", "pending");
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
      setModalMessage("Check your link or contact support@clearsky-aurora.uk.");
    }
    el("retry").hidden = false;
  }
  el("retry").onclick = () => check();
  void check();
}
checkoutReturn();
const snapshot = el("snapshot");
void refresh(snapshot && JSON.parse(snapshot.textContent));
async function loadMap() {
  try {
    const { setup } = await import("./map.js");
    render = await setup((pin) => {
      if (!state.replay && pin.lat === best?.pin?.lat && pin.lon === best.pin.lon) chooseSpell();
      else select(pin);
    });
    el("stage").inert = false;
    scrub(!el("details").hidden);
  } catch {
    el("loadError").hidden = false;
  }
}
setInterval(refresh, 300000);
function updateClock() {
  if (!state.data) return;
  if (Date.now() >= start() + H) updateForecast(state.data);
  else showStatus();
}
setInterval(updateClock, 60000);
