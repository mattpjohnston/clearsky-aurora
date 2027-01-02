import { locations } from "./locations.js";

export const H = 3600000;
const isoHour = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;
export const isIsoHour = (value) => isoHour.test((value ?? "").trim());
export const formatHour = (time, iso) => (iso ? new Date(time).toISOString() : String(time));
const uk = { timeZone: "Europe/London" };
const day = new Intl.DateTimeFormat("en-GB", { ...uk, day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat("en-GB", { ...uk, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
// Some browsers format the UK abbreviations as GMT+0 and GMT+1.
const summer = (t) => Number(clock.format(t).slice(0, 2)) !== new Date(t).getUTCHours();
export const date = (t) => day.format(t);
export const time = (t) => clock.format(t) + (summer(t) ? " BST" : " GMT");
export const stamp = (t) => date(t) + " " + time(t);
const rad = Math.PI / 180;
export function sun(lat, lon, date) {
  const d = date / 86400000 - 10957.5;
  const anomaly = rad * (357.529 + 0.98560028 * d);
  const ecliptic = rad * (280.459 + 0.98564736 * d + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly));
  const dec = Math.asin(0.39778 * Math.sin(ecliptic));
  const angle = rad * (280.16 + 360.9856235 * d + lon) - Math.atan2(0.91748 * Math.sin(ecliptic), Math.cos(ecliptic));
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(angle)) / rad;
}
function darkWindow(pin, start) {
  let from, to;
  for (let t = start; t <= start + 24 * H; t += H / 12) {
    if (sun(pin.lat, pin.lon, t) <= -18) {
      from ??= t;
      to = t;
    } else if (from) break;
  }
  return from ? [from, to] : null;
}
export function effectiveCloud(total, low, mid, high) {
  if (![low, mid, high].every(Number.isFinite)) return total;
  const transmission = (1 - (0.95 * low) / 100) * (1 - (0.65 * mid) / 100) * (1 - (0.25 * high) / 100);
  return Math.max(0, Math.min(100, total ?? 100, (1 - transmission) * 100));
}
export function read(data, lat, lon, h, replay) {
  const time = data.start + h * H;
  if (replay && data.mode !== "demo") {
    const frame = data.history?.[time];
    if (!frame?.field) throw new RangeError("No observation at this time");
    return read(frame, lat, lon, 0, false);
  }
  const elevation = sun(lat, lon, time);
  const dark = Math.min(1, Math.max(0, (-6 - elevation) / 12));
  const moon = 50 - 50 * Math.cos((2 * Math.PI * (time - Date.UTC(2000, 0, 6, 18, 14))) / (29.53059 * 24 * H));
  const model = replay || !data.field;
  const aurora = model
    ? Math.min(
        98,
        Math.max(
          0,
          100 *
            Math.exp(
              -(((lat - 64 - 1.6 * Math.sin(0.19 * lon + h * 0.2)) / (replay ? 5 + 3 * Math.cos(h * 0.32) : 7)) ** 2),
            ) *
            (0.83 + 0.15 * Math.sin(h * 0.74 + lon * 0.06)),
        ),
      )
    : lat < 40 || lat > 78 || lon < -35 || lon > 45
      ? 0
      : (data.field[(Math.round(lat) - 40) * 81 + Math.round(lon) + 35] ?? 0);
  let low = 0,
    mid = 0,
    high = 0,
    total = 0,
    sum = 0;
  for (const place of data.places) {
    const w = 1 / (0.0001 + (lat - place.lat) ** 2 + ((lon - place.lon) * 0.5) ** 2) ** 1.5;
    total += w;
    low += w * place.cloudLow?.[h];
    mid += w * place.cloudMid?.[h];
    high += w * place.cloudHigh?.[h];
    sum += w * (replay ? 45 + 40 * Math.cos(h * 0.36 + place.lat + place.lon) : place.cloud[h]);
  }
  low /= total;
  mid /= total;
  high /= total;
  const cloud = effectiveCloud(sum / total, low, mid, high);
  return { aurora, cloud, low, mid, high, moon, dark, time, visible: aurora * (1 - cloud / 100) * dark };
}
export function clearHour(row) {
  return row.dark === 1 && row.cloud <= 25;
}
export function nightPeriod(start) {
  // The evening runs from local noon to local noon, including both hours when clocks go back.
  const offset = (t) => (summer(t) ? H : 0);
  const local = start + offset(start);
  const midday = (Math.floor((local - 7 * H) / (24 * H)) * 24 + 12) * H;
  const end = midday + 24 * H;
  return { hours: (end - offset(end) - start) / H, noon: midday - offset(midday) };
}
export function tonight(data, pin, start, hours = 24, from = start) {
  let best, clear, clearest;
  const end = Math.min(data.start + 49 * H, start + hours * H);
  for (let t = Math.max(from, start, data.start); t < end; t += H) {
    const row = read(data, pin.lat, pin.lon, (t - data.start) / H, false);
    if (row.dark < 1) continue;
    if (!best || row.visible > best.visible) best = row;
    if (!clearHour(row)) continue;
    if (!clear || row.visible > clear.visible) clear = row;
    if (!clearest || row.cloud < clearest.cloud) clearest = row;
  }
  return { best, clear, clearest };
}

// A rounded single-digit chance is too low to recommend a trip.
const possible = (chance) => Math.round(chance) >= 10;
const nonzero = (chance) => Math.round(chance) > 0;
function betterChance(a, b) {
  if (!b) return true;
  if (a.visible !== b.visible) return a.visible > b.visible;
  if (a.aurora !== b.aurora) return a.aurora > b.aurora;
  if (a.cloud !== b.cloud) return a.cloud < b.cloud;
  return a.time < b.time;
}
export function verdict(row) {
  if (!row || row.dark < 1) return "No full darkness";
  if (!clearHour(row)) return "Cloud blocked";
  if (Math.round(row.aurora) === 0) return "Clear skies, no aurora expected";
  return possible(row.aurora) ? "Aurora possible" : "Aurora unlikely";
}
export function linkedPlace(params) {
  const slug = (params.get("spot") ?? params.get("place"))?.toLowerCase();
  return locations.find((p) => p.slug === slug);
}

export function linkedHour(params, start, remaining = 48) {
  const raw = params.get("hour");
  let h = 0;
  if (raw != null) {
    const value = raw.trim();
    if (!value) return null;
    if (isIsoHour(value)) {
      const stamp = Date.parse(value);
      if (!Number.isFinite(stamp)) return null;
      h = (stamp - start) / H;
    } else {
      const hour = Number(value);
      if (!Number.isFinite(hour)) return null;
      h = hour > 48 ? (hour - start) / H : hour;
    }
  }
  return Number.isInteger(h) && h >= 0 && h <= remaining ? h : null;
}

const ukPlaces = locations.filter((place) => place.region === "UK");

export function ukPeak(data) {
  const chances = ukPlaces.map((place) => Math.round(read(data, place.lat, place.lon, 0, false).aurora));
  const peak = Math.max(...chances);
  const names = ukPlaces
    .filter((_, i) => chances[i] === peak)
    .map((p) => p.name)
    .sort();
  const where =
    names.length === ukPlaces.length
      ? "across all " + names.length + " UK locations"
      : "in " + new Intl.ListFormat("en-GB").format(names);
  return { peak, where };
}

export function outlook(data, places, hours = 48, from = data.start, start = data.start) {
  let dark, darkPin, clear, pin, clearAurora, clearAuroraPin, clearest, clearestPin, peakPin;
  let peakAurora = 0;
  for (const place of places) {
    const nowAurora = read(data, place.lat, place.lon, 0, false).aurora;
    if (nonzero(nowAurora) && nowAurora > peakAurora) {
      peakAurora = nowAurora;
      peakPin = place;
    }
    const candidate = tonight(data, place, start, hours, from);
    if (candidate.best && betterChance(candidate.best, dark)) {
      dark = candidate.best;
      darkPin = place;
    }
    const spell = candidate.clearest;
    if (
      spell &&
      (!clearest || spell.cloud < clearest.cloud || (spell.cloud === clearest.cloud && spell.time < clearest.time))
    ) {
      clearest = spell;
      clearestPin = place;
    }
    const row = candidate.clear;
    if (!row) continue;
    if (nonzero(row.aurora) && betterChance(row, clearAurora)) {
      clearAurora = row;
      clearAuroraPin = place;
    }
    if (!possible(row.aurora)) continue;
    if (!clear || row.visible > clear.visible || (row.visible === clear.visible && row.time < clear.time)) {
      clear = row;
      pin = place;
    }
  }
  if (clear)
    return {
      label: verdict(clear),
      pin,
      clear,
      title: "Best chance tonight",
      marker: "best chance at " + time(clear.time),
    };
  if (clearAurora) {
    const alsoClearest = !clearest || clearAurora.cloud <= clearest.cloud;
    return {
      label: verdict(clearAurora),
      pin: clearAuroraPin,
      clear: clearAurora,
      title: alsoClearest ? "Clearest dark spell tonight" : "Best clear spell tonight",
      marker: (alsoClearest ? "clearest at " : "best clear at ") + time(clearAurora.time),
    };
  }
  const hasAurora = Boolean(peakPin || (dark && nonzero(dark.aurora)));
  if (clearest && !hasAurora)
    return {
      label: verdict(clearest),
      pin: clearestPin,
      clear: clearest,
      title: "Clearest dark spell tonight",
      marker: "clearest at " + time(clearest.time),
    };
  const bestPin = hasAurora ? (dark && nonzero(dark.aurora) ? darkPin : peakPin) : undefined;
  if (clearest)
    return {
      label: verdict(clearest),
      bestPin,
      fallback: { pin: clearestPin, clear: clearest, title: "Clearest dark spell tonight" },
    };
  return { label: dark ? "Cloud all night" : "No full darkness", ...(bestPin && { bestPin }) };
}
export function placeOutlook(data, pin, start = data.start) {
  const { hours, noon } = nightPeriod(start);
  const night = darkWindow(pin, noon);
  const { bestPin: _bestPin, fallback: _fallback, ...result } = outlook(data, [pin], hours, noon, start);
  if (night && night[1] < start) result.label = "Full darkness has ended";
  else if (night && result.label === "No full darkness") result.label = "No fully dark hour";
  return { ...result, night, location: pin };
}
export function ukOutlook(data, start = data.start) {
  const { hours, noon } = nightPeriod(start);
  const { bestPin, fallback, ...result } = outlook(data, ukPlaces, hours, noon, start);
  const { peak, where } = ukPeak(data);
  let label = result.label;
  if (peak === 0) label = "No aurora expected in the UK";
  else if (!possible(peak)) label = "Aurora unlikely in the UK";
  else if (result.clear) {
    if (Math.round(result.clear.aurora) === 0) label = "No aurora expected under clear UK skies";
    else label += " in the UK";
  } else if (fallback) {
    label = "No aurora expected under clear UK skies";
  }
  const location = result.pin ?? bestPin ?? ukPlaces[0];
  const valid = Date.parse(data.forecast);
  const when = Number.isFinite(valid) ? " for " + stamp(valid) : "";
  let summary = `UK peak ${peak}% ${where}${when}.`;
  const spell = result.clear ? { pin: location, clear: result.clear, title: result.title } : fallback;
  if (spell) {
    const { aurora, cloud, time: hour } = spell.clear;
    const chance = Math.round(aurora);
    const local = chance === peak ? "" : ` (${chance}% aurora)`;
    summary += ` ${spell.title} in ${spell.pin.name}${local} at ${stamp(hour)} with ${Math.round(cloud)}% cloud.`;
  } else if (!possible(peak)) summary += " " + result.label + ".";
  return { ...result, label, peak, summary, location, night: darkWindow(location, noon) };
}

export function activity(kp) {
  return kp >= 5 ? "Storm" : kp >= 4 ? "Active" : kp >= 3 ? "Unsettled" : "Quiet";
}
export function cloudUpdates(data, pin) {
  const local = data.places.find((p) => p.lat === pin.lat && p.lon === pin.lon)?.updated;
  const times = data.places.map((p) => p.updated).filter(Number.isFinite);
  return { local, newest: times.length ? Math.max(...times) : undefined };
}
export function freshness(data, now, windTime = Infinity) {
  const solar = Math.min(Date.parse(data.observed), data.kpObserved ?? NaN, windTime);
  const feeds = [
    ["NOAA", solar, 60],
    ["MET Norway", data.metUpdated, 360],
  ].map(([name, stamp, limit]) => ({
    name,
    limit,
    age: Number.isFinite(stamp) ? Math.max(0, Math.floor((now - stamp) / 60000)) : Infinity,
  }));
  const ageText = (minutes) => {
    if (!Number.isFinite(minutes)) return "age unknown";
    if (minutes < 1) return "just now";
    return (minutes < 60 ? minutes + "m" : Math.round(minutes / 60) + "h") + " ago";
  };
  const late = feeds.some((feed) => feed.age >= feed.limit);
  const label =
    "Oldest inputs · " +
    feeds.map(({ name, age, limit }) => (age >= limit ? "Stale " : "") + name + " " + ageText(age)).join(" · ");
  if (!late && data.mode === "stale") return { stale: true, label: "Stale data · " + label };
  return { stale: late, label };
}
