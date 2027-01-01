import monoLicense from "./web/paper-mono-LICENSE.txt?raw";
import sansLicense from "./web/instrument-sans-LICENSE.txt?raw";
import relief from "./web/relief.jpg?inline";
import { entitlement, webhook } from "./entitlements";
import { checkout, stripeMode } from "./checkout";
import { ogPng } from "./og";
import { faviconIco } from "./favicon";
import faviconSvg from "./web/favicon.svg?raw";
import { grid, latest, archive, solarWind } from "./sky";
import { publicPage } from "./pages";
import report from "./web/report.css?raw";
import coast from "./coast.json?raw";
import css from "./web/style.css?raw";
import app from "./web/app.js?raw";
import map from "./web/map.js?raw";
import sky from "./web/sky.js?raw";
import destination from "./web/destination.js?raw";
import catalogue from "./web/locations.js?raw";
import mono from "./web/paper-mono.woff2?inline";
import sans from "./web/instrument-sans.woff2?inline";

export interface Env {
  SKY?: R2Bucket;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_TEST_SECRET_KEY?: string;
}
function fontBytes(url: string) {
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
}
const fonts = new Map([
  ["/fonts/paper-mono.woff2", fontBytes(mono)],
  ["/fonts/instrument-sans.woff2", fontBytes(sans)],
]);
const assets = new Map([
  ["/app.js", app],
  ["/report.css", report],
  ["/map.js", map.replace("RELIEF", relief)],
  ["/sky.js", sky],
  ["/destination.js", destination],
  ["/locations.js", catalogue],
  ["/coast.json", coast],
  ["/style.css", css + "\n/* " + monoLicense + "\n" + sansLicense + " */"],
]);
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    if (env.SKY) await archive(env.SKY);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const stripeKey = env.STRIPE_SECRET_KEY || env.STRIPE_TEST_SECRET_KEY;
    if (path === "/api/checkout" && request.method === "POST")
      return checkout(request, stripeKey, Boolean(env.SKY && env.STRIPE_WEBHOOK_SECRET));
    if (path === "/api/stripe/webhook" && request.method === "POST")
      return webhook(request, env.SKY, env.STRIPE_WEBHOOK_SECRET, stripeMode(stripeKey));
    if (path === "/api/entitlement" && request.method === "GET")
      return entitlement(url.searchParams, env.SKY, stripeMode(stripeKey));
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") return new Response(null, { status: 405 });
    const font = fonts.get(path);
    if (font)
      return new Response(head ? null : font, {
        headers: {
          "Content-Type": "font/woff2",
          "Content-Length": String(font.length),
          "Cache-Control": "public, max-age=86400",
        },
      });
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
    if (path === "/og.png" || path === "/favicon.ico" || path === "/favicon.svg") {
      const body = path === "/og.png" ? ogPng() : path === "/favicon.ico" ? faviconIco() : faviconSvg;
      return new Response(head ? null : body, {
        headers: {
          "Content-Type":
            path === "/og.png"
              ? "image/png"
              : path === "/favicon.ico"
                ? "image/x-icon"
                : "image/svg+xml; charset=utf-8",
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
    return publicPage(path, head, snapshot, published);
  },
} satisfies ExportedHandler<Env>;
