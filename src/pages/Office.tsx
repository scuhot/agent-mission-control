import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { Coffee, Moon, Monitor, Plug } from "lucide-react";
import type { ReactNode } from "react";
import type { Agent, FeedEvent } from "../../shared/types";
import { StatusRing } from "../components/StatusRing";
import { EmptyState, PageHeader } from "../components/ui";
import { HEALTH, clockMs, cx, relTime } from "../lib/format";
import { Link } from "../lib/router";
import { useStore } from "../lib/store";

/**
 * The Office: a live 2D floor. Working (and stale) agents sit at their desks,
 * idle agents drift to the lounge, offline agents leave for "off-site".
 * Avatars share a layoutId, so they glide between zones when their status changes.
 */
export function OfficePage() {
	const { agents, events, now, loaded, cards } = useStore();
	const atDesk = agents.filter((a) => a.health === "working" || a.health === "stale" || a.health === "online");
	const lounge = agents.filter((a) => a.health === "idle");
	const away = agents.filter((a) => a.health === "offline");
	const counts = (["working", "idle", "stale", "offline"] as const).map((h) => ({ h, n: agents.filter((a) => a.health === h).length }));

	return (
		<div className="mx-auto max-w-7xl">
			<PageHeader
				title="The Office"
				subtitle="Live view of every agent: who is working, on what, and who has gone quiet."
				actions={
					<div className="flex flex-wrap gap-2">
						{counts.map(({ h, n }) => (
							<span key={h} className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.04] px-2.5 py-1.5 text-xs ring-1 ring-white/[0.06]">
								<span className={cx("h-1.5 w-1.5 rounded-full", HEALTH[h].dot)} />
								<span className="text-ink-300">{HEALTH[h].label}</span>
								<span className="font-mono text-ink-100">{n}</span>
							</span>
						))}
					</div>
				}
			/>

			{loaded && agents.length === 0 ? (
				<EmptyState icon={<Plug size={18} />} title="No agents yet">
					Send a heartbeat from any agent and it appears here instantly. See <Link to="/integrations" className="text-cyan-300 hover:underline">API &amp; Keys</Link> to create a key, then run{" "}
					<code className="kbd">curl -X POST $URL/api/agents/my-agent/heartbeat -H "Authorization: Bearer $KEY"</code>.
				</EmptyState>
			) : (
				<LayoutGroup>
					<div className="grid gap-5 xl:grid-cols-[1fr_320px]">
						<div className="space-y-5">
							<section className="panel floor-grid relative overflow-hidden p-5">
								<ZoneTitle icon={<Monitor size={14} />} title="Desks" hint="working · online · stale" />
								<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
									{agents.map((a) => (
										<Desk key={a.id} agent={a} now={now} seated={atDesk.includes(a)} cardTitle={cards.find((c) => c.id === a.cardId)?.title} />
									))}
								</div>
							</section>

							<div className="grid gap-5 md:grid-cols-2">
								<section className="panel relative min-h-[150px] overflow-hidden p-5">
									<div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-amber-400/10 blur-3xl" />
									<ZoneTitle icon={<Coffee size={14} />} title="Lounge" hint="idle" />
									<div className="flex flex-wrap gap-4">
										{lounge.map((a) => (
											<Lounger key={a.id} agent={a} now={now} />
										))}
										{lounge.length === 0 && <p className="text-xs text-ink-500">Nobody is taking a break.</p>}
									</div>
								</section>
								<section className="panel relative min-h-[150px] overflow-hidden p-5">
									<ZoneTitle icon={<Moon size={14} />} title="Off-site" hint="offline" />
									<div className="flex flex-wrap gap-4">
										{away.map((a) => (
											<Lounger key={a.id} agent={a} now={now} />
										))}
										{away.length === 0 && <p className="text-xs text-ink-500">Everyone is in.</p>}
									</div>
								</section>
							</div>
						</div>

						<Ticker events={events.slice(0, 14)} agents={agents} now={now} />
					</div>
				</LayoutGroup>
			)}
		</div>
	);
}

function ZoneTitle({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
	return (
		<div className="relative mb-4 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-ink-300">
			{icon}
			{title}
			<span className="font-normal normal-case tracking-normal text-ink-500">· {hint}</span>
		</div>
	);
}

function Desk({ agent, now, seated, cardTitle }: { agent: Agent; now: number; seated: boolean; cardTitle?: string }) {
	const h = HEALTH[agent.health];
	const working = agent.health === "working";
	return (
		<motion.div layout className={cx("relative rounded-xl border p-4 transition-colors", seated ? "border-white/10 bg-ink-850/90" : "border-dashed border-white/[0.06] bg-ink-900/40")}>
			{/* monitor glow */}
			<div className="mb-3 flex items-center justify-between">
				<div className={cx("h-1.5 w-16 rounded-full transition-all", working ? "shadow-[0_0_16px_2px_rgba(34,211,238,0.45)]" : "")} style={{ background: seated ? h.color : "rgba(255,255,255,0.06)" }} />
				<span className="font-mono text-[10px] text-ink-500">DESK {String(agent.desk + 1).padStart(2, "0")}</span>
			</div>
			<div className="flex items-start gap-3">
				<div className="h-14 w-14 shrink-0">
					{seated ? (
						<motion.div layoutId={`avatar-${agent.id}`} transition={{ type: "spring", stiffness: 260, damping: 26 }}>
							<motion.div animate={working ? { y: [0, -3, 0] } : { y: 0 }} transition={working ? { duration: 1.6, repeat: Infinity, ease: "easeInOut" } : undefined}>
								<StatusRing agent={agent} now={now} />
							</motion.div>
						</motion.div>
					) : (
						<div className="flex h-14 w-14 items-center justify-center rounded-full border border-dashed border-white/10 text-[10px] text-ink-500">empty</div>
					)}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex items-center justify-between gap-2">
						<span className="truncate text-sm font-semibold text-white">{agent.name}</span>
						<span className={cx("text-[11px] font-medium", h.text)}>{h.label}</span>
					</div>
					<p className="truncate text-xs text-ink-400">{agent.role || "Agent"}</p>
					<AnimatePresence mode="wait">
						{seated && agent.task ? (
							<motion.div
								key={agent.task}
								initial={{ opacity: 0, y: 4 }}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0, y: -4 }}
								className="relative mt-2.5 rounded-lg bg-white/[0.04] px-2.5 py-1.5 text-xs text-ink-200 ring-1 ring-white/[0.06]"
							>
								<span className="absolute -top-1 left-3 h-2 w-2 rotate-45 bg-ink-800 ring-1 ring-white/[0.06] [clip-path:polygon(0_0,100%_0,0_100%)]" />
								<span className="line-clamp-2">{agent.task}</span>
								{cardTitle && <span className="mt-0.5 block truncate text-[10px] text-cyan-300/80">↳ {cardTitle}</span>}
							</motion.div>
						) : (
							<p className="mt-2.5 text-xs text-ink-500">{seated ? "No current task" : agent.health === "idle" ? "On a break" : "Away"}</p>
						)}
					</AnimatePresence>
					<p className="mt-2 text-[10px] text-ink-500">Last heartbeat {relTime(agent.lastSeen, now)}</p>
				</div>
			</div>
		</motion.div>
	);
}

function Lounger({ agent, now }: { agent: Agent; now: number }) {
	return (
		<div className="flex w-16 flex-col items-center gap-1.5">
			<motion.div layoutId={`avatar-${agent.id}`} transition={{ type: "spring", stiffness: 260, damping: 26 }} className="relative">
				<StatusRing agent={agent} now={now} size={52} />
				{agent.health === "idle" && (
					<motion.span className="absolute -right-1 -top-2 text-[11px] text-amber-200/80" animate={{ y: [0, -4, 0], opacity: [0.4, 1, 0.4] }} transition={{ duration: 2.4, repeat: Infinity }}>
						z
					</motion.span>
				)}
			</motion.div>
			<span className="w-full truncate text-center text-[11px] text-ink-300">{agent.name}</span>
		</div>
	);
}

function Ticker({ events, agents, now }: { events: FeedEvent[]; agents: Agent[]; now: number }) {
	return (
		<aside className="panel h-fit p-5">
			<div className="mb-4 flex items-center justify-between">
				<span className="text-xs font-medium uppercase tracking-wider text-ink-300">Live activity</span>
				<Link to="/feed" className="text-xs text-cyan-300 hover:underline">
					Open feed →
				</Link>
			</div>
			<ol className="space-y-3">
				<AnimatePresence initial={false}>
					{events.map((e) => {
						const agent = agents.find((a) => a.id === e.agentId);
						return (
							<motion.li key={e.id} layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} className="flex gap-2.5 text-xs">
								<span className="mt-0.5 text-sm leading-none">{agent?.emoji ?? "•"}</span>
								<div className="min-w-0">
									<p className="text-ink-200">{e.summary}</p>
									<p className="mt-0.5 font-mono text-[10px] text-ink-500" title={e.iso}>
										{clockMs(e.ts)} · {relTime(e.ts, now)}
									</p>
								</div>
							</motion.li>
						);
					})}
				</AnimatePresence>
				{events.length === 0 && <li className="text-xs text-ink-500">Waiting for the first event…</li>}
			</ol>
		</aside>
	);
}
