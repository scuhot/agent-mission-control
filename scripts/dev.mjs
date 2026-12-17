// Runs `wrangler dev` (API + Durable Object on :8787) and Vite (UI on :5173) together.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

// wrangler needs the assets directory to exist even before the first build.
if (!existsSync("dist/client")) {
	mkdirSync("dist/client", { recursive: true });
	writeFileSync("dist/client/index.html", "<!doctype html><p>Run the UI at http://localhost:5173</p>");
}
if (!existsSync(".dev.vars")) {
	console.warn("\n[dev] No .dev.vars found. Copy .dev.vars.example to .dev.vars and set ADMIN_PASSWORD.\n");
}

const procs = [
	spawn("npx", ["wrangler", "dev", "--port", "8787"], { stdio: "inherit", shell: process.platform === "win32" }),
	spawn("npx", ["vite"], { stdio: "inherit", shell: process.platform === "win32" }),
];
const stop = () => procs.forEach((p) => p.kill("SIGINT"));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
procs.forEach((p) => p.on("exit", (code) => { if (code) { stop(); process.exit(code); } }));
