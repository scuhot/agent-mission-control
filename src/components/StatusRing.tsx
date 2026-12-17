import { motion } from "framer-motion";
import type { Agent } from "../../shared/types";
import { OFFLINE_FACTOR } from "../../shared/presence";
import { HEALTH, cx } from "../lib/format";

/**
 * Avatar with a health ring. The ring drains as time since the last heartbeat approaches
 * the offline deadline (3 missed intervals), and pulses while the agent is working.
 */
export function StatusRing({ agent, now, size = 56, className }: { agent: Agent; now: number; size?: number; className?: string }) {
	const h = HEALTH[agent.health];
	const stroke = Math.max(2.5, size / 16);
	const r = size / 2 - stroke;
	const circ = 2 * Math.PI * r;
	const windowMs = agent.heartbeatIntervalSec * 1000 * OFFLINE_FACTOR;
	const remaining = agent.lastSeen && agent.health !== "offline" ? Math.max(0, 1 - (now - agent.lastSeen) / windowMs) : 0;
	const working = agent.health === "working";
	return (
		<div className={cx("relative shrink-0", className)} style={{ width: size, height: size }} title={`${h.label} · heartbeat every ${agent.heartbeatIntervalSec}s`}>
			{working && (
				<motion.span
					className="absolute inset-0 rounded-full"
					style={{ boxShadow: `0 0 0 2px ${h.color}` }}
					animate={{ scale: [1, 1.18], opacity: [0.55, 0] }}
					transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
				/>
			)}
			<svg width={size} height={size} className="absolute inset-0 -rotate-90">
				<circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={stroke} />
				<motion.circle
					cx={size / 2}
					cy={size / 2}
					r={r}
					fill="none"
					stroke={h.color}
					strokeWidth={stroke}
					strokeLinecap="round"
					strokeDasharray={circ}
					animate={{ strokeDashoffset: circ * (1 - remaining) }}
					transition={{ duration: 0.9, ease: "linear" }}
				/>
			</svg>
			<div
				className={cx("absolute flex items-center justify-center rounded-full", agent.health === "offline" && "grayscale opacity-50")}
				style={{
					inset: stroke * 2,
					background: `radial-gradient(circle at 30% 25%, ${agent.color}55, ${agent.color}18 60%, transparent)`,
					fontSize: size * 0.4,
				}}
			>
				<span aria-hidden>{agent.emoji}</span>
			</div>
		</div>
	);
}

export function HealthPill({ agent }: { agent: Agent }) {
	const h = HEALTH[agent.health];
	return (
		<span className={cx("inline-flex items-center gap-1.5 text-xs font-medium", h.text)}>
			<span className={cx("h-1.5 w-1.5 rounded-full", h.dot, agent.health === "working" && "animate-pulse")} />
			{h.label}
		</span>
	);
}
