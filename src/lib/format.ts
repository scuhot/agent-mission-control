import type { AgentHealth, CardColumn, CardPriority, EventCategory } from "../../shared/types";

export const COLUMNS: { id: CardColumn; label: string; accent: string }[] = [
	{ id: "backlog", label: "Backlog", accent: "bg-ink-400" },
	{ id: "todo", label: "To Do", accent: "bg-sky-400" },
	{ id: "in_progress", label: "In Progress", accent: "bg-cyan-400" },
	{ id: "review", label: "Review", accent: "bg-violet-400" },
	{ id: "done", label: "Done", accent: "bg-emerald-400" },
];

export const columnLabel = (c: CardColumn) => COLUMNS.find((x) => x.id === c)?.label ?? c;

export const HEALTH: Record<AgentHealth, { label: string; color: string; text: string; dot: string }> = {
	working: { label: "Working", color: "#22d3ee", text: "text-cyan-300", dot: "bg-cyan-400" },
	online: { label: "Online", color: "#38bdf8", text: "text-sky-300", dot: "bg-sky-400" },
	idle: { label: "Idle", color: "#fbbf24", text: "text-amber-300", dot: "bg-amber-400" },
	stale: { label: "Stale", color: "#fb923c", text: "text-orange-300", dot: "bg-orange-400" },
	offline: { label: "Offline", color: "#4b5563", text: "text-ink-400", dot: "bg-ink-500" },
};

export const PRIORITY: Record<CardPriority, { label: string; cls: string }> = {
	low: { label: "Low", cls: "text-ink-300 bg-white/5 ring-white/10" },
	medium: { label: "Medium", cls: "text-sky-300 bg-sky-400/10 ring-sky-400/20" },
	high: { label: "High", cls: "text-amber-300 bg-amber-400/10 ring-amber-400/20" },
	urgent: { label: "Urgent", cls: "text-rose-300 bg-rose-400/10 ring-rose-400/25" },
};

export const CATEGORIES: { id: EventCategory; label: string }[] = [
	{ id: "task", label: "Tasks" },
	{ id: "agent", label: "Agent status" },
	{ id: "heartbeat", label: "Heartbeats" },
	{ id: "webhook", label: "Webhooks" },
	{ id: "form", label: "Forms" },
	{ id: "auth", label: "Auth & keys" },
	{ id: "system", label: "System" },
];

export function relTime(ts: number | null | undefined, now = Date.now()): string {
	if (!ts) return "never";
	const s = Math.round((now - ts) / 1000);
	if (s < 5) return "just now";
	if (s < 60) return `${s}s ago`;
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.round(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.round(h / 24)}d ago`;
}

/** Local wall-clock time with milliseconds, e.g. 14:03:22.481 */
export function clockMs(ts: number): string {
	const d = new Date(ts);
	const p = (n: number, w = 2) => String(n).padStart(w, "0");
	return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function dayLabel(ts: number): string {
	const d = new Date(ts);
	const today = new Date();
	const y = new Date();
	y.setDate(today.getDate() - 1);
	if (d.toDateString() === today.toDateString()) return "Today";
	if (d.toDateString() === y.toDateString()) return "Yesterday";
	return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function cx(...parts: (string | false | null | undefined)[]): string {
	return parts.filter(Boolean).join(" ");
}

export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}
