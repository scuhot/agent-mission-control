// Live dashboard state: one snapshot from /api/state, then deltas over the WebSocket.
// If the socket drops, the store polls /api/state every 10 s and keeps retrying the socket with backoff.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Agent, Card, FeedEvent, RealtimeMessage, StateSnapshot } from "../../shared/types";
import { computeHealth } from "../../shared/presence";
import { api } from "./api";

export type ConnectionMode = "connecting" | "live" | "polling";

interface Store {
	agents: Agent[];
	cards: Card[];
	events: FeedEvent[];
	mode: ConnectionMode;
	loaded: boolean;
	/** Server clock offset so health rings tick correctly even if the local clock is off. */
	now: number;
	refresh: () => Promise<void>;
	upsertCard: (c: Card) => void;
	removeCard: (id: string) => void;
	upsertAgent: (a: Agent) => void;
	removeAgent: (id: string) => void;
	subscribe: (fn: (e: FeedEvent) => void) => () => void;
}

const Ctx = createContext<Store | null>(null);

const POLL_MS = 10_000;
const MAX_EVENTS = 200;

export function StoreProvider({ children }: { children: ReactNode }) {
	const [agents, setAgents] = useState<Agent[]>([]);
	const [cards, setCards] = useState<Card[]>([]);
	const [events, setEvents] = useState<FeedEvent[]>([]);
	const [mode, setMode] = useState<ConnectionMode>("connecting");
	const [loaded, setLoaded] = useState(false);
	const [offset, setOffset] = useState(0);
	const [tick, setTick] = useState(Date.now());
	const listeners = useRef(new Set<(e: FeedEvent) => void>());

	const refresh = useCallback(async () => {
		const s = await api<StateSnapshot>("/api/state");
		setOffset(s.serverTime - Date.now());
		setAgents(s.agents);
		setCards(s.cards);
		setEvents(s.events);
		setLoaded(true);
	}, []);

	const upsertCard = useCallback((c: Card) => {
		setCards((prev) => {
			const i = prev.findIndex((x) => x.id === c.id);
			if (i === -1) return [...prev, c];
			if (prev[i].version > c.version) return prev; // never go backwards
			const next = prev.slice();
			next[i] = c;
			return next;
		});
	}, []);
	const removeCard = useCallback((id: string) => setCards((prev) => prev.filter((c) => c.id !== id)), []);
	const upsertAgent = useCallback((a: Agent) => {
		setAgents((prev) => {
			const i = prev.findIndex((x) => x.id === a.id);
			if (i === -1) return [...prev, a].sort((x, y) => x.desk - y.desk);
			const next = prev.slice();
			next[i] = a;
			return next;
		});
	}, []);
	const removeAgent = useCallback((id: string) => setAgents((prev) => prev.filter((a) => a.id !== id)), []);

	const handle = useCallback(
		(msg: RealtimeMessage) => {
			switch (msg.type) {
				case "hello":
					setOffset(msg.serverTime - Date.now());
					break;
				case "event":
					setEvents((prev) => (prev.some((e) => e.id === msg.event.id) ? prev : [msg.event, ...prev].slice(0, MAX_EVENTS)));
					listeners.current.forEach((fn) => fn(msg.event));
					break;
				case "agent":
					upsertAgent(msg.agent);
					break;
				case "agent_deleted":
					removeAgent(msg.id);
					break;
				case "card":
					upsertCard(msg.card);
					break;
				case "card_deleted":
					removeCard(msg.id);
					break;
			}
		},
		[upsertAgent, removeAgent, upsertCard, removeCard],
	);

	// WebSocket with reconnect + polling fallback.
	useEffect(() => {
		let ws: WebSocket | null = null;
		let stopped = false;
		let retry = 0;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		let pollTimer: ReturnType<typeof setInterval> | undefined;
		let pingTimer: ReturnType<typeof setInterval> | undefined;

		const startPolling = () => {
			if (pollTimer) return;
			setMode("polling");
			pollTimer = setInterval(() => refresh().catch(() => undefined), POLL_MS);
		};
		const stopPolling = () => {
			if (pollTimer) clearInterval(pollTimer);
			pollTimer = undefined;
		};

		const connect = () => {
			if (stopped) return;
			const proto = location.protocol === "https:" ? "wss:" : "ws:";
			ws = new WebSocket(`${proto}//${location.host}/api/ws`);
			ws.onopen = () => {
				retry = 0;
				stopPolling();
				setMode("live");
				refresh().catch(() => undefined); // resync anything missed while disconnected
				pingTimer = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 25_000);
			};
			ws.onmessage = (ev) => {
				if (ev.data === "pong") return;
				try {
					handle(JSON.parse(ev.data as string) as RealtimeMessage);
				} catch {
					// ignore malformed frames
				}
			};
			ws.onclose = () => {
				if (pingTimer) clearInterval(pingTimer);
				if (stopped) return;
				startPolling();
				const delay = Math.min(30_000, 1000 * 2 ** retry++) + Math.random() * 500;
				retryTimer = setTimeout(connect, delay);
			};
		};

		refresh()
			.catch(() => undefined)
			.finally(connect);
		return () => {
			stopped = true;
			clearTimeout(retryTimer);
			stopPolling();
			if (pingTimer) clearInterval(pingTimer);
			ws?.close();
		};
	}, [refresh, handle]);

	// 1 s clock so health rings and "last seen" labels stay current between updates.
	useEffect(() => {
		const t = setInterval(() => setTick(Date.now()), 1000);
		return () => clearInterval(t);
	}, []);

	const now = tick + offset;
	const liveAgents = useMemo(
		() => agents.map((a) => ({ ...a, health: computeHealth({ status: a.status, lastSeen: a.lastSeen, heartbeatIntervalSec: a.heartbeatIntervalSec }, now) })),
		[agents, now],
	);

	const subscribe = useCallback((fn: (e: FeedEvent) => void) => {
		listeners.current.add(fn);
		return () => {
			listeners.current.delete(fn);
		};
	}, []);

	const value: Store = { agents: liveAgents, cards, events, mode, loaded, now, refresh, upsertCard, removeCard, upsertAgent, removeAgent, subscribe };
	return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
	const s = useContext(Ctx);
	if (!s) throw new Error("useStore outside StoreProvider");
	return s;
}
