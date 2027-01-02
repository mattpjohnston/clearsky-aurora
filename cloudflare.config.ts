import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "clearsky-aurora",
    compatibilityDate: "2026-12-28",
    entrypoint: "src/index.ts",
    workersDev: true,
    env: {
      SKY: bindings.r2({ name: "clearsky-aurora-observations" }),
      WAITLIST_LIMITER: bindings.rateLimit({
        namespace: "2027002",
        simple: { limit: 10, period: 60 },
      }),
    },
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    observability: {
      enabled: true,
    },
  },
});
