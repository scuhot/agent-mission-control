import { describe, expect, it } from "vitest";
import { positionForIndex } from "../worker/lib/kanban";
import { api, createKey, j, login } from "./helpers";

describe("card ordering (unit)", () => {
	it("computes fractional positions", () => {
		expect(positionForIndex([], 0)).toBe(1024);
		expect(positionForIndex([1024, 2048], 0)).toBe(0);
		expect(positionForIndex([1024, 2048], 1)).toBe(1536);
		expect(positionForIndex([1024, 2048], undefined)).toBe(3072);
		expect(positionForIndex([1, 1 + 1e-9], 1)).toBeNull();
	});
});

describe("kanban API", () => {
	it("creates, updates, moves, assigns and comments with optimistic concurrency", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		await api("/api/agents", { method: "POST", key, body: { name: "kb-writer" } });

		const created = await j(await api("/api/cards", { method: "POST", key, body: { title: "Write docs", column: "todo", labels: ["docs"], agentId: "kb-writer" } }));
		const card = created.card;
		expect(card).toMatchObject({ title: "Write docs", column: "todo", version: 1, createdBy: "kb-writer", source: "agent" });

		const updated = await j(await api(`/api/cards/${card.id}`, { method: "PATCH", key, body: { version: 1, description: "v2" } }));
		expect(updated.card.version).toBe(2);

		// A client still holding version 1 gets a 409 with the current card.
		const stale = await api(`/api/cards/${card.id}`, { method: "PATCH", key, body: { version: 1, title: "Lost update" } });
		expect(stale.status).toBe(409);
		const conflict = await j(stale);
		expect(conflict.error).toBe("version_conflict");
		expect(conflict.current.version).toBe(2);
		expect(conflict.current.title).toBe("Write docs");

		// Version is required.
		expect((await api(`/api/cards/${card.id}`, { method: "PATCH", key, body: { title: "x" } })).status).toBe(400);

		const moved = await j(await api(`/api/cards/${card.id}/move`, { method: "POST", key, body: { version: 2, column: "in_progress" } }));
		expect(moved.card).toMatchObject({ column: "in_progress", version: 3 });
		expect((await api(`/api/cards/${card.id}/move`, { method: "POST", key, body: { version: 2, column: "done" } })).status).toBe(409);

		const assigned = await j(await api(`/api/cards/${card.id}/assign`, { method: "POST", key, body: { version: 3, assignee: "kb-writer" } }));
		expect(assigned.card.assignee).toMatch(/^agt_/);

		const comment = await api(`/api/cards/${card.id}/comments`, { method: "POST", key, body: { body: "Draft ready", agentId: "kb-writer" } });
		expect(comment.status).toBe(201);
		const full = await j(await api(`/api/cards/${card.id}`, { key }));
		expect(full.comments).toHaveLength(1);
		expect(full.comments[0].author).toBe("kb-writer");
		expect(full.card.commentCount).toBe(1);

		const { events } = await j(await api(`/api/events?category=task&q=${encodeURIComponent("Write docs")}`, { cookie }));
		const types = events.map((e: { type: string }) => e.type);
		expect(types).toEqual(expect.arrayContaining(["card.created", "card.updated", "card.moved", "card.assigned", "card.commented"]));
	});

	it("orders cards inside a column by index", async () => {
		const cookie = await login();
		const mk = async (title: string) => (await j(await api("/api/cards", { method: "POST", cookie, body: { title, column: "review" } }))).card;
		const a = await mk("order-a");
		await mk("order-b");
		const c = await mk("order-c");
		await api(`/api/cards/${c.id}/move`, { method: "POST", cookie, body: { version: c.version, column: "review", index: 0 } });
		const { cards } = await j(await api("/api/cards?column=review", { cookie }));
		const titles = cards.map((x: { title: string }) => x.title).filter((t: string) => t.startsWith("order-"));
		expect(titles).toEqual(["order-c", "order-a", "order-b"]);
		expect(a.version).toBe(1);
	});

	it("validates input", async () => {
		const cookie = await login();
		expect((await api("/api/cards", { method: "POST", cookie, body: {} })).status).toBe(400);
		expect((await api("/api/cards", { method: "POST", cookie, body: { title: "x", column: "nope" } })).status).toBe(400);
		expect((await api("/api/cards/card_missing", { cookie })).status).toBe(404);
	});
});
