import { motion } from "framer-motion";
import { KeyRound, Loader2, ShieldAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "../components/ui";
import { ApiError, api } from "../lib/api";

export function LoginPage({ onLogin, unconfigured }: { onLogin: () => void; unconfigured?: boolean }) {
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api("/api/auth/login", { method: "POST", body: { password } });
			onLogin();
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Could not sign in");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="relative flex h-full items-center justify-center overflow-hidden px-4">
			<div className="floor-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black,transparent_70%)]" />
			<div className="pointer-events-none absolute left-1/2 top-1/3 h-72 w-72 -translate-x-1/2 rounded-full bg-cyan-500/20 blur-[100px]" />
			<motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="panel relative w-full max-w-sm p-7">
				<div className="mb-6 flex items-center gap-3">
					<img src="/favicon.svg" alt="" className="h-10 w-10" />
					<div>
						<h1 className="text-lg font-semibold text-white">Agent Mission Control</h1>
						<p className="text-xs text-ink-400">Sign in to your dashboard</p>
					</div>
				</div>
				{unconfigured ? (
					<div className="flex gap-3 rounded-xl bg-amber-500/10 p-4 text-sm text-amber-200 ring-1 ring-amber-400/20">
						<ShieldAlert size={18} className="mt-0.5 shrink-0" />
						<div>
							<p className="font-medium">ADMIN_PASSWORD is not set.</p>
							<p className="mt-1 text-amber-200/80">
								Run <code className="kbd">npx wrangler secret put ADMIN_PASSWORD</code> or add it in the Cloudflare dashboard (Worker → Settings → Variables and Secrets), then reload.
							</p>
						</div>
					</div>
				) : (
					<form onSubmit={submit} className="space-y-4">
						<div>
							<label className="label" htmlFor="password">
								Admin password
							</label>
							<div className="relative">
								<KeyRound size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
								<input id="password" type="password" autoFocus autoComplete="current-password" className="input pl-9" value={password} onChange={(e) => setPassword(e.target.value)} />
							</div>
						</div>
						{error && <p className="text-sm text-rose-300">{error}</p>}
						<Button type="submit" variant="primary" className="w-full" disabled={busy || !password}>
							{busy && <Loader2 size={15} className="animate-spin" />} Sign in
						</Button>
					</form>
				)}
			</motion.div>
		</div>
	);
}
