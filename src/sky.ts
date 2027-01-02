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
const minute = 60000;
const hour = 60 * minute;
const bucketSpan = 15 * minute;
const historySpan = 72 * hour;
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
  const age = now - utc(date);
  return age >= -600000 && age < limit;
}
function utc(value: string) {
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z");
}
const noaaBase = "https://services.swpc.noaa.gov/";
async function magneticField(now: number, signal: AbortSignal) {
  for (const path of ["json/rtsw/rtsw_mag_1m.json", "products/solar-wind/mag-1-day.json"]) {
    const rows = await read(noaaBase + path, 60, signal).catch(() => null);
    if (!Array.isArray(rows)) continue;
    const column = Array.isArray(rows[0]) ? rows[0].indexOf("bz_gsm") : -1;
    let latest = null;
    for (const row of rows) {
      if (!row || row.active === false || row.overall_quality > 0) continue;
      const value = Array.isArray(row) ? row[column] : row.bz_gsm;
      const time = Array.isArray(row) ? row[0] : row.time_tag;
      if (typeof time !== "string" || !(typeof value === "number" || (typeof value === "string" && value.trim())))
        continue;
      const observed = utc(time);
      const bz = Number(value);
      if (
        Number.isFinite(bz) &&
        Math.abs(bz) < 1000 &&
        observed <= now &&
        observed > now - 15 * minute &&
        (!latest || observed > latest.observed)
      ) {
        latest = { bz, observed, source: typeof row.source === "string" ? row.source : null };
      }
    }
    if (latest) return latest;
  }
  return null;
}
async function plasma(now: number, signal: AbortSignal) {
  const rows = await read(noaaBase + "json/rtsw/rtsw_wind_1m.json", 60, signal).catch(() => null);
  if (!Array.isArray(rows)) return null;
  let latest = null;
  for (const row of rows) {
    if (!row || typeof row.time_tag !== "string") continue;
    const { proton_speed: speed, proton_density: density } = row;
    const observed = utc(row.time_tag);
    if (
      !(observed <= now && observed > now - 30 * minute) ||
      !Number.isFinite(speed) ||
      speed <= 0 ||
      !Number.isFinite(density) ||
      density <= 0
    )
      continue;
    const active = row.active !== false;
    if (!latest || (active && !latest.active) || (active === latest.active && observed > latest.observed)) {
      latest = { speed, density, observed, active, source: typeof row.source === "string" ? row.source : null };
    }
  }
  return latest;
}
export async function solarWind() {
  const now = Date.now();
  const signal = AbortSignal.timeout(3200);
  const [mag, wind] = await Promise.all([magneticField(now, signal), plasma(now, signal)]);
  return {
    bz: mag?.bz ?? null,
    observed: mag?.observed ?? null,
    bzSource: mag?.source ?? null,
    speed: wind?.speed ?? null,
    density: wind?.density ?? null,
    windObserved: wind?.observed ?? null,
    source: wind ? wind.source : (mag?.source ?? null),
  };
}
async function noaa(now: number, signal: AbortSignal) {
  const root = noaaBase + "json/";
  const [map, list] = (await Promise.all(
    ["ovation_aurora_latest", "planetary_k_index_1m"].map((name) => read(root + name + ".json", 300, signal)),
  )) as [
    { "Observation Time": string; "Forecast Time"?: string; coordinates: number[][] },
    { estimated_kp: number; time_tag: string }[],
  ];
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
  const valid = utc(map["Forecast Time"] ?? "");
  return {
    field,
    kp: latest.estimated_kp,
    observed: map["Observation Time"],
    forecast: Number.isFinite(valid) ? new Date(valid).toISOString() : null,
    kpObserved: utc(latest.time_tag),
  };
}
type CloudLayers = {
  cloudLow?: number[];
  cloudMid?: number[];
  cloudHigh?: number[];
};
const cloudFields = {
  cloud: "cloud_area_fraction",
  cloudLow: "cloud_area_fraction_low",
  cloudMid: "cloud_area_fraction_medium",
  cloudHigh: "cloud_area_fraction_high",
} as const;
type CloudDetails = Partial<Record<(typeof cloudFields)[keyof typeof cloudFields], number>>;

async function clouds(lat: number, lon: number, start: number, signal: AbortSignal) {
  const data = (await read(
    "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=" + lat + "&lon=" + lon,
    3600,
    signal,
  )) as {
    properties: {
      meta?: { updated_at?: string };
      timeseries: { time: string; data: { instant: { details: CloudDetails } } }[];
    };
  };
  const series = new Map(data.properties.timeseries.map((row) => [Date.parse(row.time), row.data.instant.details]));
  const hours = Array.from({ length: 49 }, (_, i) => series.get(start + i * hour));
  function rounded(key: (typeof cloudFields)[keyof typeof cloudFields]) {
    const values = hours.map((details) => details?.[key]);
    return values.every(percent) ? values.map(Math.round) : undefined;
  }
  const cloud = rounded(cloudFields.cloud);
  if (!cloud) throw Error();
  const cloudLow = rounded(cloudFields.cloudLow);
  const cloudMid = rounded(cloudFields.cloudMid);
  const cloudHigh = rounded(cloudFields.cloudHigh);
  const updated = Date.parse(data.properties.meta?.updated_at ?? "");
  return {
    cloud,
    updated: Number.isFinite(updated) ? updated : null,
    ...(cloudLow && { cloudLow }),
    ...(cloudMid && { cloudMid }),
    ...(cloudHigh && { cloudHigh }),
  };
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
          const sample =
            prior?.lat === lat && prior.lon === lon
              ? prior
              : demo || signal.aborted
                ? null
                : await clouds(lat, lon, start, signal).catch(() => null);
          return { name, lat, lon, sample };
        }),
      )),
    );
  }
  const solar = await space;
  const live = solar && samples.slice(0, places.length).every((s) => s.sample?.cloud);
  const updates = samples.filter((s) => s.sample?.cloud).map((s) => s.sample?.updated ?? NaN);
  const oldest = Math.min(...updates);
  return {
    start,
    kpObserved: live ? solar.kpObserved : null,
    metUpdated: live && Number.isFinite(oldest) ? oldest : null,
    mode: live ? "live" : "demo",
    kp: live ? solar.kp : 5.33,
    observed: live ? solar.observed : null,
    forecast: live ? solar.forecast : null,
    field: live ? solar.field : null,
    places: samples
      .filter((s, i) => i < places.length || s.sample)
      .map(({ name, lat, lon, sample }, i) =>
        live && sample
          ? { ...sample, name, lat, lon }
          : {
              name,
              lat,
              lon,
              updated: null,
              cloud: Array.from({ length: 49 }, (_, h) =>
                Math.round(10 + 76 * Math.sin(i * 1.3 + h * 0.21 - 0.6) ** 2),
              ),
            },
      ),
  };
}
export type Snapshot = {
  windObserved?: number | null;
  source?: string | null;
  start: number;
  mode: string;
  observed: string | null;
  forecast?: string | null;
  kp: number;
  field: number[] | null;
  kpObserved?: number | null;
  metUpdated?: number | null;
  places: (CloudLayers & { name: string; lat: number; lon: number; updated: number | null; cloud: number[] })[];
};
export async function latest(bucket?: R2Bucket) {
  const obj = await bucket?.get("latest.json");
  if (obj && Date.now() - obj.uploaded.getTime() < 10 * 60000) {
    const data = await obj.json<Snapshot>();
    if (data.start === Math.floor(Date.now() / hour) * hour) return data;
  }
  return undefined;
}
type History = Record<
  number,
  Snapshot & Partial<Omit<Awaited<ReturnType<typeof solarWind>>, "observed"> & { bzObserved: number | null }>
>;
export async function archive(bucket: R2Bucket): Promise<Snapshot | undefined> {
  const now = Date.now();
  const key = Math.floor(now / bucketSpan) * bucketSpan;
  const earlier = await bucket.get("latest.json");
  const previous = await earlier?.json<Snapshot>();
  const [data, wind] = await Promise.all([grid(false, true, previous), solarWind()]);
  if (data.mode !== "live") return undefined;
  const { observed: bzObserved, ...solar } = wind;
  const snapshot = { ...data, ...solar, bzObserved };

  const archived = earlier?.customMetadata?.["archivedBucket"];
  if (archived !== String(key)) {
    const file = await bucket.get("history.json");
    const history = (await file?.json<History>()) ?? {};
    for (const stamp of Object.keys(history)) {
      if (Number(stamp) < now - historySpan) delete history[Number(stamp)];
    }
    history[key] ??= {
      ...snapshot,
      start: key,
      places: data.places.map(({ cloud, cloudLow, cloudMid, cloudHigh, ...place }) => ({
        ...place,
        cloud: cloud.slice(0, 1),
        ...(cloudLow && { cloudLow: cloudLow.slice(0, 1) }),
        ...(cloudMid && { cloudMid: cloudMid.slice(0, 1) }),
        ...(cloudHigh && { cloudHigh: cloudHigh.slice(0, 1) }),
      })),
    };
    const ordered = Object.entries(history).sort(([a], [b]) => Number(a) - Number(b));
    await bucket.put("history.json", JSON.stringify(Object.fromEntries(ordered)));
  }
  await bucket.put("latest.json", JSON.stringify(snapshot), { customMetadata: { archivedBucket: String(key) } });
  return snapshot;
}
