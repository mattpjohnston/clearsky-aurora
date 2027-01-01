import worker from "../.cloudflare/output/v1/workers/default/bundle/index.js";
export const base = "https://clearsky-aurora.matthewjohnston89.workers.dev";
export const hub = "/aurora-tonight-uk";
export const locations =
  "edinburgh cairngorms shetland orkney aberdeen inverness glasgow isle-of-skye galloway-forest northumberland lake-district york manchester snowdonia brecon-beacons cardiff london belfast donegal dublin galway reykjavik tromso abisko lofoten"
    .split(" ")
    .map((s) => "/tonight/" + s);
export function report(path, method = "GET", mode = "live", readings = {}) {
  const start = Math.floor(Date.now() / 3600000) * 3600000;
  const snapshot = {
    start,
    mode,
    observed: new Date(start).toISOString(),
    kpObserved: start - 60000,
    metUpdated: start - 120000,
    windObserved: start - 30000,
    source: "SOLAR1",
    kp: 2.67,
    field: Array(3159).fill(42),
    places: [{ name: "Edinburgh", lat: 55.95, lon: -3.19, cloud: Array(49).fill(12) }],
    ...readings,
  };
  return worker.fetch(new Request(base + path, { method }), {
    SKY: {
      get: async (key) => {
        if (key !== "latest.json") throw Error("Unexpected R2 key");
        return { uploaded: new Date(Date.now()), json: async () => snapshot };
      },
    },
  });
}

// Client recovery tests start with no published readings, then supply the grid via Playwright.
export function withoutSnapshot(page, origin) {
  return page.route(
    (url) =>
      url.origin === origin && url.pathname === "/" && (url.searchParams.has("spot") || url.searchParams.has("place")),
    async (route) => {
      const url = new URL(route.request().url());
      const response = await report("/" + url.search, "GET", "demo");
      await route.fulfill({ contentType: "text/html", body: await response.text() });
    },
  );
}
