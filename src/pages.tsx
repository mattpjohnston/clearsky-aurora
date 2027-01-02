import { html, raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { Snapshot } from "./sky";
import { locations, type Location } from "./web/locations.js";
import {
  activity,
  clearHour,
  freshness,
  H,
  nightPeriod,
  placeOutlook,
  date,
  time,
  stamp,
  read,
  cloudUpdates,
  formatHour,
  isIsoHour,
  linkedPlace,
  linkedHour,
  ukOutlook,
  verdict,
} from "./web/sky.js";
import mapBody from "./web/index.html?raw";
import css from "./web/style.css?raw";
import monoLicense from "./web/paper-mono-LICENSE.txt?raw";
import sansLicense from "./web/instrument-sans-LICENSE.txt?raw";

export const stylesheet = css + "\n/* " + monoLicense + "\n" + sansLicense + " */";
const origin = "https://clearsky-aurora.matthewjohnston89.workers.dev";
const hub = "/aurora-tonight-uk";
const brand = "ClearSky Aurora";
const paths = new Map(locations.map((place) => ["/tonight/" + place.slug, place]));
const crawlers = [
  "Googlebot",
  "Bingbot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "GPTBot",
  "ClaudeBot",
  "Google-Extended",
  "*",
];
const robots =
  crawlers.map((bot) => "User-agent: " + bot + "\nAllow: /\n").join("\n") + "\nSitemap: " + origin + "/sitemap.xml\n";
const ovation = "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json";
const kpFeed = "https://services.swpc.noaa.gov/json/planetary_k_index_1m.json";
const windFeed = "https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json";
const imageAlt = "Green aurora over snowy hills. Find tonight’s clear-sky aurora window.";
const met = "https://api.met.no/weatherapi/locationforecast/2.0/documentation";
const index = `# ClearSky Aurora
> Compare aurora probability, cloud and darkness. Check the mode field in /api/live or /api/grid. In live mode the readings come from NOAA and MET Norway. Only demo mode uses simulated readings.

- [Live map](${origin}/)
- [UK outlook and local reports](${origin}${hub})
- [Edinburgh report](${origin}/tonight/edinburgh)
- [Public pages](${origin}/sitemap.xml)
- [Latest readings](${origin}/api/live)
- [Aurora and cloud grid](${origin}/api/grid)
- [Magnetic field and solar wind](${origin}/api/bz)
- [NOAA SWPC OVATION](${ovation})
- [NOAA Kp index](${kpFeed})
- [NOAA SOLAR1 solar wind](${windFeed})
- [MET Norway Locationforecast](${met})
`;

function Layout({
  path,
  title,
  description,
  dataset,
  children,
}: {
  path: string | null;
  title: string;
  description: string;
  dataset?: NonNullable<ReturnType<typeof report>>["dataset"] | undefined;
  children: Child;
}) {
  const url = origin + (path ?? "");
  const image = origin + "/og.png";
  const map = path === "/";
  const crumbs = [{ name: brand, item: origin + "/" }];
  if (!map) crumbs.push({ name: "UK outlook", item: origin + hub });
  if (path !== hub && !map) crumbs.push({ name: title, item: url });
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": origin + "/#organization", name: brand, url: origin + "/" },
      {
        "@type": "WebSite",
        "@id": origin + "/#site",
        name: brand,
        url: origin + "/",
        publisher: { "@id": origin + "/#organization" },
      },
      {
        "@type": "WebPage",
        name: title,
        url,
        description,
        dateModified: dataset?.dateModified,
        isPartOf: { "@id": origin + "/#site" },
        breadcrumb: { "@id": url + "#trail" },
        mainEntity: { "@id": url + "#content" },
      },
      {
        "@type": map ? "SoftwareApplication" : "Dataset",
        "@id": url + "#content",
        name: title,
        url,
        description,
        ...dataset,
      },
      {
        "@type": "BreadcrumbList",
        "@id": url + "#trail",
        itemListElement: crumbs.map((crumb, i) => ({ "@type": "ListItem", position: i + 1, ...crumb })),
      },
    ],
  };
  return (
    <html lang="en-GB">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
        <title>{title}</title>
        <meta name="description" content={description} />
        {path ? <link rel="canonical" href={url} /> : <meta name="robots" content="noindex" />}
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        {path && <meta property="og:url" content={url} />}
        <meta property="og:image" content={image} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:type" content="image/png" />
        <meta property="og:image:alt" content={imageAlt} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={image} />
        <meta name="twitter:image:alt" content={imageAlt} />
        <meta name="theme-color" content="#101215" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        {["instrument-sans", "paper-mono"].map((face) => (
          <link rel="preload" as="font" type="font/woff2" href={"/fonts/" + face + ".woff2"} crossorigin="anonymous" />
        ))}
        {map ? <style>{raw(stylesheet)}</style> : <link rel="stylesheet" href="/style.css" />}
        {path && <script type="application/ld+json">{raw(JSON.stringify(graph).replaceAll("<", "\\u003c"))}</script>}
        {map ? (
          <script type="module" src="/app.js" fetchpriority="low"></script>
        ) : (
          <link rel="stylesheet" href="/report.css" />
        )}
      </head>
      <body class={map ? "map" : "report"}>{children}</body>
    </html>
  );
}
function Brand() {
  return (
    <>
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <path
          d="M3 32 14 10 11 29 25 4 19 32 36 9 30 31 44 17"
          fill="none"
          stroke="currentColor"
          stroke-width="4"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      </svg>
      {brand}
    </>
  );
}
const [beforeOutlook, afterOutlook] = mapBody.split("<!-- outlook -->");
function home(data: Snapshot | undefined, place: Location | undefined, params: URLSearchParams) {
  const best = data && ukOutlook(data);
  const pin = place ?? best?.location;
  const parsedHour = linkedHour(params, data?.start ?? Math.floor(Date.now() / H) * H);
  const selectedHour = parsedHour != null && (params.get("hour") ?? "").trim() !== "";
  const hour = parsedHour ?? 0;
  const row = data && pin && read(data, pin.lat, pin.lon, hour, false);
  const isoHour = isIsoHour(params.get("hour"));
  const local = data && place && placeOutlook(data, place);
  const status = data && freshness(data, Date.now(), data.windObserved ?? Infinity);
  const kp = data && Number(data.kp.toFixed(1));
  const summary =
    best?.summary ?? "Compare aurora probability, cloud opacity and darkness across the UK and northern Europe.";
  const description = place
    ? local && row
      ? `${place.name}. ${local.label}. ${pct(row.aurora)} aurora. At ${stamp(row.time)}, cloud opacity is ${pct(row.cloud)} and moon illumination is ${pct(row.moon)}.`
      : `${place.name}. Live readings are unavailable. Open the local report for updates.`
    : best
      ? best.label + ". " + summary
      : summary;
  return html`<!doctype html>${(
      <Layout path="/" title={"UK aurora map and tonight’s sky conditions | " + brand} description={description}>
        <header>
          <h1 class="brand">
            <Brand />
          </h1>
          <button inert id="locate" data-icon="target">
            <span>Find a place</span>
          </button>
          <button inert id="alerts" data-icon="bell">
            Alerts
          </button>
        </header>
        {raw(beforeOutlook)}
        <section id="panel">
          <div id="details" hidden={!place}>
            <button inert id="back" data-icon="back" aria-label="Overview">
              <span>Overview</span>
            </button>
            <h2 id="place" tabindex={-1} aria-describedby="county verdict reason night">
              {place?.name}
            </h2>
            <span id="county"></span>
            <span id="coords"></span>
            <strong id="verdict" aria-live="polite">
              {local?.label}
            </strong>
            <p id="reason">
              {row && (
                <>
                  <span>
                    {row.dark < 1 && "Not fully dark at "}
                    {time(row.time)}
                  </span>
                  <span>{pct(row.aurora)} aurora</span>
                  <span>{pct(row.cloud)} cloud</span>
                  <span>{pct(row.moon)} moon</span>
                </>
              )}
            </p>
            <div id="cloudLayers" hidden></div>
            <div id="night">
              {local && (
                <>
                  <span>Full darkness tonight</span>
                  <span>{local.night?.map(time).join(" to ") ?? "None"}</span>
                </>
              )}
            </div>
            <div class="actions">
              <a
                id="localReport"
                href={
                  place &&
                  "/tonight/" + place.slug + (selectedHour && row ? "?hour=" + formatHour(row.time, isoHour) : "")
                }
                hidden={!place}
              >
                Full report
              </a>
              <button inert id="save" data-icon="pin">
                Save pin
              </button>
              <button inert id="export" data-icon="download">
                Export 4K card
              </button>
            </div>
          </div>
          <div id="overview" hidden={!!place}>
            <h2 id="outlook">{best?.label ?? "Tonight’s UK aurora map"}</h2>
            <p id="summary">{summary}</p>
            <button id="best" inert hidden={!best?.clear}>
              <span id="bestTitle">{best?.title}</span>
              <span>
                <strong id="bestName">{best?.pin?.name}</strong>
                <span id="windowTime">{best?.clear && stamp(best.clear.time)}</span>
              </span>
            </button>
            <div class="metrics">
              <div>
                Kp <b id="kp">{kp == null ? "—" : kp + "/9"}</b>
                <span id="activity">{kp != null && activity(kp)}</span>
              </div>
              <div>
                UK peak aurora{" "}
                <b id="peak" class={best?.peak ? "positive" : ""}>
                  {best ? pct(best.peak) : "—"}
                </b>
              </div>
            </div>
          </div>
          <div id="updates">
            <p id="archive" role="status" hidden></p>
            {!status && <noscript>Live readings are unavailable. Check the UK outlook for updates.</noscript>}
            <p id="status" role="status" class={status?.stale ? "exception" : ""}>
              {status?.label ?? "Loading"}
            </p>
            <button id="retryGrid" hidden>
              Try again
            </button>
            <a href={hub}>UK outlook</a>
            <details id="directory">
              <summary>Places</summary>
              <Links place={undefined} />
            </details>
          </div>
          <p id="loadError" role="alert" hidden>
            Map unavailable. <a href="">Reload the map</a>
          </p>
          <script>
            {raw(`document.querySelector('script[src="/app.js"]').addEventListener('error', () => {
          document.getElementById('loadError').hidden = false;
          document.getElementById('status').hidden = true;
        });`)}
          </script>
        </section>
        <section inert id="timeline" aria-label="Viewing conditions">
          <div id="controls">
            <button id="play" aria-label="Play" data-icon="play"></button>
            <div class="tabs">
              <button id="forecast" aria-pressed="true">
                48h outlook
              </button>
              <button id="replay" aria-pressed="false">
                72h replay
              </button>
            </div>
            <button id="target" data-icon="pin" aria-label="Selected place">
              {pin?.name}
            </button>
            <div class="readings">
              <output id="stamp" for="hour">
                <span>{hour && row ? date(row.time) : "Now"}</span>
                <span>{row ? time(row.time) : "—"}</span>
              </output>
              <div id="legend">
                <span>
                  Aurora <b id="aVal">{row ? pct(row.aurora) : "—"}</b>
                </span>
                <span>
                  Cloud <b id="cVal">{row ? pct(row.cloud) : "—"}</b>
                </span>
                <span>
                  Moon <b id="mVal">{row ? pct(row.moon) : "—"}</b>
                </span>
              </div>
            </div>
          </div>
          <div id="chartKey">
            <p id="chartNote">Assumes steady aurora activity</p>
            <span>Dark</span>
            <span>Clear and dark</span>
          </div>
          <div id="plot">
            <canvas id="graph" aria-hidden="true"></canvas>
            <span id="thumb" aria-hidden="true" hidden></span>
            <input
              id="hour"
              aria-label="Hour"
              aria-describedby="chartNote"
              type="range"
              min="0"
              max="48"
              value={hour}
            />
          </div>
        </section>
        {raw(afterOutlook)}
        {data && (
          <script id="snapshot" type="application/json">
            {raw(JSON.stringify(data).replaceAll("<", "\\u003c"))}
          </script>
        )}
      </Layout>
    )}`;
}
function Links({ place }: { place: Location | undefined }) {
  const distance = (other: Location) =>
    place ? Math.hypot(other.lat - place.lat, (other.lon - place.lon) * Math.cos((place.lat * Math.PI) / 180)) : 0;
  const groups = place ? ["Nearby places"] : ["UK", "Ireland", "Nordics"];
  return (
    <nav aria-label="Local outlooks">
      {groups.map((group) => (
        <section>
          <h2>{group}</h2>
          <div class="places">
            {(place
              ? locations
                  .filter((p) => p !== place)
                  .sort((a, b) => distance(a) - distance(b))
                  .slice(0, 4)
              : locations.filter((p) => p.region === group)
            ).map((p) => (
              <a href={"/tonight/" + p.slug}>{p.name}</a>
            ))}
          </div>
        </section>
      ))}
    </nav>
  );
}
const iso = (t: number) => new Date(t).toISOString();
const fullDate = (t: number) => date(t) + " " + new Date(t).getUTCFullYear();
function sourceStamp(t: number | null | undefined) {
  if (t == null || !Number.isFinite(t)) return "Time unavailable";
  return <time datetime={iso(t)}>{iso(t).slice(0, 19).replace("T", " ")} UTC</time>;
}
function modified(data: Snapshot) {
  const updates = [
    Date.parse(data.observed ?? ""),
    data.kpObserved,
    data.windObserved,
    data.metUpdated,
    ...data.places.map((p) => p.updated),
  ];
  const newest = Math.max(...updates.filter((t): t is number => t != null && Number.isFinite(t)));
  return data.mode === "live" && newest > 0 ? iso(newest) : undefined;
}
function sources(data: Snapshot, pin: Location) {
  const { local, newest } = cloudUpdates(data, pin);
  const valid = Date.parse(data.forecast ?? "");
  const inputs = [
    { name: "NOAA SWPC OVATION", url: ovation, updated: Date.parse(data.observed ?? ""), valid },
    { name: "NOAA Kp index", url: kpFeed, updated: data.kpObserved },
    ...(data.windObserved == null
      ? []
      : [{ name: ("NOAA solar wind " + (data.source ?? "")).trim(), url: windFeed, updated: data.windObserved }]),
    { name: "MET Norway Locationforecast 2.0", url: met, updated: local ?? newest },
  ];
  return {
    valid,
    isBasedOn: inputs.map(({ name, url, updated, valid }) => ({
      "@type": "Dataset",
      name,
      url,
      dateModified: updated != null && Number.isFinite(updated) ? iso(updated) : undefined,
      temporalCoverage: valid != null && Number.isFinite(valid) ? iso(valid) : undefined,
    })),
    body: (
      <section>
        <h2>Sources</h2>
        {inputs.map(({ name, url, updated }) => (
          <p>
            <a href={url}>{name}</a>{" "}
            {url !== met ? (
              <>observed {sourceStamp(updated)}</>
            ) : local != null ? (
              <>
                for {pin.name} updated {sourceStamp(local)}
              </>
            ) : newest != null && data.metUpdated != null && newest !== data.metUpdated ? (
              <>
                updates range from {sourceStamp(data.metUpdated)} to {sourceStamp(newest)}
              </>
            ) : newest != null ? (
              <>updated {sourceStamp(newest)}</>
            ) : (
              <>has no local update time</>
            )}
            {url === ovation && Number.isFinite(valid) && <>. Forecast valid for {sourceStamp(valid)}</>}
          </p>
        ))}
        <p>Oldest MET Norway grid input was updated {sourceStamp(data.metUpdated)}.</p>
        <p>Data from MET Norway (NLOD 2.0 / CC BY 4.0) and NOAA SWPC (Public Domain).</p>
      </section>
    ),
  };
}
const pct = (x: number) => Math.round(x) + "%";
function report(data: Snapshot, place: Location | undefined, name: string | undefined, params: URLSearchParams) {
  if (data.mode !== "live" || !data.field || !data.places.length) return;
  const start = data.start;
  const requestedHour = Boolean(place) && params.has("hour");
  const parsedHour = requestedHour ? linkedHour(params, start) : null;
  const selectedHour = parsedHour != null && (params.get("hour") ?? "").trim() !== "";
  const isoHour = selectedHour && isIsoHour(params.get("hour"));
  const hour = parsedHour ?? 0;
  const tonight = nightPeriod(start);
  const tonightEnd = start + tonight.hours * H;
  const selectedTime = selectedHour ? start + hour * H : null;
  const selectedOutsideTonight = selectedTime != null && (selectedTime < tonight.noon || selectedTime >= tonightEnd);
  let night = { noon: tonight.noon, end: tonightEnd };
  let useSelectedNight = false;
  if (place && selectedTime != null && selectedOutsideTonight) {
    const candidate = nightPeriod(selectedTime);
    const end = selectedTime + candidate.hours * H;
    if (candidate.noon >= start && end <= start + 48 * H) {
      night = { noon: candidate.noon, end };
      useSelectedNight = true;
    }
  }
  const result = place
    ? placeOutlook(data, place, useSelectedNight && selectedTime != null ? selectedTime : start)
    : ukOutlook(data);
  const pin = result.location;
  const now = read(data, pin.lat, pin.lon, hour, false);
  const rows = [];
  for (let h = 0; h <= 48; h++) {
    const t = start + h * H;
    if (t < night.noon || t >= night.end) continue;
    const row = read(data, pin.lat, pin.lon, h, false);
    if (row.dark > 0) rows.push(row);
  }
  const dark = result.night;
  const nightIsTonight = night.noon === tonight.noon;
  const nightScope = nightIsTonight ? "tonight, " + date(night.noon) : "for the night of " + date(night.noon);
  const nightCaption = nightIsTonight
    ? "For tonight, " + date(night.noon) + "."
    : "For the night of " + date(night.noon) + ".";
  const status = freshness(data, Date.now(), data.windObserved ?? Infinity);
  const feeds = sources(data, pin);
  const answerLabel = place && selectedHour ? (now.dark < 1 ? "Not fully dark" : verdict(now)) : result.label;
  const answer = result.summary ? result.label + "." : answerLabel;
  const validity = Number.isFinite(feeds.valid)
    ? "valid for " + stamp(feeds.valid)
    : "from the latest reading. The forecast time is unavailable";
  const detail =
    result.summary != null
      ? " " + result.summary
      : ` ${place?.slug === "isle-of-skye" ? "on" : "in"} ${name} on ${fullDate(now.time)}. Cloud opacity is ${pct(now.cloud)} at ${time(now.time)}. NOAA’s ${pct(now.aurora)} aurora forecast is ${validity}. The cloud and darkness outlook assumes unchanged aurora activity.`;
  const mapHour = selectedHour ? now.time : result.clear?.time;
  const measurements = [
    { name: "Aurora probability", value: Math.round(now.aurora), unitText: "%", description: pin.name },
    { name: "Cloud opacity", value: Math.round(now.cloud), unitText: "%", description: pin.name },
    { name: "Kp index", value: Number(data.kp.toFixed(1)), unitText: "/9", description: "Global" },
    { name: "Moon illumination", value: Math.round(now.moon), unitText: "%", description: pin.name },
  ];
  const dataset = {
    dateModified: modified(data),
    isBasedOn: feeds.isBasedOn,
    spatialCoverage: place ? pin.name : "United Kingdom",
    variableMeasured: [
      ...measurements,
      ...(result.peak == null ? [] : [{ name: "UK peak aurora probability", value: result.peak, unitText: "%" }]),
    ].map((m) => ({ "@type": "PropertyValue", ...m })),
  };

  const body = (
    <>
      <p class="answer">
        {answer}
        <span>{detail}</span>
      </p>
      <p class={status.stale ? "late" : ""}>{status.label}</p>
      {place && result.clear && !selectedHour && (
        <p>
          {result.title} in {name ?? pin.name} at{" "}
          <time datetime={iso(result.clear.time)}>{stamp(result.clear.time)}</time> with {pct(result.clear.cloud)} cloud
          opacity.
        </p>
      )}
      <a
        class="map-link"
        href={"/?spot=" + pin.slug + (mapHour != null ? "&hour=" + formatHour(mapHour, selectedHour && isoHour) : "")}
      >
        Open {pin.name} on the map
      </a>
      <section>
        <h2>{pin.name} readings</h2>
        <p>
          Cloud and moon for <time datetime={iso(now.time)}>{stamp(now.time)}</time>.
        </p>
        <dl>
          {measurements.map(({ name, value, unitText }) => (
            <div>
              <dt>{name}</dt>
              <dd>
                {value}
                {unitText}
              </dd>
            </div>
          ))}
        </dl>
        <p>
          Astronomical darkness {nightScope}{" "}
          {dark && dark[0] < night.end ? (
            <time>
              {time(dark[0])} to {time(Math.min(dark[1], night.end))}
            </time>
          ) : (
            "does not occur in this period."
          )}
        </p>
      </section>
      <section>
        <h2>Cloud and darkness outlook</h2>
        <p>{nightCaption}</p>
        {rows.length === 0 ? (
          <p>No twilight or darkness remains {nightScope}.</p>
        ) : (
          <>
            <p>
              Hourly visibility assumes unchanged aurora activity. Highlighted hours have full darkness and no more than
              25% estimated cloud opacity.
            </p>
            <table>
              <thead>
                <tr>
                  {["UK time", "Cloud", "Dark", "Visibility"].map((label) => (
                    <th scope="col">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr class={clearHour(r) ? "clear" : ""}>
                    <th scope="row">
                      {time(r.time).startsWith("00:00") ? date(r.time) + " " : ""}
                      {time(r.time)}
                    </th>
                    <td>{pct(r.cloud)}</td>
                    <td>{r.dark === 1 ? "Yes" : "No"}</td>
                    <td>{pct(r.visible)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </>
  );
  return {
    pin,
    description: answer + detail,
    body,
    dataset,
    sources: feeds.body,
    selectedTime,
    selectedOutsideTonight,
  };
}
function documentPage(path: string, data: Snapshot, place: Location | undefined, params: URLSearchParams) {
  const name =
    place && ["lake-district", "isle-of-skye", "cairngorms", "brecon-beacons"].includes(place.slug)
      ? "the " + place.name
      : place?.name;
  const outlook = report(data, place, name, params);
  const invalidHour = Boolean(place) && params.has("hour") && linkedHour(params, data.start) == null;
  const title = name
    ? "Can I see the Northern Lights from " +
      name +
      (outlook?.selectedTime != null && outlook.selectedOutsideTonight
        ? " on " + fullDate(outlook.selectedTime)
        : " tonight") +
      "?"
    : "Can you see the aurora in the UK tonight?";
  const unavailable = "Live readings are unavailable. Check again shortly.";
  const pin = place ?? outlook?.pin;
  const map = pin ? "/?spot=" + pin.slug : "/";
  return html`<!doctype html>${(
      <Layout path={path} title={title} description={outlook?.description ?? unavailable} dataset={outlook?.dataset}>
        <header>
          <a href="/" class="brand">
            <Brand />
          </a>
          {place && <a href={hub}>UK outlook</a>}
          <a href={map + "#alerts"}>Alerts</a>
        </header>
        <main>
          <article>
            <h1>{title}</h1>
            {invalidHour && (
              <p class="late" role="status">
                {outlook
                  ? "The linked hour is unavailable. Showing the default outlook instead."
                  : "The linked hour is unavailable."}
              </p>
            )}
            {outlook?.body ?? <p class="answer">{unavailable}</p>}
            {!outlook && (
              <a class="map-link" href={map}>
                Open the interactive map
              </a>
            )}
            <section>
              <h2>Reading the outlook</h2>
              <p>The Kp index is a measure of global geomagnetic activity on a scale of 0 to 9.</p>
              <p>
                Cloud-masked aurora visibility is an estimate of aurora probability reduced by cloud opacity and
                twilight. Low clouds block more light than thin high clouds.
              </p>
              <p>Astronomical darkness is the period when the Sun is at least 18° below the horizon.</p>
            </section>
          </article>
          <Links place={place} />
          {outlook?.sources}
        </main>
      </Layout>
    )}`;
}
export async function publicPage(
  url: URL,
  head: boolean,
  load: () => Promise<Snapshot>,
  published: () => Promise<Snapshot | undefined>,
) {
  const path = url.pathname;
  const response = (body: string, type = "text/html", status = 200) =>
    new Response(head ? null : body, {
      status,
      headers: { "Content-Type": type + "; charset=utf-8", "Referrer-Policy": "no-referrer" },
    });
  if (["/", "/checkout/cancel", "/checkout/success"].includes(path)) {
    if (head) return response("");
    const selected = path === "/" ? linkedPlace(url.searchParams) : undefined;
    const data = selected ? await load() : path === "/" ? await published() : undefined;
    return response(
      await home(
        data?.mode === "live" && data.field && data.places.length ? data : undefined,
        selected,
        url.searchParams,
      ),
    );
  }
  if (path === "/robots.txt") return response(robots, "text/plain");
  if (path === "/llms.txt") return response(index, "text/plain");
  const place = paths.get(path);
  if (path !== hub && !place && path !== "/sitemap.xml") {
    const canonical = path.toLowerCase().replace(/\/+$/, "");
    if (canonical === hub || paths.has(canonical))
      return new Response(null, { status: 301, headers: { Location: canonical + url.search } });
    const missing = (
      <Layout
        path={null}
        title={"Page not found | " + brand}
        description="Find a local aurora report or open the UK map."
      >
        <header>
          <a href="/" class="brand">
            <Brand />
          </a>
          <a href={hub}>UK outlook</a>
        </header>
        <main>
          <article>
            <h1>Page not found</h1>
            <p>Choose a local report or search for your place on the map.</p>
            <a class="map-link" href="/">
              Open the map
            </a>
          </article>
          <Links place={undefined} />
        </main>
      </Layout>
    );
    return response(await html`<!doctype html>${missing}`, "text/html", 404);
  }
  if (head) return response("", path === "/sitemap.xml" ? "application/xml" : "text/html");
  const data = await load();
  if (path === "/sitemap.xml") {
    const updated = modified(data);
    const date = updated ? "<lastmod>" + updated + "</lastmod>" : "";
    return response(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        ["/", hub, ...paths.keys()].map((p) => "<url><loc>" + origin + p + "</loc>" + date + "</url>").join("") +
        "</urlset>",
      "application/xml",
    );
  }
  return response(await documentPage(path, data, place, url.searchParams));
}
