import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "clearsky-aurora",
		compatibilityDate: "2026-12-28",
		entrypoint: "src/index.ts",
		workersDev: true,
		observability: {
			enabled: true,
		},
	},
});
