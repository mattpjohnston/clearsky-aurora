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
export function read(data, lat, lon, h, replay) {
  const time = data.start + h * H;
  if (replay && data.history) return read(data.history[time], lat, lon, 0, false);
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
  let total = 0,
    sum = 0;
  for (const place of data.places) {
    const w = 1 / (0.0001 + (lat - place.lat) ** 2 + ((lon - place.lon) * 0.5) ** 2) ** 1.5;
    total += w;
    sum += w * (replay ? 45 + 40 * Math.cos(h * 0.36 + place.lat + place.lon) : place.cloud[h]);
  }
  const cloud = sum / total;
  return { aurora, cloud, moon, dark, time, visible: aurora * (1 - cloud / 100) * dark };
}
export function tonight(data, pin, start) {
  let best, clear;
  for (let h = 0; h <= 24; h++) {
    const row = read(data, pin.lat, pin.lon, h, false);
    if (row.time < Math.max(start, data.start) || row.time >= start + 24 * H || row.dark < 1) continue;
    if (!best || row.visible > best.visible) best = row;
    if (row.cloud <= 25 && (!clear || row.visible > clear.visible)) clear = row;
  }
  return { best, clear };
}
