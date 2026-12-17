// Agent presence/health rules, shared by the Worker and the dashboard.

/** What an agent reports about itself in a heartbeat. */
export const AGENT_STATUSES = ["idle", "working", "offline"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** What the dashboard shows (derived from the reported status and heartbeat age). */
export type AgentHealth = "online" | "idle" | "working" | "stale" | "offline";

/** An agent is "stale" after missing 1.5 heartbeats and "offline" after missing 3. */
export const STALE_FACTOR = 1.5;
export const OFFLINE_FACTOR = 3;

export interface PresenceInput {
	status: AgentStatus;
	lastSeen: number | null;
	heartbeatIntervalSec: number;
}

export function offlineDeadline(lastSeen: number, intervalSec: number): number {
	return lastSeen + intervalSec * 1000 * OFFLINE_FACTOR;
}

export function staleDeadline(lastSeen: number, intervalSec: number): number {
	return lastSeen + intervalSec * 1000 * STALE_FACTOR;
}

export function computeHealth(a: PresenceInput, now = Date.now()): AgentHealth {
	if (a.status === "offline" || a.lastSeen == null) return "offline";
	if (now >= offlineDeadline(a.lastSeen, a.heartbeatIntervalSec)) return "offline";
	if (now >= staleDeadline(a.lastSeen, a.heartbeatIntervalSec)) return "stale";
	if (a.status === "working") return "working";
	if (a.status === "idle") return "idle";
	return "online";
}

export function clampInterval(sec: unknown, fallback: number): number {
	const n = typeof sec === "number" ? sec : Number(sec);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(3600, Math.max(10, Math.round(n)));
}
