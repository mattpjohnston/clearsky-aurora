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
  ukPlaces,
  ukOutlook,
} from "./web/sky.js";
import mapBody from "./web/index.html?raw";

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
const met = "https://api.met.no/weatherapi/locationforecast/2.0/documentation";
const index = `# ClearSky Aurora
> Compare aurora probability, cloud and darkness. Check mode before using readings. Demo data is simulated.

- [Live map](${origin}/)
- [UK outlook and local reports](${origin}${hub})
- [Public pages](${origin}/sitemap.xml)
- [Latest readings](${origin}/api/live)
- [Aurora and hourly cloud grid](${origin}/api/grid)
- [Solar wind](${origin}/api/bz)
- [NOAA SWPC OVATION](${ovation})
- [MET Norway Locationforecast](${met})
`;

function Layout({
  path,
  title,
  description,
  children,
}: {
  path: string | null;
  title: string;
  description: string;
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
        isPartOf: { "@id": origin + "/#site" },
        breadcrumb: { "@id": url + "#trail" },
        mainEntity: { "@id": url + "#content" },
      },
      { "@type": map ? "SoftwareApplication" : "Dataset", "@id": url + "#content", name: title, url, description },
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
        <meta property="og:image:alt" content="ClearSky Aurora map of the UK and northern Europe" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={image} />
        <meta name="twitter:image:alt" content="ClearSky Aurora map of the UK and northern Europe" />
        <meta name="theme-color" content="#101215" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        {["instrument-sans", "paper-mono"].map((face) => (
          <link rel="preload" as="font" type="font/woff2" href={"/fonts/" + face + ".woff2"} crossorigin="anonymous" />
        ))}
        <link rel="stylesheet" href="/style.css" />
        {path && <script type="application/ld+json">{raw(JSON.stringify(graph).replaceAll("<", "\\u003c"))}</script>}
        {map ? (
          <>
            <script type="module" src="/app.js"></script>
            <link rel="modulepreload" href="/map.js" />
          </>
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
function home(data?: Snapshot) {
  const best = data && ukOutlook(data);
  const status = data && freshness(data, Date.now());
  const kp = data && Number(data.kp.toFixed(1));
  const description =
    best?.summary ?? "Compare aurora probability, cloud opacity and darkness across the UK and northern Europe.";
  return html`<!doctype html>${(
      <Layout path="/" title={"UK aurora map and tonight’s sky conditions | " + brand} description={description}>
        <header>
          <h1 class="brand">
            <Brand />
          </h1>
          <button inert id="locate" data-icon="target">
            <span>Find a place</span>
          </button>
          <button
            inert
            id="alerts"
            class="primary"
            data-icon="bell"
            aria-label="Alerts. Notification delivery is not yet available"
          >
            Alerts
          </button>
        </header>
        {raw(beforeOutlook)}
        <div id="overview">
          <h2 id="outlook">{best?.label ?? "Tonight’s UK aurora map"}</h2>
          <p id="summary">{description}</p>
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
function sourceStamp(t: number | null | undefined) {
  if (t == null || !Number.isFinite(t)) return "Time unavailable";
  return <time datetime={iso(t)}>{iso(t).slice(0, 19).replace("T", " ")} UTC</time>;
}
function observed(data: Snapshot) {
  return data.observed ? Date.parse(data.observed) : NaN;
}
const pct = (x: number) => Math.round(x) + "%";
function report(data: Snapshot, place: Location | undefined, name: string | undefined) {
  if (data.mode !== "live" || !data.field || !data.places.length) return;
  const start = data.start;
  const { hours, noon } = nightPeriod(start);
  const result = place ? placeOutlook(data, place) : ukOutlook(data);
  const pin = result.location;
  const now = read(data, pin.lat, pin.lon, 0, false);
  const rows = Array.from({ length: hours }, (_, i) => read(data, pin.lat, pin.lon, i, false)).filter(
    (row) => row.time >= noon && row.dark > 0,
  );
  const dark = result.night;
  const status = freshness(data, Date.now(), data.windObserved ?? Infinity);
  const source = observed(data);
  const sourceTime = Number.isFinite(source)
    ? (date(source) !== date(start) ? date(source) + " " : "") + time(source)
    : "an unknown time";
  const answer = result.label;
  const detail = name
    ? ` ${place?.slug === "isle-of-skye" ? "on" : "in"} ${name} on ${date(start)} ${new Date(start).getUTCFullYear()}, with ${pct(now.cloud)} cloud opacity at ${time(start)} and an aurora chance of ${pct(now.aurora)} in NOAA’s reading at ${sourceTime}.`
    : ` on ${date(start)}, with ${pct(now.cloud)} cloud opacity over ${pin.name} at ${time(start)}.`;

  const body = (
    <>
      <p class="answer">
        {answer}
        <span>{detail}</span>
      </p>
      <p class={status.stale ? "late" : ""}>{status.label}</p>
      {result.clear && (
        <p>
          {result.title} in {name ?? pin.name} at{" "}
          <time datetime={iso(result.clear.time)}>{stamp(result.clear.time)}</time> with {pct(result.clear.cloud)} cloud
          opacity.
        </p>
      )}
      {result.peak != null && (
        <p>
          Peak aurora probability across {ukPlaces.length} UK locations is {pct(result.peak)}. The readings below are
          for {pin.name}.
        </p>
      )}
      <a class="map-link" href={"/?spot=" + pin.slug + (result.clear ? "&hour=" + result.clear.time : "")}>
        Open {pin.name} on the map
      </a>
      <section>
        <h2>
          {pin.name} at <time>{stamp(start)}</time>
        </h2>
        <dl>
          {[
            ["Aurora probability", pct(now.aurora)],
            ["Cloud opacity", pct(now.cloud)],
            ["Kp index", Number(data.kp.toFixed(1)) + "/9"],
            ["Moon illumination", pct(now.moon)],
          ].map(([label, value]) => (
            <div>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p>
          Astronomical darkness{" "}
          {dark && dark[0] < start + hours * H ? (
            <time>
              {time(dark[0])} to {time(Math.min(dark[1], start + hours * H))}
            </time>
          ) : (
            "does not occur in this period."
          )}
        </p>
      </section>
      <section>
        <h2>Hourly outlook</h2>
        {rows.length === 0 ? (
          <p>No twilight or darkness remains tonight.</p>
        ) : (
          <>
            <p>
              We use the latest aurora reading for every hour. Highlighted hours have full darkness and no more than 25%
              estimated cloud opacity.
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
  return { pin, description: answer + detail, body };
}
function Sources({ data }: { data: Snapshot }) {
  return (
    <section>
      <h2>Sources</h2>
      <p>
        <a href={ovation}>NOAA SWPC OVATION</a> {sourceStamp(observed(data))}
      </p>
      <p>
        <a href="https://services.swpc.noaa.gov/json/planetary_k_index_1m.json">NOAA Kp index</a>{" "}
        {sourceStamp(data.kpObserved)}
      </p>
      {data.windObserved != null && (
        <p>
          <a href="https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json">NOAA solar wind {data.source}</a>{" "}
          {sourceStamp(data.windObserved)}
        </p>
      )}
      <p>
        <a href={met}>MET Norway Locationforecast 2.0</a> {sourceStamp(data.metUpdated)}
      </p>
      <p>Data from MET Norway (NLOD 2.0 / CC BY 4.0) and NOAA SWPC (Public Domain).</p>
    </section>
  );
}
function documentPage(path: string, data: Snapshot, place: Location | undefined) {
  const name =
    place && ["lake-district", "isle-of-skye", "cairngorms", "brecon-beacons"].includes(place.slug)
      ? "the " + place.name
      : place?.name;
  const title = name
    ? "Can I see the Northern Lights from " + name + " tonight?"
    : "Can you see the aurora in the UK tonight?";
  const outlook = report(data, place, name);
  const unavailable = "Live readings are unavailable. Check again shortly.";
  const pin = place ?? outlook?.pin;
  const map = pin ? "/?spot=" + pin.slug : "/";
  return html`<!doctype html>${(
      <Layout path={path} title={title} description={outlook?.description ?? unavailable}>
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
          {outlook && <Sources data={data} />}
        </main>
      </Layout>
    )}`;
}
export async function publicPage(
  path: string,
  head: boolean,
  load: () => Promise<Snapshot>,
  published: () => Promise<Snapshot | undefined>,
) {
  const response = (body: string, type = "text/html", status = 200) =>
    new Response(head ? null : body, {
      status,
      headers: { "Content-Type": type + "; charset=utf-8", "Referrer-Policy": "no-referrer" },
    });
  if (["/", "/checkout/cancel", "/checkout/success"].includes(path)) {
    if (head) return response("");
    const data = path === "/" ? await published() : undefined;
    return response(await home(data?.mode === "live" && data.field && data.places.length ? data : undefined));
  }
  if (path === "/robots.txt") return response(robots, "text/plain");
  if (path === "/llms.txt") return response(index, "text/plain");
  const place = paths.get(path);
  if (path !== hub && !place && path !== "/sitemap.xml") {
    const canonical = path.toLowerCase().replace(/\/+$/, "");
    if (canonical === hub || paths.has(canonical))
      return new Response(null, { status: 308, headers: { Location: canonical } });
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
    const modified = Math.max(observed(data) || 0, data.kpObserved ?? 0, data.metUpdated ?? 0, data.windObserved ?? 0);
    const date =
      data.mode === "live" && Number.isFinite(modified) && modified > 0
        ? "<lastmod>" + iso(modified) + "</lastmod>"
        : "";
    return response(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        ["/", hub, ...paths.keys()].map((p) => "<url><loc>" + origin + p + "</loc>" + date + "</url>").join("") +
        "</urlset>",
      "application/xml",
    );
  }
  return response(await documentPage(path, data, place));
}
