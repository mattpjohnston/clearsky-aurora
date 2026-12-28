# ClearSky Aurora (BP-2027-002) — Build Instructions

## Scope
This repository is **ONLY Brief #3 — ClearSky Aurora** from the Drop 1 candidates brief (`2026-12-28-drop-1-candidates.md`).
Do NOT implement Brief #1 (CapShock Live) or Brief #2 (PressReady).

## Target & Acceptance Contract
- **Preview URL:** `https://clearsky-aurora.matthewjohnston89.workers.dev`
  - Must return **HTTP 200** for both `GET /` and `HEAD /` (the permit verifier runs `curl -fsSI`).
  - Must return **HTTP 200** JSON for `GET /health`.
- **Acceptance Command:** `npm run typecheck && npm run build && npm run test:e2e`
  - Must exit `0` cleanly in a hermetic local environment (no live internet required for `test:e2e`, no browser binary required).
- **Cloudflare Workers Runtime:**
  - Minimal blank Cloudflare Workers TypeScript repo (no `cf-saas-starter`).
  - Keep `wrangler.jsonc` deployable out-of-the-box to `clearsky-aurora.matthewjohnston89.workers.dev` without requiring unprovisioned D1/R2/DO IDs to exist first (use Cloudflare Cache API / in-worker state with clean optional binding hooks so `wrangler deploy` works immediately).
- **Stripe Test Mode ONLY:**
  - Use `env.STRIPE_TEST_SECRET_KEY` ONLY. Reject any non-`sk_test_` key.
  - NEVER use live Stripe keys or custom production domains.
  - Implement `POST /api/checkout` supporting:
    - `plan: "season_pass"` — £9 one-time Winter 2026/27 Season Pass (900 pence, GBP)
    - `plan: "monthly_alerts"` — £5/month Dual-Gate Clear-Sky Alerts (500 pence, GBP, recurring monthly)
  - Calls Stripe Checkout Sessions API (`https://api.stripe.com/v1/checkout/sessions`) via `fetch` (no heavy SDK needed), returning `{ ok: true, url, sessionId, mode: "test" }`, and clean `/checkout/success` and `/checkout/cancel` handling.

## Core Product Requirements (from Brief #3)
1. **10-Second Silent Hook — 60fps WebGPU Clear-Sky Aurora Map (with WebGL2/Canvas2D fallback):**
   - Pitch-black full-viewport map of UK, Ireland, Iceland, and Scandinavia (with crisp vector coastlines + dark-sky landmark markers: Cairngorms, Shetland, Orkney, Galloway Forest, Northumberland, Lake District, Snowdonia, Brecon Beacons, Donegal, Reykjavik, Tromsø, Abisko).
   - Real-time spatial multiplication: `effective_visibility = aurora_prob(lat, lon) * (1 - cloud_cover(lat, lon)) * darkness_factor(lat, lon, time)`.
   - Emerald & violet shimmering aurora curtains physically masked by translucent dark-slate cloud decks; only Clear-Sky Windows glow bright electric green.
   - Single smooth bottom **48h timeline scrubber** (aurora × clear sky × moon illumination) + play/pause + 72h historical storm replay mode.
2. **Live Geophysical Data Layer (Worker API + Edge Cache):**
   - `GET /api/live` and `GET /api/grid` fetching and caching:
     - NOAA SWPC OVATION (`https://services.swpc.noaa.gov/json/ovation_aurora_latest.json`)
     - NOAA SWPC 1m Kp (`https://services.swpc.noaa.gov/json/planetary_k_index_1m.json`)
     - MET Norway Locationforecast 2.0 (`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=...&lon=...`) with descriptive `User-Agent: ClearSkyAurora/1.0 (+https://clearsky-aurora.matthewjohnston89.workers.dev)` across a curated UK/Ireland/Nordics dark-sky lattice.
   - Graceful deterministic fallback if upstream is slow/unreachable so the UI never breaks.
   - Explicit visible attribution: `Data from MET Norway (NLOD 2.0 / CC BY 4.0) · NOAA SWPC (Public Domain)`.
3. **First-10-Seconds Cold Flow (Desktop + Mobile, Zero Login):**
   - Top-left telemetry pill: live `Kp`, peak UK aurora probability, and **"Best Clear Window Tonight"** (e.g. `Cairngorms — 22:30 GMT — 12% cloud`).
   - Click anywhere on the map to drop a pin -> displays 48h sparkline of **Aurora % vs. Cloud % vs. Moon %** + astronomical darkness window.
   - One-tap **"Use My Location / Postcode"** (with UK postcode/city lookup) -> instant verdict: **"Should I grab my camera tonight? YES / MAYBE / CLOUD-BLOCKED"**.
   - **4K Camera-Planning Card Export** (client-side high-res PNG download summarizing pin, Kp, clear window, moon phase, and Bortle/darkness).
4. **Day-1 Upgrade UI (Zero Account Wall):**
   - One-tap **"Alert me only when skies are clear"** CTA opening a crisp Dual-Gate Clear-Sky Alerts drawer/modal:
     - Configure up to 5 pins, aurora threshold %, max cloud % (default 25%), and alert channel (email / webhook / Pushover / Telegram).
     - Checkout buttons for **£9 Winter 2026/27 Season Pass** and **£5/mo Dual-Gate Alerts** wired to `POST /api/checkout` (Stripe Test Mode).

## Worktree & Staging Deploy Checklist
- Because `agentjob` runs in a fresh git worktree, run `npm install --no-audit --no-fund` first if `node_modules/` is missing.
- Verify `npm run typecheck && npm run build && npm run test:e2e` all exit 0.
- Deploy the staging preview Worker with `npx wrangler deploy` (Wrangler OAuth is already authenticated on `ws`, and `STRIPE_TEST_SECRET_KEY` is configured as a Cloudflare Worker secret).
- Verify `curl -fsSI https://clearsky-aurora.matthewjohnston89.workers.dev` returns HTTP 200 and `curl -fsS https://clearsky-aurora.matthewjohnston89.workers.dev/health` returns `{"ok":true,...}`.
- Commit all changes cleanly to the current git branch.
