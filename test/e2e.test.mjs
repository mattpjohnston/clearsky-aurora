import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.cloudflare/output/v1/workers/default/bundle/index.js";

test("GET / returns 200 HTML", async () => {
  const res = await worker.fetch(new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/"), {});
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /ClearSky Aurora/);
});

test("HEAD / returns 200", async () => {
  const res = await worker.fetch(new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/", { method: "HEAD" }), {});
  assert.equal(res.status, 200);
});

test("GET /health returns ok JSON", async () => {
  const res = await worker.fetch(new Request("https://clearsky-aurora.matthewjohnston89.workers.dev/health"), {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});
