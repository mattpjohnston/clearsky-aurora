import { locations } from "./locations.js";

export const H = 3600000;
const rad = Math.PI / 180;
function sun(lat, lon, date) {
  const d = date / 86400000 - 10957.5;
  const anomaly = rad * (357.529 + 0.98560028 * d);
  const ecliptic = rad * (280.459 + 0.98564736 * d + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly));
  const dec = Math.asin(0.39778 * Math.sin(ecliptic));
  const angle = rad * (280.16 + 360.9856235 * d + lon) - Math.atan2(0.91748 * Math.sin(ecliptic), Math.cos(ecliptic));
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(angle)) / rad;
}
export function darkWindow(pin, start) {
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
  const hour = new Date(start).getUTCHours();
  const hours = (hour < 7 ? 12 : 36) - hour;
  return { hours, noon: (Math.floor(start / H) + hours - 24) * H };
}
export function tonight(data, pin, start, hours = 24, from = start) {
  let best, clear, clearest;
  for (let h = 0; h <= hours; h++) {
    const row = read(data, pin.lat, pin.lon, h, false);
    if (row.time < Math.max(from, start, data.start) || row.time >= start + hours * H || row.dark < 1) continue;
    if (!best || row.visible > best.visible) best = row;
    if (!clearHour(row)) continue;
    if (!clear || row.visible > clear.visible) clear = row;
    if (!clearest || row.cloud < clearest.cloud) clearest = row;
  }
  return { best, clear, clearest };
}

// Treat probabilities that display as 0% consistently with the reading.
export function verdict(row) {
  if (!row || row.dark < 1) return "No full darkness";
  if (!clearHour(row)) return "Cloud blocked";
  if (Math.round(row.aurora) === 0) return "Clear skies, no aurora expected";
  return "Aurora possible";
}
export const ukPlaces = locations.filter((place) => place.region === "UK");

export function ukPeak(data) {
  return Math.round(Math.max(...ukPlaces.map((place) => read(data, place.lat, place.lon, 0, false).aurora)));
}

export function outlook(data, places, hours = 48, from = data.start) {
  let darkest, clear, pin, clearest, clearestPin;
  for (const place of places) {
    const candidate = tonight(data, place, data.start, hours, from);
    darkest ??= candidate.best;
    const spell = candidate.clearest;
    if (
      spell &&
      (!clearest || spell.cloud < clearest.cloud || (spell.cloud === clearest.cloud && spell.time < clearest.time))
    ) {
      clearest = spell;
      clearestPin = place;
    }
    const row = candidate.clear;
    if (row && (!clear || row.visible > clear.visible || (row.visible === clear.visible && row.time < clear.time))) {
      clear = row;
      pin = place;
    }
  }
  if (!clear) return { label: darkest ? "Cloud all night" : "No full darkness" };
  const possible = Math.round(clear.aurora) > 0;
  return { label: verdict(clear), pin, clear, possible, clearest, clearestPin };
}
export function ukOutlook(data) {
  const { hours, noon } = nightPeriod(data.start);
  const result = outlook(data, ukPlaces, hours, noon);
  const peak = ukPeak(data);
  const label =
    peak === 0
      ? "No aurora expected in the UK"
      : result.possible
        ? "Aurora possible in the UK"
        : result.clearest
          ? "No aurora expected under clear UK skies"
          : result.label;
  const location = result.clearestPin ?? ukPlaces[0];
  const current = read(data, location.lat, location.lon, 0, false);
  const summary = `Tonight’s UK aurora map shows a peak chance of ${peak}% and ${Math.round(current.cloud)}% cloud opacity over ${location.name} now.`;
  return { ...result, label, peak, summary, location };
}

export function activity(kp) {
  return kp >= 5 ? "Storm" : kp >= 4 ? "Active" : kp >= 3 ? "Unsettled" : "Quiet";
}
export function freshness(data, now, windTime = Infinity) {
  const solar = Math.min(Date.parse(data.observed), data.kpObserved ?? NaN, windTime);
  const feeds = [
    ["NOAA", solar, 60],
    ["MET Norway", data.metUpdated, 180],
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
  const late = feeds.filter((feed) => feed.age >= feed.limit);
  const oldest = Math.max(...feeds.map((feed) => feed.age));
  if (late.length > 1 || (late.length && late[0].age < oldest))
    return { stale: true, label: "Stale " + late.map((feed) => feed.name + " " + ageText(feed.age)).join(", ") };
  if (late.length || data.mode === "stale") {
    const age = Number.isFinite(oldest) ? "oldest reading " + ageText(oldest) : "age unknown";
    return { stale: true, label: "Stale " + (late[0]?.name ?? "data") + ", " + age };
  }
  return { stale: false, label: "Updated " + ageText(oldest) };
}
