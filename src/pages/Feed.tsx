import { AnimatePresence, motion } from "framer-motion";
import { Activity, Bot, ChevronRight, ClipboardList, FileInput, HeartPulse, KeyRound, Loader2, Search, Server, Webhook } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { EventCategory, FeedEvent } from "../../shared/types";
import { Button, EmptyState, PageHeader } from "../components/ui";
import { api } from "../lib/api";
import { CATEGORIES, clockMs, cx, dayLabel } from "../lib/format";
import { useStore } from "../lib/store";

const ICONS: Record<EventCategory, ReactNode> = {
	task: <ClipboardList size={14} />,
	agent: <Bot size={14} />,
	heartbeat: <HeartPulse size={14} />,
	webhook: <Webhook size={14} />,
	form: <FileInput size={14} />,
	auth: <KeyRound size={14} />,
	system: <Server size={14} />,
};

const LEVEL: Record<string, string> = {
	info: "text-ink-300 bg-white/[0.04] ring-white/10",
	success: "text-emerald-300 bg-emerald-400/10 ring-emerald-400/20",
	warning: "text-amber-300 bg-amber-400/10 ring-amber-400/20",
	error: "text-rose-300 bg-rose-400/10 ring-rose-400/20",
};

export function FeedPage() {
	const { agents, subscribe } = useStore();
	const [cats, setCats] = useState<EventCategory[]>([]);
	const [agent, setAgent] = useState("");
	const [q, setQ] = useState("");
	const [query, setQuery] = useState("");
	const [events, setEvents] = useState<FeedEvent[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [expanded, setExpanded] = useState<string | null>(null);
	const filtersRef = useRef({ cats, agent, query });
	filtersRef.current = { cats, agent, query };

	// Debounce the search box.
	useEffect(() => {
		const t = setTimeout(() => setQuery(q.trim()), 300);
		return () => clearTimeout(t);
	}, [q]);

	const buildUrl = useCallback(
		(before?: string | null) => {
			const p = new URLSearchParams({ limit: "50" });
			if (cats.length) p.set("category", cats.join(","));
			if (agent) p.set("agent", agent);
			if (query) p.set("q", query);
			if (before) p.set("before", before);
			return `/api/events?${p}`;
		},
		[cats, agent, query],
	);

	useEffect(() => {
		const ctrl = new AbortController();
		setLoading(true);
		api<{ events: FeedEvent[]; nextCursor: string | null }>(buildUrl(), { signal: ctrl.signal })
			.then((r) => {
				setEvents(r.events);
				setCursor(r.nextCursor);
			})
			.catch(() => undefined)
			.finally(() => setLoading(false));
		return () => ctrl.abort();
	}, [buildUrl]);

	// Live events that match the current filters are prepended.
	useEffect(
		() =>
			subscribe((e) => {
				const f = filtersRef.current;
				if (f.cats.length && !f.cats.includes(e.category)) return;
				if (f.agent && e.agentId !== f.agent) return;
				if (f.query && !`${e.summary} ${JSON.stringify(e.data)} ${e.actor}`.toLowerCase().includes(f.query.toLowerCase())) return;
				setEvents((prev) => (prev.some((x) => x.id === e.id) ? prev : [e, ...prev]));
			}),
		[subscribe],
	);

	const loadMore = async () => {
		if (!cursor) return;
		setLoading(true);
		try {
			const r = await api<{ events: FeedEvent[]; nextCursor: string | null }>(buildUrl(cursor));
			setEvents((prev) => [...prev, ...r.events]);
			setCursor(r.nextCursor);
		} finally {
			setLoading(false);
		}
	};

	const toggleCat = (c: EventCategory) => setCats((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));

	let lastDay = "";
	return (
		<div className="mx-auto max-w-5xl">
			<PageHeader title="Activity" subtitle="Every event, timestamped to the millisecond. Heartbeats are summarized hourly so the feed stays readable." />

			<div className="panel mb-5 space-y-3 p-4">
				<div className="flex flex-wrap gap-2">
					<div className="relative min-w-[220px] flex-1">
						<Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
						<input className="input pl-9" placeholder="Search summaries and payloads…" value={q} onChange={(e) => setQ(e.target.value)} />
					</div>
					<select className="input w-48" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Filter by agent">
						<option value="">All agents</option>
						{agents.map((a) => (
							<option key={a.id} value={a.id}>
								{a.emoji} {a.name}
							</option>
						))}
					</select>
				</div>
				<div className="flex flex-wrap gap-1.5">
					{CATEGORIES.map((c) => {
						const on = cats.includes(c.id);
						return (
							<button
								key={c.id}
								onClick={() => toggleCat(c.id)}
								className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ring-1 transition", on ? "bg-cyan-400/15 text-cyan-200 ring-cyan-400/30" : "bg-white/[0.03] text-ink-300 ring-white/10 hover:text-ink-100")}
							>
								{ICONS[c.id]} {c.label}
							</button>
						);
					})}
					{(cats.length > 0 || agent || q) && (
						<button
							className="px-2 text-xs text-ink-400 hover:text-ink-100"
							onClick={() => {
								setCats([]);
								setAgent("");
								setQ("");
							}}
						>
							Clear
						</button>
					)}
				</div>
			</div>

			{events.length === 0 && !loading ? (
				<EmptyState icon={<Activity size={18} />} title="No events match">
					Try clearing the filters, or send a heartbeat, a webhook, or a form submission.
				</EmptyState>
			) : (
				<div className="panel divide-y divide-white/[0.04] overflow-hidden">
					<AnimatePresence initial={false}>
						{events.map((e) => {
							const day = dayLabel(e.ts);
							const showDay = day !== lastDay;
							lastDay = day;
							const a = agents.find((x) => x.id === e.agentId);
							const open = expanded === e.id;
							return (
								<motion.div key={e.id} layout="position" initial={{ opacity: 0, backgroundColor: "rgba(34,211,238,0.08)" }} animate={{ opacity: 1, backgroundColor: "rgba(0,0,0,0)" }} transition={{ duration: 1.2 }}>
									{showDay && <div className="bg-ink-850/80 px-4 py-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-400">{day}</div>}
									<button className="flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-white/[0.02]" onClick={() => setExpanded(open ? null : e.id)}>
										<span className={cx("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1", LEVEL[e.level] ?? LEVEL.info)}>{ICONS[e.category]}</span>
										<div className="min-w-0 flex-1">
											<p className="text-sm text-ink-100">{e.summary}</p>
											<p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-ink-500">
												<span className="font-mono text-ink-400" title={e.iso}>
													{clockMs(e.ts)}
												</span>
												<span>·</span>
												<span>{e.category}</span>
												<span className="font-mono">{e.type}</span>
												{a && (
													<span className="text-ink-300">
														· {a.emoji} {a.name}
													</span>
												)}
												{!a && e.actor && <span>· {e.actor}</span>}
												{isMcp(e.data) && <span className="rounded bg-violet-400/10 px-1 text-violet-300 ring-1 ring-violet-400/20">MCP</span>}
											</p>
										</div>
										<ChevronRight size={15} className={cx("mt-1 shrink-0 text-ink-500 transition", open && "rotate-90")} />
									</button>
									<AnimatePresence>
										{open && (
											<motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
												<div className="space-y-2 px-4 pb-4 pl-14">
													<div className="font-mono text-[11px] text-ink-400">
														{e.iso} · {e.id}
														{e.cardId && ` · card ${e.cardId}`}
													</div>
													{e.data != null && (
														<pre className="max-h-80 overflow-auto rounded-lg border border-white/[0.06] bg-ink-950/80 p-3 font-mono text-[11.5px] leading-relaxed text-ink-200">
															{JSON.stringify(e.data, null, 2)}
														</pre>
													)}
												</div>
											</motion.div>
										)}
									</AnimatePresence>
								</motion.div>
							);
						})}
					</AnimatePresence>
				</div>
			)}
			<div className="mt-4 flex justify-center">
				{loading ? (
					<Loader2 size={18} className="animate-spin text-ink-400" />
				) : (
					cursor && (
						<Button variant="secondary" onClick={loadMore}>
							Load older events
						</Button>
					)
				)}
			</div>
		</div>
	);
}

/** Events caused through the MCP endpoint carry `data.via = "mcp"`. */
function isMcp(data: unknown): boolean {
	return typeof data === "object" && data !== null && (data as { via?: unknown }).via === "mcp";
}
