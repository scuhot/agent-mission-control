import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../worker/lib/crypto";
import type { MissionControl } from "../worker/mission-control";
import { api, j, login, mainStub } from "./helpers";

describe("API keys", () => {
	it("returns the token once and stores only its SHA-256 hash", async () => {
		const cookie = await login();
		const res = await api("/api/keys", { method: "POST", cookie, body: { name: "ci-bot" } });
		expect(res.status).toBe(201);
		const { token, key } = await j(res);
		expect(token).toMatch(/^amc_[A-Za-z0-9_-]{32}$/);
		expect(key.prefix).toBe(token.slice(0, 10));

		const list = await j(await api("/api/keys", { cookie }));
		const listed = list.keys.find((k: { id: string }) => k.id === key.id);
		expect(listed).toBeDefined();
		expect(JSON.stringify(list)).not.toContain(token);
		expect(listed.hash).toBeUndefined();

		const stored = await runInDurableObject(mainStub(env), (_i: MissionControl, state) =>
			state.storage.sql.exec<{ hash: string }>("SELECT hash FROM api_keys WHERE id = ?", key.id).one(),
		);
		expect(stored.hash).toBe(await sha256Hex(token));
		expect(stored.hash).not.toContain(token);
	});

	it("authenticates Bearer requests, tracks last use and can be revoked", async () => {
		const cookie = await login();
		const { token, key } = await j(await api("/api/keys", { method: "POST", cookie, body: { name: "worker" } }));

		expect((await api("/api/cards")).status).toBe(401);
		expect((await api("/api/cards", { key: "amc_not-a-real-key" })).status).toBe(401);
		const ok = await api("/api/cards", { key: token });
		expect(ok.status).toBe(200);

		const after = await j(await api("/api/keys", { cookie }));
		expect(after.keys.find((k: { id: string }) => k.id === key.id).lastUsedAt).toBeTypeOf("number");

		// API keys never grant admin-only routes.
		expect((await api("/api/keys", { key: token })).status).toBe(401);

		const revoked = await api(`/api/keys/${key.id}`, { method: "DELETE", cookie });
		expect(revoked.status).toBe(200);
		expect((await j(revoked)).key.revokedAt).toBeTypeOf("number");
		expect((await api("/api/cards", { key: token })).status).toBe(401);
	});

	it("attributes actions to the agent bound to a key and blocks heartbeats for other agents", async () => {
		const cookie = await login();
		await api("/api/agents", { method: "POST", cookie, body: { name: "bound-bot" } });
		await api("/api/agents", { method: "POST", cookie, body: { name: "someone-else" } });
		const token = (await j(await api("/api/keys", { method: "POST", cookie, body: { name: "bound", agentId: "bound-bot" } }))).token;

		const card = await j(await api("/api/cards", { method: "POST", key: token, body: { title: "Bound card" } }));
		expect(card.card.createdBy).toBe("bound-bot");
		expect((await api("/api/agents/someone-else/heartbeat", { method: "POST", key: token, body: {} })).status).toBe(403);
		expect((await api("/api/agents/bound-bot/heartbeat", { method: "POST", key: token, body: {} })).status).toBe(200);
	});
});
