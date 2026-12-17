import { motion } from "framer-motion";
import { Activity, Bot, Inbox, KanbanSquare, LayoutGrid, LogOut, Plug, Radio, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "../lib/api";
import { cx } from "../lib/format";
import { Link } from "../lib/router";
import { useStore } from "../lib/store";

const NAV = [
	{ to: "/", label: "The Office", icon: LayoutGrid },
	{ to: "/kanban", label: "Kanban", icon: KanbanSquare },
	{ to: "/feed", label: "Activity", icon: Activity },
	{ to: "/agents", label: "Agents", icon: Bot },
	{ to: "/ingestion", label: "Forms & Webhooks", icon: Inbox },
	{ to: "/integrations", label: "API & Keys", icon: Plug },
];

export function Layout({ path, children, onLogout }: { path: string; children: ReactNode; onLogout: () => void }) {
	const { mode, agents } = useStore();
	const active = agents.filter((a) => a.health === "working").length;
	const online = agents.filter((a) => a.health !== "offline").length;
	return (
		<div className="flex h-full">
			<aside className="hidden w-60 shrink-0 flex-col border-r border-white/[0.06] bg-ink-900/60 px-3 py-5 md:flex">
				<div className="mb-8 flex items-center gap-2.5 px-2">
					<img src="/favicon.svg" alt="" className="h-8 w-8" />
					<div className="leading-tight">
						<div className="text-sm font-semibold text-white">Mission Control</div>
						<div className="text-[11px] text-ink-400">for AI agents</div>
					</div>
				</div>
				<nav className="flex flex-1 flex-col gap-0.5">
					{NAV.map(({ to, label, icon: Icon }) => {
						const isActive = to === "/" ? path === "/" : path.startsWith(to);
						return (
							<Link key={to} to={to} className={cx("relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition", isActive ? "text-white" : "text-ink-300 hover:bg-white/[0.04] hover:text-ink-100")}>
								{isActive && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-lg bg-white/[0.07] ring-1 ring-white/10" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
								<Icon size={16} className="relative" />
								<span className="relative">{label}</span>
							</Link>
						);
					})}
				</nav>
				<div className="space-y-3 px-1">
					<div className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
						<div className="flex items-center justify-between text-xs text-ink-400">
							<span>Agents online</span>
							<span className="font-mono text-ink-100">
								{online}/{agents.length}
							</span>
						</div>
						<div className="mt-1 flex items-center justify-between text-xs text-ink-400">
							<span>Working now</span>
							<span className="font-mono text-cyan-300">{active}</span>
						</div>
					</div>
					<ConnectionBadge mode={mode} />
					<button
						onClick={async () => {
							await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
							onLogout();
						}}
						className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-ink-400 transition hover:bg-white/[0.04] hover:text-ink-100"
					>
						<LogOut size={15} /> Sign out
					</button>
				</div>
			</aside>
			<div className="flex min-w-0 flex-1 flex-col">
				<MobileNav path={path} />
				<main className="min-w-0 flex-1 overflow-y-auto px-4 py-6 md:px-8 md:py-8">{children}</main>
			</div>
		</div>
	);
}

function ConnectionBadge({ mode }: { mode: string }) {
	const map: Record<string, { label: string; cls: string; icon: ReactNode }> = {
		live: { label: "Live", cls: "text-emerald-300", icon: <Radio size={13} /> },
		polling: { label: "Reconnecting · polling", cls: "text-amber-300", icon: <RefreshCw size={13} className="animate-spin [animation-duration:3s]" /> },
		connecting: { label: "Connecting…", cls: "text-ink-300", icon: <RefreshCw size={13} className="animate-spin" /> },
	};
	const m = map[mode] ?? map.connecting;
	return (
		<div className={cx("flex items-center gap-2 px-2 text-xs", m.cls)} title="Realtime updates use a WebSocket; if it drops the dashboard polls every 10 seconds.">
			{m.icon}
			{m.label}
		</div>
	);
}

function MobileNav({ path }: { path: string }) {
	return (
		<div className="flex gap-1 overflow-x-auto border-b border-white/[0.06] bg-ink-900/80 px-3 py-2 md:hidden">
			{NAV.map(({ to, label, icon: Icon }) => {
				const isActive = to === "/" ? path === "/" : path.startsWith(to);
				return (
					<Link key={to} to={to} className={cx("flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs", isActive ? "bg-white/10 text-white" : "text-ink-300")}>
						<Icon size={14} /> {label}
					</Link>
				);
			})}
		</div>
	);
}
