import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				bindings: {
					ADMIN_PASSWORD: "correct horse battery staple",
					SESSION_SECRET: "",
					FORM_RATE_LIMIT_PER_MINUTE: "5",
					WEBHOOK_MAX_BODY_BYTES: "4096",
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.spec.ts"],
	},
});
