import { motion } from "framer-motion";
import { Bot, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Agent } from "../../shared/types";
import { HealthPill, StatusRing } from "../components/StatusRing";
import { Button, Code, CopyButton, EmptyState, Modal, PageHeader, useToast } from "../components/ui";
import { api } from "../lib/api";
import { relTime } from "../lib/format";
import { useStore } from "../lib/store";

export function AgentsPage() {
	const { agents, now, loaded, upsertAgent, removeAgent } = useStore();
	const toast = useToast();
	const [editing, setEditing] = useState<Agent | "new" | null>(null);
	const origin = location.origin;

	const snippet = `# 1. Create an API key in "API & Keys", then:
export AMC_URL=${origin}
export AMC_API_KEY=amc_...

# 2. Send a heartbeat (unknown names are registered automatically)
curl -X POST "$AMC_URL/api/agents/researcher/heartbeat" \\
  -H "Authorization: Bearer $AMC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"status":"working","task":"Reading the docs"}'`;

	return (
		<div className="mx-auto max-w-6xl">
			<PageHeader
				title="Agent Registry"
				subtitle="Every registered agent, its health and when it last checked in. The ring drains as the next heartbeat becomes overdue."
				actions={
					<Button variant="primary" onClick={() => setEditing("new")}>
						<Plus size={15} /> Register agent
					</Button>
				}
			/>

			{loaded && agents.length === 0 ? (
				<EmptyState icon={<Bot size={18} />} title="No agents registered">
					<div className="mt-3 text-left">
						<Code>{snippet}</Code>
					</div>
				</EmptyState>
			) : (
				<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
					{agents.map((a) => (
						<motion.div key={a.id} layout className="panel p-5">
							<div className="flex items-start gap-4">
								<StatusRing agent={a} now={now} size={60} />
								<div className="min-w-0 flex-1">
									<div className="flex items-center justify-between gap-2">
										<h3 className="truncate text-sm font-semibold text-white">{a.name}</h3>
										<HealthPill agent={a} />
									</div>
									<p className="truncate text-xs text-ink-400">{a.role || "No role set"}</p>
									<p className="mt-2 line-clamp-2 min-h-8 text-xs text-ink-300">{a.task ?? a.message ?? <span className="text-ink-500">No current task</span>}</p>
								</div>
							</div>
							<dl className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-white/[0.02] p-2.5 text-[11px] ring-1 ring-white/[0.04]">
								<div>
									<dt className="text-ink-500">Last seen</dt>
									<dd className="mt-0.5 text-ink-200" title={a.lastSeen ? new Date(a.lastSeen).toISOString() : ""}>
										{relTime(a.lastSeen, now)}
									</dd>
								</div>
								<div>
									<dt className="text-ink-500">Interval</dt>
									<dd className="mt-0.5 font-mono text-ink-200">{a.heartbeatIntervalSec}s</dd>
								</div>
								<div>
									<dt className="text-ink-500">Reported</dt>
									<dd className="mt-0.5 text-ink-200">{a.status}</dd>
								</div>
							</dl>
							<div className="mt-3 flex items-center justify-between">
								<span className="truncate font-mono text-[10px] text-ink-500">{a.id}</span>
								<div className="flex gap-1">
									<Button size="sm" variant="ghost" onClick={() => setEditing(a)} aria-label="Edit">
										<Pencil size={13} />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label="Delete"
										onClick={async () => {
											if (!confirm(`Remove ${a.name}? Its cards become unassigned.`)) return;
											try {
												await api(`/api/agents/${a.id}`, { method: "DELETE" });
												removeAgent(a.id);
											} catch (err) {
												toast(err instanceof Error ? err.message : "Delete failed", "error");
											}
										}}
									>
										<Trash2 size={13} />
									</Button>
								</div>
							</div>
						</motion.div>
					))}
				</div>
			)}

			{agents.length > 0 && (
				<div className="panel mt-6 p-5">
					<div className="mb-3 flex items-center justify-between">
						<h3 className="text-sm font-medium text-white">Connect another agent</h3>
						<CopyButton text={snippet} />
					</div>
					<Code>{snippet}</Code>
					<p className="mt-2 text-xs text-ink-400">
						Ready-made clients (bash, TypeScript, Python) live in the <code className="kbd">examples/</code> folder of the repository.
					</p>
				</div>
			)}

			<AgentModal
				agent={editing}
				onClose={() => setEditing(null)}
				onSaved={(a) => {
					upsertAgent(a);
					setEditing(null);
				}}
			/>
		</div>
	);
}

function AgentModal({ agent, onClose, onSaved }: { agent: Agent | "new" | null; onClose: () => void; onSaved: (a: Agent) => void }) {
	const toast = useToast();
	const isNew = agent === "new";
	const existing = agent && agent !== "new" ? agent : null;
	const [form, setForm] = useState({ name: "", role: "", emoji: "🤖", color: "#22d3ee", heartbeatIntervalSec: 60 });
	const [lastKey, setLastKey] = useState<string | null>(null);
	const key = agent === null ? null : isNew ? "new" : existing!.id;
	if (key !== lastKey) {
		setLastKey(key);
		if (existing) setForm({ name: existing.name, role: existing.role, emoji: existing.emoji, color: existing.color, heartbeatIntervalSec: existing.heartbeatIntervalSec });
		else if (isNew) setForm({ name: "", role: "", emoji: "🤖", color: "#22d3ee", heartbeatIntervalSec: 60 });
	}

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		try {
			const res = isNew
				? await api<{ agent: Agent }>("/api/agents", { method: "POST", body: form })
				: await api<{ agent: Agent }>(`/api/agents/${existing!.id}`, { method: "PATCH", body: { role: form.role, emoji: form.emoji, color: form.color, heartbeatIntervalSec: form.heartbeatIntervalSec } });
			onSaved(res.agent);
		} catch (err) {
			toast(err instanceof Error ? err.message : "Save failed", "error");
		}
	};

	return (
		<Modal open={agent !== null} onClose={onClose} title={isNew ? "Register agent" : `Edit ${existing?.name ?? ""}`}>
			<form onSubmit={submit} className="space-y-4">
				<div>
					<label className="label">Name</label>
					<input className="input" value={form.name} disabled={!isNew} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="researcher" required />
				</div>
				<div>
					<label className="label">Role</label>
					<input className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="Finds and summarizes sources" />
				</div>
				<div className="grid grid-cols-3 gap-3">
					<div>
						<label className="label">Emoji</label>
						<input className="input text-center text-lg" value={form.emoji} maxLength={8} onChange={(e) => setForm({ ...form, emoji: e.target.value })} />
					</div>
					<div>
						<label className="label">Color</label>
						<input className="input h-[38px] p-1" type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />
					</div>
					<div>
						<label className="label">Heartbeat (s)</label>
						<input className="input" type="number" min={10} max={3600} value={form.heartbeatIntervalSec} onChange={(e) => setForm({ ...form, heartbeatIntervalSec: Number(e.target.value) })} />
					</div>
				</div>
				<p className="text-xs text-ink-400">Stale after 1.5 missed heartbeats, offline after 3. Longer intervals use fewer free-plan requests.</p>
				<div className="flex justify-end gap-2">
					<Button type="button" variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button type="submit" variant="primary">
						{isNew ? "Register" : "Save"}
					</Button>
				</div>
			</form>
		</Modal>
	);
}
