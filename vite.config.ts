import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The SPA builds into dist/client, which wrangler serves via Workers Static Assets.
// In development, `npm run dev` runs Vite (UI with hot reload) and `wrangler dev` (API on :8787) side by side.
export default defineConfig({
	plugins: [react(), tailwindcss()],
	build: {
		outDir: "dist/client",
		emptyOutDir: true,
		sourcemap: false,
	},
	server: {
		port: 5173,
		proxy: {
			"/api": { target: "http://127.0.0.1:8787", changeOrigin: false, ws: true },
			"/hooks": { target: "http://127.0.0.1:8787", changeOrigin: false },
			"/mcp": { target: "http://127.0.0.1:8787", changeOrigin: false },
		},
	},
});
