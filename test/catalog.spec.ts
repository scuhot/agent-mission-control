import { describe, expect, it } from "vitest";
import { ROUTES, matchRoute } from "../worker/routes";
import { api, j } from "./helpers";

describe("action catalog", () => {
	it("is generated from the route table", async () => {
		const res = await api("/api/catalog");
		expect(res.status).toBe(200);
		const data = await j(res);
		const ids = data.actions.map((a: { id: string }) => a.id);
		expect(ids).toEqual(ROUTES.filter((r) => r.agentAction).map((r) => r.id));
		const hb = data.actions.find((a: { id: string }) => a.id === "heartbeat");
		expect(hb.curl).toContain("curl -X POST 'https://amc.example.com/api/agents/researcher/heartbeat'");
		expect(hb.curl).toContain("Authorization: Bearer $AMC_API_KEY");
	});

	it("produces an OpenAPI document covering every route", async () => {
		const doc = await j(await api("/api/openapi.json"));
		expect(doc.openapi).toBe("3.1.0");
		const ops = Object.values(doc.paths as Record<string, Record<string, unknown>>).flatMap((p) => Object.keys(p));
		expect(ops).toHaveLength(ROUTES.length);
		expect(doc.paths["/api/cards/{id}/move"].post.requestBody.content["application/json"].schema.required).toEqual(["version", "column"]);
	});

	it("matches routes and reports wrong methods", () => {
		const m = matchRoute("POST", "/api/agents/bot-1/heartbeat");
		expect(m && m !== "method" && m.params.agent).toBe("bot-1");
		expect(matchRoute("PUT", "/api/cards")).toBe("method");
		expect(matchRoute("GET", "/api/nope")).toBeNull();
	});

	it("rejects unknown API routes in the Worker", async () => {
		expect((await api("/api/does-not-exist")).status).toBe(404);
		expect((await api("/api/health", { method: "POST" })).status).toBe(405);
	});
});
