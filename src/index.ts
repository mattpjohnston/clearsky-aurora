export interface Env {
  STRIPE_TEST_SECRET_KEY?: string;
}

export default {
  async fetch(request: Request, _env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "clearsky-aurora" });
    }
    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response(
      "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>ClearSky Aurora</title></head><body><h1>ClearSky Aurora</h1></body></html>",
      {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }
    );
  },
} satisfies ExportedHandler<Env>;
