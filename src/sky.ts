const places: [string, number, number][] = [
  ["Cairngorms", 57.07, -3.66],
  ["Shetland", 60.32, -1.25],
  ["Orkney", 59, -3.1],
  ["Galloway Forest", 55.1, -4.48],
  ["Northumberland", 55.3, -2.29],
  ["Lake District", 54.5, -3.1],
  ["Snowdonia", 53.07, -4.08],
  ["Brecon Beacons", 51.88, -3.44],
  ["Donegal", 54.97, -8.2],
  ["Reykjavík", 64.15, -21.94],
  ["Tromsø", 69.65, 18.96],
  ["Abisko", 68.35, 18.83],
  ["Faroe Islands", 62, -6.8],
  ["Bergen", 60.39, 5.32],
  ["Trondheim", 63.43, 10.4],
  ["Oslo", 59.91, 10.75],
  ["Stockholm", 59.33, 18.07],
  ["London", 51.51, -0.13],
  ["Dublin", 53.35, -6.26],
  ["Cornwall", 50.4, -4.9],
  ["Akureyri", 65.68, -18.1],
  ["Inverness", 57.48, -4.22],
  ["Lewis", 58.2, -6.6],
  ["Belfast", 54.6, -5.93],
];
const hour = 3600000;
const agent = "ClearSkyAurora/1.0 (+https://clearsky-aurora.matthewjohnston89.workers.dev)";
async function read(url: string, ttl: number, signal: AbortSignal) {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const hit = await cache?.match(url);
  if (hit) return hit.json<unknown>();
  const res = await fetch(url, { headers: { "User-Agent": agent }, signal });
  if (!res.ok) throw Error();
  const data = await res.json<unknown>();
  await cache
    ?.put(url, Response.json(data, { headers: { "Cache-Control": "public, max-age=" + ttl } }))
    .catch(() => {});
  return data;
}
function percent(n: unknown): n is number {
  return typeof n === "number" && n >= 0 && n <= 100;
}
function fresh(date: string, now: number, limit: number) {
  const age = now - Date.parse(date);
  return age >= -600000 && age < limit;
}
async function noaa(now: number, signal: AbortSignal) {
  const root = "https://services.swpc.noaa.gov/json/";
  const [map, list] = (await Promise.all(
    ["ovation_aurora_latest", "planetary_k_index_1m"].map((name) => read(root + name + ".json", 300, signal)),
  )) as [{ "Observation Time": string; coordinates: number[][] }, { estimated_kp: number; time_tag: string }[]];
  const latest = list.at(-1);
  if (
    !latest ||
    !fresh(latest.time_tag, now, 2 * hour) ||
    !fresh(map["Observation Time"], now, 2 * hour) ||
    !percent(latest.estimated_kp) ||
    latest.estimated_kp > 9
  )
    throw Error();
  const field = Array<number>(81 * 39).fill(-1);
  for (const [x, y, p] of map.coordinates) {
    if (x === undefined || y === undefined || !percent(p)) continue;
    const lon = x > 180 ? x - 360 : x;
    if (lon >= -35 && lon <= 45 && y >= 40 && y <= 78) field[(y - 40) * 81 + lon + 35] = p;
  }
  if (field.includes(-1)) throw Error();
  return { field, kp: latest.estimated_kp, observed: map["Observation Time"] };
}
async function clouds(lat: number, lon: number, start: number, signal: AbortSignal) {
  const data = (await read(
    "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=" + lat + "&lon=" + lon,
    3600,
    signal,
  )) as {
    properties: { timeseries: { time: string; data: { instant: { details: { cloud_area_fraction: number } } } }[] };
  };
  const series = new Map(
    data.properties.timeseries.map((row) => [Date.parse(row.time), row.data.instant.details.cloud_area_fraction]),
  );
  return Array.from({ length: 49 }, (_, i) => {
    const p = series.get(start + i * hour);
    if (!percent(p)) throw Error();
    return Math.round(p);
  });
}
const lattice = places.slice();
for (let i = 0; i < 96; i++) {
  const lat = 49 + 3 * Math.floor(i / 12),
    lon = -23 + 5 * (i % 12);
  lattice.push([lat + "° " + lon + "°", lat, lon]);
}
export async function grid(demo = false, scheduled = false, previous?: Snapshot) {
  const now = Date.now(),
    start = Math.floor(now / hour) * hour;
  const signal = AbortSignal.timeout(scheduled ? 60000 : 4500);
  const space = demo ? null : noaa(now, signal).catch(() => null);
  const sites = scheduled ? lattice : places;
  const samples = [];
  for (let i = 0; i < sites.length; i += 6) {
    const batch = sites.slice(i, i + 6);
    samples.push(
      ...(await Promise.all(
        batch.map(async ([name, lat, lon], j) => {
          const prior = previous?.start === start ? previous.places[i + j] : null;
          const cloud =
            prior?.lat === lat && prior.lon === lon
              ? prior.cloud
              : demo || signal.aborted
                ? null
                : await clouds(lat, lon, start, signal).catch(() => null);
          return { name, lat, lon, cloud };
        }),
      )),
    );
  }
  const solar = await space;
  const live = solar && samples.slice(0, places.length).every((s) => s.cloud);
  return {
    start,
    mode: live ? "live" : "demo",
    kp: live ? solar.kp : 5.33,
    observed: live ? solar.observed : null,
    field: live ? solar.field : null,
    places: samples
      .filter((s, i) => i < places.length || s.cloud)
      .map(({ name, lat, lon, cloud }, i) => ({
        name,
        lat,
        lon,
        cloud:
          live && cloud
            ? cloud
            : Array.from({ length: 49 }, (_, h) => Math.round(10 + 76 * Math.sin(i * 1.3 + h * 0.21 - 0.6) ** 2)),
      })),
  };
}

type Snapshot = {
  start: number;
  places: { name: string; lat: number; lon: number; cloud: number[] }[];
  kp: number;
  observed: string | null;
  field: number[] | null;
  mode: string;
};
export async function latest(bucket?: R2Bucket) {
  const obj = await bucket?.get("latest.json");
  if (obj && Date.now() - obj.uploaded.getTime() < 10 * 60000) {
    const data = await obj.json<Snapshot>();
    if (data.start === Math.floor(Date.now() / hour) * hour) return data;
  }
  return undefined;
}
type History = Record<number, Snapshot>;
export async function archive(bucket: R2Bucket) {
  const earlier = await bucket.get("latest.json");
  const previous = await earlier?.json<Snapshot>();
  const data = await grid(false, true, previous);
  if (data.mode !== "live") return;
  if (previous?.start !== data.start || previous.places.length !== lattice.length) {
    const file = await bucket.get("history.json");
    const history = (await file?.json<History>()) ?? {};
    for (const key of Object.keys(history)) if (Number(key) < data.start - 72 * hour) delete history[Number(key)];
    history[data.start] = { ...data, places: data.places.map((p) => ({ ...p, cloud: p.cloud.slice(0, 1) })) };
    await bucket.put("history.json", JSON.stringify(history));
  }
  await bucket.put("latest.json", JSON.stringify(data));
}
