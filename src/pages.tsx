import { html, raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { Snapshot } from "./sky";
import { locations, type Location } from "./web/locations.js";
import { darkWindow, H, outlook, read, ukPlaces, ukOutlook } from "./web/sky.js";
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
  path: string;
  title: string;
  description: string;
  children: Child;
}) {
  const url = origin + path;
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
        <link rel="canonical" href={url} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={url} />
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
        <script type="application/ld+json">{raw(JSON.stringify(graph).replaceAll("<", "\\u003c"))}</script>
        {map ? <script type="module" src="/app.js"></script> : <link rel="stylesheet" href="/report.css" />}
      </head>
      <body class={map ? "map" : "report"}>{children}</body>
    </html>
  );
}
const home = html`<!doctype html>${(
    <Layout
      path="/"
      title={brand}
      description="Compare aurora probability, cloud cover and astronomical darkness on the live map of the UK and northern Europe."
    >
      {raw(mapBody)}
    </Layout>
  )}`;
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
const hour = (t: number) => iso(t).slice(11, 16);
function stamp(t: number | null | undefined) {
  if (t == null || !Number.isFinite(t)) return "Time unavailable";
  return <time datetime={iso(t)}>{iso(t).slice(0, 19).replace("T", " ")} UTC</time>;
}
function observed(data: Snapshot) {
  return data.observed ? Date.parse(data.observed) : NaN;
}
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (x: number) => Math.round(x) + "%";
function Report({ data, place }: { data: Snapshot; place: Location | undefined }) {
  if (data.mode !== "live" || !data.field || !data.places.length)
    return <p class="answer">Live readings are unavailable. Check again shortly.</p>;
  const start = data.start;
  const currentHour = new Date(start).getUTCHours();
  const hours = (currentHour < 7 ? 12 : 36) - currentHour;
  const noon = start + (hours - 24) * H;
  const result = place ? outlook(data, [place], hours, noon) : ukOutlook(data, hours, noon);
  const pin = result.clearestPin ?? place ?? ukPlaces[0]!;
  const rows = Array.from({ length: hours }, (_, i) => read(data, pin.lat, pin.lon, i, false));
  const now = rows[0]!;
  const dark = darkWindow(pin, noon);

  return (
    <>
      <p class="answer">{place && Math.round(now.aurora) === 0 ? "No aurora expected" : result.label}</p>
      {(Date.now() - Math.min(observed(data) || 0, data.kpObserved ?? 0) >= H ||
        Date.now() - (data.metUpdated ?? 0) >= 3 * H) && (
        <p class="late">Some readings are stale or undated. Check the source times before travelling.</p>
      )}
      {result.clearest && (
        <p>
          Clear, dark skies at {pin.name} around{" "}
          <time>
            {day.format(result.clearest.time)} {hour(result.clearest.time)} UTC
          </time>{" "}
          with {pct(result.clearest.cloud)} estimated cloud opacity.
        </p>
      )}
      {"peak" in result && typeof result.peak === "number" && (
        <p>
          Peak aurora probability across {ukPlaces.length} UK locations is {pct(result.peak)}. The readings below are
          for {pin.name}.
        </p>
      )}
      <section>
        <h2>
          {pin.name} at{" "}
          <time>
            {day.format(start)} {hour(start)} UTC
          </time>
        </h2>
        <dl>
          {[
            ["Aurora probability", pct(now.aurora)],
            ["Cloud cover", pct(now.totalCloud)],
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
              {hour(dark[0])} to {hour(Math.min(dark[1], start + hours * H))} UTC
            </time>
          ) : (
            "does not occur in this period."
          )}
        </p>
      </section>
      <section>
        <h2>Hourly outlook</h2>
        <p>
          Aurora shown at its latest reading, not forecast. Cloud cover is estimated from nearby forecasts. Highlighted
          hours have full darkness and no more than 25% estimated cloud opacity.
        </p>
        <table>
          <thead>
            <tr>
              {["UTC", "Cloud", "Dark", "Visibility"].map((label) => (
                <th scope="col">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr class={r.time >= noon && r.dark === 1 && r.cloud <= 25 ? "clear" : ""}>
                <th scope="row">
                  {hour(r.time) === "00:00" ? day.format(r.time) + " " : ""}
                  {hour(r.time)}
                </th>
                <td>{pct(r.totalCloud)}</td>
                <td>{r.dark === 1 ? "Yes" : "No"}</td>
                <td>{pct(r.visible)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2>Sources</h2>
        <p>
          <a href={ovation}>NOAA SWPC OVATION</a> {stamp(observed(data))}
        </p>
        <p>
          <a href="https://services.swpc.noaa.gov/json/planetary_k_index_1m.json">NOAA Kp index</a>{" "}
          {stamp(data.kpObserved)}
        </p>
        {data.windObserved != null && (
          <p>
            <a href="https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json">NOAA solar wind {data.source}</a>{" "}
            {stamp(data.windObserved)}
          </p>
        )}
        <p>
          <a href={met}>MET Norway Locationforecast 2.0</a> {stamp(data.metUpdated)}
        </p>
        <p>Data from MET Norway (NLOD 2.0 / CC BY 4.0) and NOAA SWPC (Public Domain).</p>
      </section>
    </>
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
  const description =
    "Check tonight’s aurora probability, cloud cover and dark hours " + (name ? "in " + name : "across the UK") + ".";
  return html`<!doctype html>${(
      <Layout path={path} title={title} description={description}>
        <header>
          <strong>{brand}</strong>
          <a href="/">Live map</a>
          {place && <a href={hub}>UK outlook</a>}
        </header>
        <main>
          <article>
            <h1>{title}</h1>
            <Report data={data} place={place} />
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
        </main>
      </Layout>
    )}`;
}
export async function publicPage(path: string, head: boolean, load: () => Promise<Snapshot>) {
  const response = (body: string, type = "text/html") =>
    new Response(head ? null : body, {
      headers: { "Content-Type": type + "; charset=utf-8", "Referrer-Policy": "no-referrer" },
    });
  if (["/", "/checkout/cancel", "/checkout/success"].includes(path)) return response(await home);
  if (path === "/robots.txt") return response(robots, "text/plain");
  if (path === "/llms.txt") return response(index, "text/plain");
  const place = paths.get(path);
  if (path !== hub && !place && path !== "/sitemap.xml") return new Response("Not found", { status: 404 });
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
