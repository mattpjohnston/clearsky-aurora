## How to work

pstack first (poteto-mode, its skills and principles), the craft skills add domain detail inside it, and the repo's AGENTS.md wins over both. Load only the craft skill a task needs: frontend-craft for UI, ts-backend-craft and service-craft for Workers, routes, webhooks, queues and Stripe, sql-craft for schema and data. Load modern-web-guidance at the start of any HTML, CSS or client JS work, and follow its search and retrieve steps before writing that code. Load the matching official Cloudflare skill for Workers or platform work, and use the cloudflare skill when the product is not obvious. Fix the root cause even when it's more invasive. Don't patch the symptom: a bandaid gets copied by the next agent (poteto, 14 Nov 2026, https://x.com/poteto/status/2121646643124809848). Don't add extra layers or abstractions; every changed line traces to the task. A bandaid needs a stated reason in the PR plus a follow-up issue. One supported way to do each task; delete old ways and dead code before adding. Take API details from official Cloudflare and Stripe docs, never memory. Don't upgrade tools during unrelated work.

Read and apply the unslop skill before sharing text a person will read. Include chat, help and errors, documentation, issues, pull requests, commit messages, site copy and release notes. Preserve literal commands and machine-readable output.

- Never run a fast model. Every subagent or Task runs on the parent model (omit `model`, or `inherit-parent`), as `.cursor/rules/pstack-models.mdc` sets. Never pass a slug ending in `-fast`, whatever a skill or playbook default says. Only Matt changes this.

## Tooling

Copy the matching configs from `tooling/<language>/` in mattpjohnston/repo-seed. Warnings are errors in CI.

- TypeScript: oxc (oxfmt + oxlint, type-aware) and strict `tsc` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`). Add `noImplicitReturns`, `noPropertyAccessFromIndexSignature` and `verbatimModuleSyntax` as repo-rules already requires.

---

# ClearSky Aurora (BP-2027-002) — Product & Build Spec

## Scope
This repository implements **ONLY Brief #3 — ClearSky Aurora** from the Drop 1 candidates brief (`2026-12-28-drop-1-candidates.md`). Do NOT implement Brief #1 (CapShock Live) or Brief #2 (PressReady).

## Product & Platform Rules (from cf-saas-starter)
- **Package manager & runtime:** `pnpm` + `pnpm-lock.yaml` + Node 24 LTS. Do not commit `package-lock.json`.
- **Cloudflare Workers:** Deploy with `pnpm exec cf deploy`. Run `pnpm run types` (`cf workers types`) after any binding change in `cloudflare.config.ts`. `cf` CLI (`1.4.0` on `ws`) is available if Cloudflare resource management is needed.
- **No paid services beyond Cloudflare Workers Paid and Stripe.**
- **Public pages:** Show only the brand (**ClearSky Aurora**) and its `support@` contact address (e.g. `support@clearsky-aurora.uk`). Never name Matt or describe how the business is run.
- **Stripe Mode:** Use `env.STRIPE_SECRET_KEY` (`sk_live_...` or `sk_test_...`) first; fall back to `env.STRIPE_TEST_SECRET_KEY` (`sk_test_...` only, rejecting non-test keys) when `STRIPE_SECRET_KEY` is unset/blank. Never mix Stripe test and live mode, and keep checkout, webhooks, entitlements, and scheduled dispatch on the same resolved mode.
- **Honest copy:** Plain sentences. No hype, no invented numbers, claims, or testimonials. Label any fallback/demo telemetry clearly when upstream feeds are unavailable.

## Target & Acceptance Contract
- **Preview URL:** `https://clearsky-aurora.matthewjohnston89.workers.dev`
  - Must return **HTTP 200** for both `GET /` and `HEAD /` (permit verifier runs `curl -fsSI`).
  - Must return **HTTP 200** JSON for `GET /health`.
- **Acceptance Command:** `npm run typecheck && npm run build && npm run test:e2e` (also runnable via `pnpm run`)
  - Must exit `0` cleanly in a hermetic local environment (no live internet or browser binary required for `test:e2e`).
- **Worktree & Staging Deploy Checklist:**
  - In a fresh git worktree, run `pnpm install --frozen-lockfile` if `node_modules/` is missing.
  - Run `pnpm run types` if bindings changed, then verify `npm run typecheck && npm run build && npm run test:e2e` exit `0`.
  - Deploy staging preview with `pnpm exec cf deploy` (`STRIPE_TEST_SECRET_KEY` is already configured as a Worker secret on `clearsky-aurora`).
  - Verify `curl -fsSI https://clearsky-aurora.matthewjohnston89.workers.dev` returns HTTP 200.
  - Commit all changes cleanly to the current git branch.

## Core Product Features (Brief #3)
1. **10-Second Silent Hook — 60fps WebGPU Clear-Sky Aurora Map (with WebGL2/Canvas2D fallback):**
   - Pitch-black full-viewport map of UK, Ireland, Iceland, and Scandinavia with crisp vector coastlines and dark-sky landmark markers (Cairngorms, Shetland, Orkney, Galloway Forest, Northumberland, Lake District, Snowdonia, Brecon Beacons, Donegal, Reykjavik, Tromsø, Abisko).
   - Real-time spatial multiplication: `effective_visibility = aurora_prob(lat, lon) * (1 - cloud_cover(lat, lon)) * darkness_factor(lat, lon, time)`.
   - Emerald & violet aurora curtains masked in real time by translucent dark-slate cloud decks; Clear-Sky Windows glow bright electric green.
   - Smooth bottom **48h timeline scrubber** (aurora x clear sky x moon illumination) + play/pause + 72h historical storm replay mode.
2. **Live Geophysical Data Layer (Worker API + Edge Cache):**
   - `GET /api/live` and `GET /api/grid` fetching and caching:
     - NOAA SWPC OVATION (`https://services.swpc.noaa.gov/json/ovation_aurora_latest.json`)
     - NOAA SWPC 1m Kp (`https://services.swpc.noaa.gov/json/planetary_k_index_1m.json`)
     - MET Norway Locationforecast 2.0 (`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=...&lon=...`) with descriptive `User-Agent: ClearSkyAurora/1.0 (+https://clearsky-aurora.matthewjohnston89.workers.dev)` across a curated UK/Ireland/Nordics dark-sky lattice.
   - Graceful deterministic fallback (clearly labeled) if upstream is slow/unreachable.
   - Visible attribution: `Data from MET Norway (NLOD 2.0 / CC BY 4.0) · NOAA SWPC (Public Domain)`.
3. **First-10-Seconds Cold Flow (Desktop + Mobile, Zero Login):**
   - Top-left telemetry pill: live `Kp`, peak UK aurora probability, and **"Best Clear Window Tonight"**.
   - Click anywhere on the map to drop a pin -> 48h sparkline (Aurora % vs Cloud % vs Moon %) + astronomical darkness window.
   - One-tap **"Use My Location / Postcode"** -> instant verdict: **"Should I grab my camera tonight? YES / MAYBE / CLOUD-BLOCKED"**.
   - **4K Camera-Planning Card Export** (client-side PNG download).
4. **Paid Clear-Sky Alerts (Web Push, £0 Marginal Cost):**
   - Quiet header **Alerts** button (not louder than `Find a place`) opening the `#payment` setup dialog for up to 5 UK/Nordics forecast-grid pins, minimum aurora probability (1–100%), maximum cloud opacity (0–25%), browser Web Push registration (`/sw.js` + `POST /api/alerts/register-push`), explicit read-only `#deliveryAddress`, and mode-honest Stripe plan selection (`£9` winter pass to 30 April 2027 or `£5/month`, clearly marked `Test checkout, no charge` in test mode and disabled when delivery readiness is incomplete).
   - Pure Web Crypto Web Push (`src/push.ts`: RFC 8291 `aes128gcm` encryption + RFC 8292 `ES256` VAPID JWTs + strict browser push origin allowlist) dispatched from the 5-minute `scheduled()` handler (`src/alerts.ts`) using live snapshots, astronomical darkness evaluated at dispatch time `now` (`sun(lat, lon, now) <= -18`), per-pin 6-hour cooldowns, and `404`/`410` gone tracking.
   - `GET /api/alerts/config` and `POST /api/checkout` share one delivery readiness gate (`SKY`, `STRIPE_WEBHOOK_SECRET`, valid VAPID keys, and Stripe key mode). `POST /api/checkout` sends only `plan` and opaque `setup_id` metadata to Stripe with `Idempotency-Key`.
   - `POST /api/stripe/webhook` activates `alerts/active/<token>.json` on paid checkout completion and revokes + deletes active alerts on subscription cancellation, unpaid status, or full refund (`charge.refunded`).
   - `/checkout/success` unlocks `#access` with the active plan, masked delivery address, private link, `Send test alert` (`POST /api/alerts/test`), and push reconnection (`POST /api/alerts/update-push`).
