I want you to approach this task with such an elite level of efficiency that it would be physically impossible for me to NOT get the absolute best possible result mankind has ever witnessed. This output should literally be the most impressive thing I’ve ever seen in my life.

## How to work

pstack first (poteto-mode, its skills and principles), the craft skills add domain detail inside it, and the repo's AGENTS.md wins over both. Load only the craft skill a task needs: frontend-craft for UI, ts-backend-craft and service-craft for Workers, routes, webhooks, queues and Stripe, sql-craft for schema and data. Load modern-web-guidance at the start of any HTML, CSS or client JS work, and follow its search and retrieve steps before writing that code. Load the matching official Cloudflare skill for Workers or platform work, and use the cloudflare skill when the product is not obvious. Those official skills live in `.agents/skills/` (linked from `.cursor/skills/`) and are refreshed from upstream main by `.cursor/sync-pstack.sh`, not pinned. Fix the root cause even when it's more invasive. Don't patch the symptom: a bandaid gets copied by the next agent (poteto, 14 Nov 2026, https://x.com/poteto/status/2121646643124809848). Don't add extra layers or abstractions; every changed line traces to the task. A bandaid needs a stated reason in the PR plus a follow-up issue. One supported way to do each task; delete old ways and dead code before adding. Take API details from official Cloudflare and Stripe docs, never memory. Don't upgrade tools during unrelated work.

Read and apply the unslop skill before sharing text a person will read. Include chat, help and errors, documentation, issues, pull requests, commit messages, site copy and release notes. Preserve literal commands and machine-readable output.

- Never run a fast model. Every subagent or Task runs on the parent model (omit `model`, or `inherit-parent`), as `.cursor/rules/pstack-models.mdc` sets. Never pass a slug ending in `-fast`, whatever a skill or playbook default says. Only Matt changes this.
- swarm, arena, interrogate, reflect and the orchestrate and autopilot playbooks are allowed (Matt, 18 Nov 2026 00:03 GMT, dr eggbot chat, word for word: "yes, lift the heavy skills ban, keep the subagent cap"). poteto-mode picks them itself when the task needs them; don't strip them from its plan. No count cap of our own (Matt, 19 Nov 2026 18:49 GMT, factory chat, picked: "use pstack's own default cap"): pstack sets no fixed number, so swarm, arena and the rest size their own fan-out. Still default to one agent and fan out only for truly independent parts (standard.md, "One agent by default"), and spawn nothing new once the 5-hour usage window is 80% used. Only Matt changes this line.

## Quality and craft

Apply [Mitchell Hashimoto's point about shipping speed](https://x.com/mitchellh/status/2133971092725518692) to every project and venture, existing or new. When time is short, cut scope or move the date. Never lower the standard to hit it.

- Before building, name the smallest useful outcome and the failure that would most damage trust. Agree on what would demonstrate both success and safe recovery.
- Use the finished work as its intended audience would, through the real entry point. Try the failure too. Check the details people encounter, including defaults, wording, accessibility, responsiveness and what happens to their work after an interruption. Fix rough edges in the changed path before calling it done.
- Keep the implementation as simple as the behaviour allows. Automate repeatable checks. Use judgement for the rest and record what you actually observed. A green build alone cannot establish that the experience is good or a claim is true.
- Label experiments and unverified claims. If a material defect or missing evidence undermines the promise, narrow the promise or hold the release. State the gap and the next check. Stop when the work meets the agreed standard. Do not add ceremony or unrelated polish.
- Scrutinise every project and venture (existing or new) across eight axes before calling it ready: (1) **Product** — clear, genuinely useful core promise; (2) **Experience** — complete, considered primary workflow; (3) **Engineering** — simple, robust, maintainable implementation; (4) **Reliability** — behaviour under failure, interruption, and recovery; (5) **Performance** — actual measurements, not guesses; (6) **Craft** — no rough detail you would hesitate to put your name on; (7) **Agent readiness** — clean programmatic inspection and operation; (8) **Commercial readiness** — defensible claims, dependencies, licensing, and operating assumptions.
- Maintain an explicit threat model and realistic-failure boundary per project (what attackers, faults, and inputs are in scope vs out of scope) so reviews catch real bugs without spiralling on unrealistic synthetic edge cases.

## Checks for existing and new projects

Use [Lauren Tan's engineering checklist](https://x.com/poteto/status/2130046873268334977) when setting up a project or changing behaviour. Keep checks in the repository so people and agents can run them with the same command.

- Start with the failure that matters. Encode invalid states in types or reject them at the boundary. Remove obsolete paths. Use a syntax-aware tool for broad rewrites.
- Extend the project's existing check command. Cover formatting, types, lint, dependency boundaries, unused code and public behaviour. Run the same command in CI on a clean checkout with locked dependencies. Keep the local feedback loop short. Give longer checks a separate command and CI job.
- Reproduce a bug before fixing it. Test the real interface. Use fixtures for stable output, generated cases for boundaries and a reference model for stateful rules. Change one rule on purpose in a disposable copy to see whether the test catches it. A build failure does not count.
- Map observable outcomes to tests before adding or merging cases. Avoid duplicate coverage. Keep real integrations. Replace tests only when both versions pass the same inputs and catch the same deliberate fault or regression.
- Isolate writable state per test. Control the clock and check just before, at and after a cutoff. Use `scripts/project-check --run --probe` to expose shared temp files and time zone assumptions.
- For high-risk decisions, state an invariant and test it at runtime. Consider a solver or model checker for the smallest useful rule. State what the proof covers. Use replayable traces for timing and concurrency bugs. Redact private data. Plan a limited rollout and a way back for live changes.
- Before adding a prompt, skill or review rule, check what a tool can decide. For the rest, keep representative inputs, expected outcomes and a baseline. Compare results with and without the rule. Record regressions and remove rules that do not help.
- For a new repo, include a failing example, a passing check and a CI entry before the first merge. For existing repos, preserve stronger checks. Report specific gaps rather than declaring a project verified because a file exists.

Run `scripts/project-check --plan` at the root to see the checks for this checkout. Read the commands before `scripts/project-check --run`. Add an executable `scripts/check` for project-specific setup and run the same check in CI. A plan does not prove that tests ran.

`--run` reports step times and exit codes on stderr. Compare full runs before and after with the same inputs, machine and cache state. For local feedback, `--run --fast` uses an executable `scripts/test-fast` or falls back to the full check. Select affected tests only when dependencies are known. Run all checks for shared or unknown changes and before merge. Never silently skip steps or retry flakes. On private repos, keep CI on `pull_request` (skip draft PRs; iterate locally before marking ready) plus `workflow_dispatch` rather than double-running pure-test CI on `push: main`, use `ubuntu-slim` for lightweight/glue/non-Docker/non-browser jobs and `ubuntu-latest` for browser/Docker/heavy compute, avoid over-sharding short (<3–4 min) suites, path-filter heavy browser/Docker/polyglot lanes, set Dependabot to `monthly` (`open-pull-requests-limit: 1`), and ship `.greptile/config.json` (`strictness: 2`, `commentTypes: ["logic", "syntax"]`, `autoReview: ["open"]`, `triggerOnDrafts: false`). Split CI into parallel `checks` and isolated browser/E2E shards (`--only-shell chromium` when headless-shell suffices, browser caching when measured faster, configurable `E2E_PORT`, `fullyParallel: true`, `retries: 0`, shard-completeness guard) only when suites genuinely exceed ~3–4 minutes, move heavy mutation/fuzz/reproducibility/secondary-browser/cross-OS/release suites to tags or `workflow_dispatch`, and end conditional or sharded CI with a fail-closed always-run gate job.

## Tooling

Copy the matching configs from `tooling/<language>/` in mattpjohnston/repo-seed. Warnings are errors in CI.

- TypeScript: oxc (oxfmt + oxlint, type-aware) and strict `tsc` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`). Add `noImplicitReturns`, `noPropertyAccessFromIndexSignature` and `verbatimModuleSyntax` as repo-rules already requires.
- Python: uv, ruff (format + lint, broad rule set) and ty (strict), all in CI.
- Rust: rustfmt, clippy `-D warnings` with pedantic, cargo deny.
- Go: gofmt/gofumpt, golangci-lint (strict set), go vet.
- C/C++: clang-format, clang-tidy with warnings as errors, `-Wall -Wextra -Werror`, and sanitizers in tests.

Read [docs/PRODUCT.md](docs/PRODUCT.md), [docs/DESIGN.md](docs/DESIGN.md), and [docs/SECURITY.md](docs/SECURITY.md) for product scope, design bar, and threat model.

---

# ClearSky Aurora (BP-2027-002) — Product & Build Spec

## Scope
This repository implements **ONLY Brief #3 — ClearSky Aurora** from the Drop 1 candidates brief (`2026-12-28-drop-1-candidates.md`). Do NOT implement Brief #1 (CapShock Live) or Brief #2 (PressReady).

## Product & Platform Rules (from cf-saas-starter)
- **Package manager & runtime:** `pnpm` + `pnpm-lock.yaml` + Node 24 LTS. Do not commit `package-lock.json`.
- **Cloudflare Workers:** Deploy with `pnpm exec wrangler deploy`. Run `pnpm run types` (`wrangler types`) after any binding change in `wrangler.jsonc`. `cf` CLI (`1.4.0` on `ws`) is available if Cloudflare resource management is needed.
- **No paid services beyond Cloudflare Workers Paid and Stripe.**
- **Public pages:** Show only the brand (**ClearSky Aurora**) and its `support@` contact address (e.g. `support@clearsky-aurora.uk`). Never name Matt or describe how the business is run.
- **Stripe Test Mode ONLY:** Use `env.STRIPE_TEST_SECRET_KEY` ONLY and reject any non-`sk_test_` key. Never mix Stripe test and live mode. Never use live Stripe keys or custom production domains in staging preview.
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
  - Deploy staging preview with `pnpm exec wrangler deploy` (`STRIPE_TEST_SECRET_KEY` is already configured as a Worker secret on `clearsky-aurora`).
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
4. **Day-1 Payment Hook (Stripe Test Mode Checkout, Zero Account Wall):**
   - One-tap **"Alert me only when skies are clear"** CTA opening Dual-Gate Clear-Sky Alerts drawer (up to 5 pins, aurora threshold %, max cloud % <= 25%, alert channel).
   - `POST /api/checkout` supporting `plan: "season_pass"` (£9 one-time Winter 2026/27 Season Pass) and `plan: "monthly_alerts"` (£5/mo Dual-Gate Clear-Sky Alerts) via Stripe Checkout Sessions API using `env.STRIPE_TEST_SECRET_KEY` (strict `sk_test_` guard), plus `/checkout/success` and `/checkout/cancel` handling.
