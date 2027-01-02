import relief from "./web/relief.jpg?inline";
import { entitlement, webhook } from "./entitlements";
import { checkout, stripeMode } from "./checkout";
import { waitlist } from "./waitlist";
import preview from "./web/og.png?inline";
import { faviconIco } from "./favicon";
import faviconSvg from "./web/favicon.svg?raw";
import { grid, latest, archive, solarWind } from "./sky";
import { publicPage, stylesheet } from "./pages";
import report from "./web/report.css?raw";
import coast from "./coast.json?raw";
import app from "./web/app.js?raw";
import map from "./web/map.js?raw";
import sky from "./web/sky.js?raw";
import destination from "./web/destination.js?raw";
import catalogue from "./web/locations.js?raw";
import mono from "./web/paper-mono.woff2?inline";
import sans from "./web/instrument-sans.woff2?inline";

export interface Env {
  SKY?: R2Bucket;
  WAITLIST_LIMITER?: RateLimit;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_TEST_SECRET_KEY?: string;
}
// Decode each static file on its first request so map HTML never pays for the images.
function binaryAsset(url: string, type: string) {
  let bytes: Uint8Array | undefined;
  return {
    type,
    body: () => (bytes ??= Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0))),
  };
}
const files = new Map([
  ["/fonts/paper-mono.woff2", binaryAsset(mono, "font/woff2")],
  ["/fonts/instrument-sans.woff2", binaryAsset(sans, "font/woff2")],
  ["/og.png", binaryAsset(preview, "image/png")],
  ["/relief.jpg", binaryAsset(relief, "image/jpeg")],
]);
const assets = new Map([
  ["/app.js", app],
  ["/report.css", report],
  ["/map.js", map],
  ["/sky.js", sky],
  ["/destination.js", destination],
  ["/locations.js", catalogue],
  ["/coast.json", coast],
  ["/style.css", stylesheet],
]);
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    if (env.SKY) await archive(env.SKY);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/waitlist") {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return waitlist(request, env.SKY, env.WAITLIST_LIMITER);
    }
    const stripeKey = env.STRIPE_SECRET_KEY || env.STRIPE_TEST_SECRET_KEY;
    if (path === "/api/checkout" && request.method === "POST")
      return checkout(request, stripeKey, Boolean(env.SKY && env.STRIPE_WEBHOOK_SECRET));
    if (path === "/api/stripe/webhook" && request.method === "POST")
      return webhook(request, env.SKY, env.STRIPE_WEBHOOK_SECRET, stripeMode(stripeKey));
    if (path === "/api/entitlement" && request.method === "GET")
      return entitlement(url.searchParams, env.SKY, stripeMode(stripeKey));
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") return new Response(null, { status: 405 });
    const file = files.get(path);
    if (file) {
      const bytes = file.body();
      return new Response(head ? null : bytes, {
        headers: {
          "Content-Type": file.type,
          "Content-Length": String(bytes.length),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }
    if (path === "/api/bz")
      return Response.json(await solarWind(), { headers: { "Cache-Control": "public, max-age=60" } });
    if (path === "/health") return Response.json({ ok: true, service: "clearsky-aurora" });
    const published = () => latest(env.SKY).catch(() => undefined);
    const snapshot = async () => (await published()) ?? grid();
    if (path === "/api/grid" || path === "/api/live" || path === "/api/demo") {
      const data = path === "/api/demo" ? await grid(true) : await snapshot();
      return Response.json(data, {
        headers: { "Cache-Control": "public, max-age=" + (data.mode === "live" ? 300 : 60) },
      });
    }
    if (path === "/api/history") {
      const file = await env.SKY?.get("history.json");
      return new Response(head ? null : (file?.body ?? "{}"), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
      });
    }
    if (path === "/favicon.ico" || path === "/favicon.svg") {
      const ico = path === "/favicon.ico";
      return new Response(head ? null : ico ? faviconIco() : faviconSvg, {
        headers: {
          "Content-Type": ico ? "image/x-icon" : "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const asset = assets.get(path);
    if (asset)
      return new Response(head ? null : asset, {
        headers: {
          "Content-Type": path.endsWith("css")
            ? "text/css"
            : path.endsWith("json")
              ? "application/json"
              : "text/javascript",
          "Cache-Control": "public, max-age=0, must-revalidate",
        },
      });
    return publicPage(url, head, snapshot, published);
  },
} satisfies ExportedHandler<Env>;
