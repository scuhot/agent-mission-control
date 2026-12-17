import { ExternalLink, FileInput, Plus, ShieldCheck, Trash2, Webhook as WebhookIcon, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { FormDef, FormField, FormFieldType, Webhook, WebhookPreset } from "../../shared/types";
import { Badge, Button, Code, CopyButton, EmptyState, Modal, PageHeader, Toggle, useToast } from "../components/ui";
import { api } from "../lib/api";
import { cx, relTime } from "../lib/format";

const PRESETS: { id: WebhookPreset; label: string; header: string; help: string }[] = [
	{ id: "none", label: "No verification", header: "", help: "Accepts every request. Treat the URL as a secret." },
	{ id: "stripe", label: "Stripe", header: "Stripe-Signature", help: "Paste the endpoint signing secret (whsec_…). Timestamps older than 5 minutes are rejected." },
	{ id: "github", label: "GitHub", header: "X-Hub-Signature-256", help: "Use the same secret you set on the GitHub webhook. Content type: application/json." },
	{ id: "calcom", label: "Cal.com", header: "X-Cal-Signature-256", help: "Use the secret from the Cal.com webhook settings." },
	{ id: "hmac", label: "Generic HMAC-SHA256", header: "X-Signature", help: "HMAC-SHA256 of the raw body, hex or base64, optional sha256= prefix." },
	{ id: "shared_secret", label: "Shared secret header (Zapier, Make, n8n)", header: "X-Webhook-Secret", help: "Add a custom header with this exact secret in your Zap / scenario." },
];

export function IngestionPage() {
	const [tab, setTab] = useState<"forms" | "webhooks">("forms");
	return (
		<div className="mx-auto max-w-5xl">
			<PageHeader title="Forms & Webhooks" subtitle="Bring outside events into the feed: public forms anyone can fill in, and catch-all webhooks for Stripe, GitHub, Cal.com, Zapier and more." />
			<div className="mb-5 inline-flex rounded-xl bg-white/[0.03] p-1 ring-1 ring-white/[0.06]">
				{(
					[
						["forms", "Public forms", FileInput],
						["webhooks", "Webhooks", WebhookIcon],
					] as const
				).map(([id, label, Icon]) => (
					<button key={id} onClick={() => setTab(id)} className={cx("flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm transition", tab === id ? "bg-white/10 text-white" : "text-ink-300 hover:text-ink-100")}>
						<Icon size={14} /> {label}
					</button>
				))}
			</div>
			{tab === "forms" ? <FormsTab /> : <WebhooksTab />}
		</div>
	);
}

// ------------------------------------------------------------------ forms

function FormsTab() {
	const toast = useToast();
	const [forms, setForms] = useState<FormDef[] | null>(null);
	const [creating, setCreating] = useState(false);
	const load = useCallback(() => api<{ forms: FormDef[] }>("/api/forms").then((r) => setForms(r.forms)), []);
	useEffect(() => {
		load().catch(() => undefined);
	}, [load]);

	const update = async (f: FormDef, body: Record<string, unknown>) => {
		try {
			const r = await api<{ form: FormDef }>(`/api/forms/${f.id}`, { method: "PATCH", body });
			setForms((prev) => prev?.map((x) => (x.id === f.id ? r.form : x)) ?? null);
		} catch (err) {
			toast(err instanceof Error ? err.message : "Update failed", "error");
		}
	};

	return (
		<>
			<div className="mb-4 flex justify-end">
				<Button variant="primary" onClick={() => setCreating(true)}>
					<Plus size={15} /> New form
				</Button>
			</div>
			{forms && forms.length === 0 && (
				<EmptyState icon={<FileInput size={18} />} title="No forms yet">
					Create a form, share its link, and every submission lands in the activity feed (optionally as a Backlog card). Submissions are protected by a honeypot and a per-IP rate limit.
				</EmptyState>
			)}
			<div className="space-y-3">
				{forms?.map((f) => {
					const url = `${location.origin}/f/${f.slug}`;
					return (
						<div key={f.id} className="panel p-5">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="min-w-0">
									<div className="flex items-center gap-2">
										<h3 className="text-sm font-semibold text-white">{f.title}</h3>
										{!f.enabled && <Badge className="bg-white/5 text-ink-400 ring-white/10">Closed</Badge>}
										{f.createCard && <Badge className="bg-violet-400/10 text-violet-300 ring-violet-400/20">Creates cards</Badge>}
									</div>
									<p className="mt-1 text-xs text-ink-400">
										{f.fields.length} fields · {f.submissions} submissions
									</p>
									<div className="mt-3 flex items-center gap-2">
										<code className="truncate rounded-md bg-ink-950/70 px-2 py-1 font-mono text-xs text-cyan-200">{url}</code>
										<CopyButton text={url} label="Copy link" />
										<a href={url} target="_blank" rel="noreferrer" className="rounded-md p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" aria-label="Open form">
											<ExternalLink size={14} />
										</a>
									</div>
								</div>
								<div className="flex items-center gap-3">
									<Toggle checked={f.enabled} onChange={(v) => update(f, { enabled: v })} label="Open" />
									<Button
										size="sm"
										variant="ghost"
										aria-label="Delete form"
										onClick={async () => {
											if (!confirm(`Delete form "${f.title}"?`)) return;
											await api(`/api/forms/${f.id}`, { method: "DELETE" });
											load();
										}}
									>
										<Trash2 size={14} />
									</Button>
								</div>
							</div>
						</div>
					);
				})}
			</div>
			<FormBuilder
				open={creating}
				onClose={() => setCreating(false)}
				onCreated={() => {
					setCreating(false);
					load();
				}}
			/>
		</>
	);
}

const FIELD_TYPES: FormFieldType[] = ["text", "textarea", "email", "number", "url", "select", "checkbox"];

function FormBuilder({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
	const toast = useToast();
	const [title, setTitle] = useState("Contact us");
	const [slug, setSlug] = useState("");
	const [description, setDescription] = useState("");
	const [createCard, setCreateCard] = useState(false);
	const [fields, setFields] = useState<(FormField & { optionsText?: string })[]>([
		{ name: "", label: "Name", type: "text", required: true },
		{ name: "", label: "Email", type: "email", required: true },
		{ name: "", label: "Message", type: "textarea" },
	]);

	const set = (i: number, patch: Partial<FormField & { optionsText?: string }>) => setFields((prev) => prev.map((f, j) => (j === i ? { ...f, ...patch } : f)));

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		try {
			await api("/api/forms", {
				method: "POST",
				body: {
					title,
					slug: slug || undefined,
					description,
					createCard,
					fields: fields.map((f) => ({
						label: f.label,
						type: f.type,
						required: f.required,
						placeholder: f.placeholder,
						options: f.type === "select" ? (f.optionsText ?? "").split(",").map((s) => s.trim()).filter(Boolean) : undefined,
					})),
				},
			});
			toast("Form created", "success");
			onCreated();
		} catch (err) {
			toast(err instanceof Error ? err.message : "Could not create form", "error");
		}
	};

	return (
		<Modal open={open} onClose={onClose} title="New public form" wide>
			<form onSubmit={submit} className="space-y-4">
				<div className="grid gap-3 sm:grid-cols-2">
					<div>
						<label className="label">Title</label>
						<input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
					</div>
					<div>
						<label className="label">URL slug (optional)</label>
						<div className="flex items-center rounded-lg border border-white/[0.08] bg-ink-850 pl-3 text-sm text-ink-400 focus-within:border-cyan-400/60">
							/f/
							<input className="w-full bg-transparent px-1 py-2 text-ink-100 outline-none" value={slug} placeholder="contact-us" onChange={(e) => setSlug(e.target.value)} />
						</div>
					</div>
				</div>
				<div>
					<label className="label">Description</label>
					<input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Shown above the form" />
				</div>
				<div>
					<label className="label">Fields</label>
					<div className="space-y-2">
						{fields.map((f, i) => (
							<div key={i} className="rounded-lg bg-white/[0.02] p-2.5 ring-1 ring-white/[0.06]">
								<div className="flex flex-wrap items-center gap-2">
									<input className="input flex-1" value={f.label} placeholder="Label" onChange={(e) => set(i, { label: e.target.value })} required />
									<select className="input w-32" value={f.type} onChange={(e) => set(i, { type: e.target.value as FormFieldType })}>
										{FIELD_TYPES.map((t) => (
											<option key={t}>{t}</option>
										))}
									</select>
									<label className="flex items-center gap-1.5 text-xs text-ink-300">
										<input type="checkbox" checked={!!f.required} onChange={(e) => set(i, { required: e.target.checked })} /> Required
									</label>
									<button type="button" className="rounded-md p-1.5 text-ink-400 hover:bg-white/5 hover:text-rose-300" onClick={() => setFields((prev) => prev.filter((_, j) => j !== i))} aria-label="Remove field">
										<X size={14} />
									</button>
								</div>
								{f.type === "select" && <input className="input mt-2" placeholder="Options, comma separated" value={f.optionsText ?? ""} onChange={(e) => set(i, { optionsText: e.target.value })} />}
							</div>
						))}
					</div>
					<Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setFields((prev) => [...prev, { name: "", label: "", type: "text" }])}>
						<Plus size={13} /> Add field
					</Button>
				</div>
				<Toggle checked={createCard} onChange={setCreateCard} label="Create a Backlog card for each submission" />
				<div className="flex justify-end gap-2 pt-1">
					<Button type="button" variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button type="submit" variant="primary" disabled={!title.trim() || fields.length === 0}>
						Create form
					</Button>
				</div>
			</form>
		</Modal>
	);
}

// ------------------------------------------------------------------ webhooks

function WebhooksTab() {
	const toast = useToast();
	const [hooks, setHooks] = useState<Webhook[] | null>(null);
	const [creating, setCreating] = useState(false);
	const load = useCallback(() => api<{ webhooks: Webhook[] }>("/api/webhooks").then((r) => setHooks(r.webhooks)), []);
	useEffect(() => {
		load().catch(() => undefined);
	}, [load]);

	const update = async (w: Webhook, body: Record<string, unknown>) => {
		try {
			const r = await api<{ webhook: Webhook }>(`/api/webhooks/${w.id}`, { method: "PATCH", body });
			setHooks((prev) => prev?.map((x) => (x.id === w.id ? r.webhook : x)) ?? null);
		} catch (err) {
			toast(err instanceof Error ? err.message : "Update failed", "error");
		}
	};

	return (
		<>
			<div className="mb-4 flex justify-end">
				<Button variant="primary" onClick={() => setCreating(true)}>
					<Plus size={15} /> New webhook
				</Button>
			</div>
			{hooks && hooks.length === 0 && (
				<EmptyState icon={<WebhookIcon size={18} />} title="No webhooks yet">
					Each webhook gets a unique URL that accepts any JSON, form or text body (up to 256 KB) and writes it to the feed. Pick a preset to verify signatures.
				</EmptyState>
			)}
			<div className="space-y-3">
				{hooks?.map((w) => {
					const url = `${location.origin}/hooks/${w.id}`;
					const preset = PRESETS.find((p) => p.id === w.preset)!;
					const test = `curl -X POST '${url}' -H 'Content-Type: application/json'${w.preset === "shared_secret" ? ` -H '${w.headerName || preset.header}: <secret>'` : ""} -d '{"event":"test.ping","hello":"world"}'`;
					return (
						<div key={w.id} className="panel p-5">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2">
										<h3 className="text-sm font-semibold text-white">{w.name}</h3>
										<Badge className={w.preset === "none" ? "bg-white/5 text-ink-300 ring-white/10" : "bg-emerald-400/10 text-emerald-300 ring-emerald-400/20"}>
											{w.preset !== "none" && <ShieldCheck size={11} />} {preset.label}
										</Badge>
										{w.createCard && <Badge className="bg-violet-400/10 text-violet-300 ring-violet-400/20">Creates cards</Badge>}
										{!w.enabled && <Badge className="bg-white/5 text-ink-400 ring-white/10">Disabled</Badge>}
									</div>
									<p className="mt-1 text-xs text-ink-400">
										{w.deliveries} deliveries · last {relTime(w.lastDeliveryAt)}
										{w.secretPreview && <> · secret {w.secretPreview}</>}
									</p>
									<div className="mt-3 flex items-center gap-2">
										<code className="truncate rounded-md bg-ink-950/70 px-2 py-1 font-mono text-xs text-cyan-200">{url}</code>
										<CopyButton text={url} label="Copy URL" />
									</div>
									{w.preset === "none" || w.preset === "shared_secret" ? (
										<details className="mt-3">
											<summary className="cursor-pointer text-xs text-ink-400 hover:text-ink-200">Test with curl</summary>
											<Code className="mt-2">{test}</Code>
										</details>
									) : null}
								</div>
								<div className="flex items-center gap-3">
									<Toggle checked={w.enabled} onChange={(v) => update(w, { enabled: v })} label="On" />
									<Button
										size="sm"
										variant="ghost"
										aria-label="Delete webhook"
										onClick={async () => {
											if (!confirm(`Delete webhook "${w.name}"? Its URL stops working.`)) return;
											await api(`/api/webhooks/${w.id}`, { method: "DELETE" });
											load();
										}}
									>
										<Trash2 size={14} />
									</Button>
								</div>
							</div>
						</div>
					);
				})}
			</div>
			<WebhookModal
				open={creating}
				onClose={() => setCreating(false)}
				onCreated={() => {
					setCreating(false);
					load();
				}}
			/>
		</>
	);
}

function WebhookModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
	const toast = useToast();
	const [name, setName] = useState("");
	const [preset, setPreset] = useState<WebhookPreset>("none");
	const [secret, setSecret] = useState("");
	const [headerName, setHeaderName] = useState("");
	const [createCard, setCreateCard] = useState(false);
	const info = PRESETS.find((p) => p.id === preset)!;

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		try {
			await api("/api/webhooks", { method: "POST", body: { name, preset, secret: secret || undefined, headerName: headerName || undefined, createCard } });
			setName("");
			setSecret("");
			setHeaderName("");
			toast("Webhook created", "success");
			onCreated();
		} catch (err) {
			toast(err instanceof Error ? err.message : "Could not create webhook", "error");
		}
	};

	return (
		<Modal open={open} onClose={onClose} title="New webhook">
			<form onSubmit={submit} className="space-y-4">
				<div>
					<label className="label">Name</label>
					<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Stripe payments" required />
				</div>
				<div>
					<label className="label">Signature verification</label>
					<select className="input" value={preset} onChange={(e) => setPreset(e.target.value as WebhookPreset)}>
						{PRESETS.map((p) => (
							<option key={p.id} value={p.id}>
								{p.label}
							</option>
						))}
					</select>
					<p className="mt-1.5 text-xs text-ink-400">
						{info.header && <code className="kbd mr-1">{info.header}</code>}
						{info.help}
					</p>
				</div>
				{preset !== "none" && (
					<div>
						<label className="label">Secret</label>
						<input className="input font-mono" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={preset === "stripe" ? "whsec_…" : "your signing secret"} required />
					</div>
				)}
				{(preset === "hmac" || preset === "shared_secret") && (
					<div>
						<label className="label">Header name</label>
						<input className="input font-mono" value={headerName} onChange={(e) => setHeaderName(e.target.value)} placeholder={info.header} />
					</div>
				)}
				<Toggle checked={createCard} onChange={setCreateCard} label="Create a Backlog card for each delivery" />
				<div className="flex justify-end gap-2">
					<Button type="button" variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button type="submit" variant="primary" disabled={!name.trim() || (preset !== "none" && !secret)}>
						Create webhook
					</Button>
				</div>
			</form>
		</Modal>
	);
}
