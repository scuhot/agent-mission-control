import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computeHealth, clampInterval } from "../shared/presence";
import type { MissionControl } from "../worker/mission-control";
import { api, createKey, j, login, mainStub } from "./helpers";

describe("presence rules (unit)", () => {
	const base = { status: "working" as const, lastSeen: 0, heartbeatIntervalSec: 60 };
	it("derives health from heartbeat age", () => {
		expect(computeHealth(base, 30_000)).toBe("working");
		expect(computeHealth({ ...base, status: "idle" }, 30_000)).toBe("idle");
		expect(computeHealth(base, 90_000)).toBe("stale"); // 1.5x interval
		expect(computeHealth(base, 180_000)).toBe("offline"); // 3x interval
		expect(computeHealth({ ...base, lastSeen: null }, 0)).toBe("offline");
		expect(computeHealth({ ...base, status: "offline" }, 1)).toBe("offline");
	});
	it("clamps intervals", () => {
		expect(clampInterval(1, 60)).toBe(10);
		expect(clampInterval(99999, 60)).toBe(3600);
		expect(clampInterval("abc", 60)).toBe(60);
	});
});

describe("heartbeats and offline detection", () => {
	it("auto-registers on first heartbeat and reports health", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		const res = await api("/api/agents/hb-auto/heartbeat", { method: "POST", key, body: { status: "working", task: "Indexing docs" } });
		expect(res.status).toBe(200);
		const data = await j(res);
		expect(data.agent).toMatchObject({ name: "hb-auto", status: "working", health: "working", task: "Indexing docs" });
		expect(data.nextHeartbeatInSec).toBe(60);
	});

	it("logs status/task changes but not routine heartbeats", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		await api("/api/agents", { method: "POST", key, body: { name: "hb-quiet", heartbeatIntervalSec: 30 } });
		for (let i = 0; i < 5; i++) await api("/api/agents/hb-quiet/heartbeat", { method: "POST", key, body: { status: "idle" } });
		const { events } = await j(await api("/api/events?agent=hb-quiet&limit=100", { cookie }));
		const types = events.map((e: { type: string }) => e.type);
		expect(types.filter((t: string) => t === "agent.online")).toHaveLength(1);
		expect(types).not.toContain("heartbeat");
		expect(events.every((e: { iso: string; ts: number }) => new Date(e.iso).getTime() === e.ts)).toBe(true);
	});

	it("marks agents offline from the alarm after 3 missed intervals", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		const hb = await j(await api("/api/agents/hb-sleepy/heartbeat", { method: "POST", key, body: { status: "working", task: "Long job", heartbeatIntervalSec: 10 } }));
		const id = hb.agent.id as string;
		const stub = mainStub(env);

		// An alarm is scheduled no later than the offline deadline.
		const alarmAt = await runInDurableObject(stub, (_i: MissionControl, state) => state.storage.getAlarm());
		expect(alarmAt).not.toBeNull();
		expect(alarmAt!).toBeLessThanOrEqual(Date.now() + 31_000 + 1000);

		// Pretend the last heartbeat was 31 seconds ago, then fire the alarm.
		await runInDurableObject(stub, (_i: MissionControl, state) => {
			state.storage.sql.exec("UPDATE agents SET last_seen = ? WHERE id = ?", Date.now() - 31_000, id);
		});
		expect(await runDurableObjectAlarm(stub)).toBe(true);

		const { agents } = await j(await api("/api/agents", { key }));
		const agent = agents.find((a: { id: string }) => a.id === id);
		expect(agent.status).toBe("offline");
		expect(agent.health).toBe("offline");

		const { events } = await j(await api(`/api/events?agent=${id}&category=agent`, { cookie }));
		expect(events[0].type).toBe("agent.offline");

		// A new heartbeat brings it back online with one event.
		await api("/api/agents/hb-sleepy/heartbeat", { method: "POST", key, body: { status: "idle" } });
		const again = await j(await api(`/api/events?agent=${id}&category=agent`, { cookie }));
		expect(again.events[0].type).toBe("agent.online");
	});

	it("shows stale agents between 1.5x and 3x the interval", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		const hb = await j(await api("/api/agents/hb-stale/heartbeat", { method: "POST", key, body: { status: "idle", heartbeatIntervalSec: 20 } }));
		await runInDurableObject(mainStub(env), (_i: MissionControl, state) => {
			state.storage.sql.exec("UPDATE agents SET last_seen = ? WHERE id = ?", Date.now() - 35_000, hb.agent.id);
		});
		const { agents } = await j(await api("/api/agents", { key }));
		expect(agents.find((a: { id: string }) => a.id === hb.agent.id).health).toBe("stale");
	});

	it("summarizes heartbeats and prunes old events", async () => {
		const cookie = await login();
		const key = await createKey(cookie);
		await api("/api/agents/hb-summary/heartbeat", { method: "POST", key, body: {} });
		const stub = mainStub(env);
		const pruned = await runInDurableObject(stub, (instance: MissionControl, state) => {
			state.storage.sql.exec(
				"INSERT INTO events (id, ts, category, type, level, summary) VALUES ('ev_old', ?, 'system', 'old', 'info', 'ancient')",
				Date.now() - 40 * 24 * 3600 * 1000,
			);
			state.storage.kv.put("hb_summary_at", 0);
			state.storage.kv.put("pruned_at", 0);
			return instance.pruneEvents();
		});
		expect(pruned).toBeGreaterThanOrEqual(1);
		await runInDurableObject(stub, (instance: MissionControl) => instance.alarm());
		const { events } = await j(await api("/api/events?category=heartbeat", { cookie }));
		expect(events[0].type).toBe("heartbeat.summary");
		expect(events[0].data.perAgent["hb-summary"]).toBeGreaterThanOrEqual(1);
	});
});
