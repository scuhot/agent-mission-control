import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { copyText, cx } from "../lib/format";

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
	variant = "secondary",
	size = "md",
	className,
	children,
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
	const styles: Record<Variant, string> = {
		primary:
			"bg-gradient-to-b from-cyan-400 to-cyan-500 text-ink-950 shadow-[0_0_0_1px_rgba(34,211,238,0.4),0_8px_24px_-8px_rgba(34,211,238,0.6)] hover:from-cyan-300 hover:to-cyan-400",
		secondary: "bg-white/[0.04] text-ink-100 ring-1 ring-white/10 hover:bg-white/[0.08]",
		ghost: "text-ink-300 hover:text-ink-100 hover:bg-white/[0.05]",
		danger: "bg-rose-500/10 text-rose-300 ring-1 ring-rose-400/25 hover:bg-rose-500/20",
	};
	return (
		<button
			className={cx(
				"inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50",
				size === "sm" ? "h-8 px-2.5 text-xs" : "h-9 px-3.5 text-sm",
				styles[variant],
				className,
			)}
			{...rest}
		>
			{children}
		</button>
	);
}

export function Badge({ children, className }: { children: ReactNode; className?: string }) {
	return <span className={cx("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset", className)}>{children}</span>;
}

export function MethodBadge({ method }: { method: string }) {
	const cls: Record<string, string> = {
		GET: "text-emerald-300 bg-emerald-400/10 ring-emerald-400/20",
		POST: "text-cyan-300 bg-cyan-400/10 ring-cyan-400/20",
		PATCH: "text-amber-300 bg-amber-400/10 ring-amber-400/20",
		PUT: "text-amber-300 bg-amber-400/10 ring-amber-400/20",
		DELETE: "text-rose-300 bg-rose-400/10 ring-rose-400/20",
	};
	return <Badge className={cx("w-14 justify-center font-mono", cls[method])}>{method}</Badge>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
	return (
		<div className="mb-6 flex flex-wrap items-end justify-between gap-4">
			<div>
				<h1 className="text-xl font-semibold tracking-tight text-white">{title}</h1>
				{subtitle && <p className="mt-1 text-sm text-ink-300">{subtitle}</p>}
			</div>
			{actions && <div className="flex items-center gap-2">{actions}</div>}
		</div>
	);
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
	return (
		<div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 px-6 py-14 text-center">
			<div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.04] text-ink-300 ring-1 ring-white/10">{icon}</div>
			<h3 className="text-sm font-medium text-ink-100">{title}</h3>
			{children && <div className="mt-1.5 max-w-md text-sm text-ink-400">{children}</div>}
		</div>
	);
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);
	return (
		<AnimatePresence>
			{open && (
				<motion.div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-[8vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
					<div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
					<motion.div
						role="dialog"
						aria-modal="true"
						aria-label={title}
						className={cx("panel relative w-full p-6", wide ? "max-w-2xl" : "max-w-md")}
						initial={{ y: 16, scale: 0.98, opacity: 0 }}
						animate={{ y: 0, scale: 1, opacity: 1 }}
						exit={{ y: 8, scale: 0.98, opacity: 0 }}
						transition={{ type: "spring", stiffness: 400, damping: 32 }}
					>
						<div className="mb-5 flex items-center justify-between">
							<h2 className="text-base font-semibold text-white">{title}</h2>
							<button onClick={onClose} className="rounded-md p-1 text-ink-400 hover:bg-white/5 hover:text-ink-100" aria-label="Close">
								<X size={16} />
							</button>
						</div>
						{children}
					</motion.div>
				</motion.div>
			)}
		</AnimatePresence>
	);
}

export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
	const [done, setDone] = useState(false);
	return (
		<Button
			size="sm"
			variant="secondary"
			className={className}
			onClick={async () => {
				if (await copyText(text)) {
					setDone(true);
					setTimeout(() => setDone(false), 1400);
				}
			}}
		>
			{done ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
			{done ? "Copied" : label}
		</Button>
	);
}

export function Code({ children, className }: { children: string; className?: string }) {
	return (
		<pre className={cx("overflow-x-auto rounded-lg border border-white/[0.06] bg-ink-950/80 p-3 font-mono text-[12px] leading-relaxed text-ink-200", className)}>
			<code>{children}</code>
		</pre>
	);
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
	return (
		<button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className="inline-flex items-center gap-2 text-sm text-ink-200">
			<span className={cx("relative h-5 w-9 rounded-full transition", checked ? "bg-cyan-500" : "bg-ink-600")}>
				<motion.span layout transition={{ type: "spring", stiffness: 600, damping: 35 }} className={cx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow", checked ? "right-0.5" : "left-0.5")} />
			</span>
			{label}
		</button>
	);
}

// ------------------------------------------------------------------ toasts

interface Toast {
	id: number;
	message: string;
	tone: "info" | "error" | "success";
}
const ToastCtx = createContext<(message: string, tone?: Toast["tone"]) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const push = useCallback((message: string, tone: Toast["tone"] = "info") => {
		const id = Date.now() + Math.random();
		setToasts((t) => [...t, { id, message, tone }]);
		setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
	}, []);
	return (
		<ToastCtx.Provider value={push}>
			{children}
			<div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col gap-2">
				<AnimatePresence>
					{toasts.map((t) => (
						<motion.div
							key={t.id}
							initial={{ opacity: 0, y: 12, scale: 0.96 }}
							animate={{ opacity: 1, y: 0, scale: 1 }}
							exit={{ opacity: 0, x: 20 }}
							className={cx(
								"pointer-events-auto max-w-sm rounded-xl px-4 py-3 text-sm shadow-2xl ring-1 backdrop-blur",
								t.tone === "error" && "bg-rose-950/90 text-rose-100 ring-rose-400/30",
								t.tone === "success" && "bg-emerald-950/90 text-emerald-100 ring-emerald-400/30",
								t.tone === "info" && "bg-ink-800/95 text-ink-100 ring-white/10",
							)}
						>
							{t.message}
						</motion.div>
					))}
				</AnimatePresence>
			</div>
		</ToastCtx.Provider>
	);
}
