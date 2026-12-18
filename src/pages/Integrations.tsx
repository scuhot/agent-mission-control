import { AlertTriangle, BookOpen, KeyRound, Plug, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { ApiKey } from "../../shared/types";
import { Badge, Button, Code, CopyButton, EmptyState, MethodBadge, Modal, PageHeader, useToast } from "../components/ui";
import { api } from "../lib/api";
import { cx, relTime } from "../lib/format";
import { useStore } from "../lib/store";

interface CatalogParam {
	name: string;
	in: string;
	type: string;
	required?: boolean;
	description: string;
	enum?: string[];
}
interface CatalogEntry {
	id: string;
	method: string;
	path: string;
	auth: string;
	group: string;
	summary: string;
	description?: string;
	params: CatalogParam[];
	curl: string;
}

export function IntegrationsPage() {
	return (
		<div className="mx-auto max-w-5xl space-y-8">
			<PageHeader title="API & Keys" subtitle="Give agents an API key, then let them drive the board, the feed and their own presence through the Action Catalog." />
			<KeysSection />
			<McpSection />
			<CatalogSection />
		</div>
	);
}

function KeysSection() {
	const toast = useToast();
	const { agents } = useStore();
	const [keys, setKeys] = useState<ApiKey[] | null>(null);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [agentId, setAgentId] = useState("");
	const [fresh, setFresh] = useState<{ token: string; name: string } | null>(null);

	const load = useCallback(() => api<{ keys: ApiKey[] }>("/api/keys").then((r) => setKeys(r.keys)), []);
	useEffect(() => {
		load().catch(() => undefined);
	}, [load]);

	const create = async (e: FormEvent) => {
		e.preventDefault();
		try {
			const r = await api<{ token: string; key: ApiKey }>("/api/keys", { method: "POST", body: { name, agentId: agentId || undefined } });
			setCreating(false);
			setFresh({ token: r.token, name: r.key.name });
			setName("");
			setAgentId("");
			load();
		} catch (err) {
			toast(err instanceof Error ? err.message : "Could not create key", "error");
		}
	};

	const active = keys?.filter((k) => !k.revokedAt) ?? [];
	const revoked = keys?.filter((k) => k.revokedAt) ?? [];

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-white">
					<KeyRound size={15} /> API keys
				</h2>
				<Button variant="primary" size="sm" onClick={() => setCreating(true)}>
					<Plus size={14} /> Create key
				</Button>
			</div>
			{keys && keys.length === 0 ? (
				<EmptyState icon={<KeyRound size={18} />} title="No API keys">
					Keys are shown once, stored only as a SHA-256 hash, and can be revoked at any time. Agents send them as <code className="kbd">Authorization: Bearer amc_…</code>.
				</EmptyState>
			) : (
				<div className="panel divide-y divide-white/[0.05] overflow-hidden">
					{[...active, ...revoked].map((k) => {
						const agent = agents.find((a) => a.id === k.agentId);
						return (
							<div key={k.id} className={cx("flex flex-wrap items-center gap-4 px-5 py-3.5", !!k.revokedAt && "opacity-50")}>
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<span className="text-sm font-medium text-ink-100">{k.name}</span>
										{k.revokedAt && <Badge className="bg-rose-400/10 text-rose-300 ring-rose-400/20">Revoked</Badge>}
										{agent && (
											<Badge className="bg-white/[0.04] text-ink-300 ring-white/10">
												{agent.emoji} {agent.name}
											</Badge>
										)}
									</div>
									<p className="mt-0.5 font-mono text-xs text-ink-500">{k.prefix}…</p>
								</div>
								<div className="text-right text-xs text-ink-400">
									<div>Created {relTime(k.createdAt)}</div>
									<div>Last used {relTime(k.lastUsedAt)}</div>
								</div>
								{!k.revokedAt && (
									<Button
										size="sm"
										variant="danger"
										onClick={async () => {
											if (!confirm(`Revoke "${k.name}"? Agents using it stop working immediately.`)) return;
											await api(`/api/keys/${k.id}`, { method: "DELETE" });
											load();
										}}
									>
										Revoke
									</Button>
								)}
							</div>
						);
					})}
				</div>
			)}

			<Modal open={creating} onClose={() => setCreating(false)} title="Create API key">
				<form onSubmit={create} className="space-y-4">
					<div>
						<label className="label">Name</label>
						<input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="researcher on build server" required />
					</div>
					<div>
						<label className="label">Bind to agent (optional)</label>
						<select className="input" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
							<option value="">Any agent</option>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.emoji} {a.name}
								</option>
							))}
						</select>
						<p className="mt-1.5 text-xs text-ink-400">A bound key can only heartbeat as that agent, and its actions are attributed to it.</p>
					</div>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={() => setCreating(false)}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={!name.trim()}>
							Create
						</Button>
					</div>
				</form>
			</Modal>

			<Modal open={!!fresh} onClose={() => setFresh(null)} title={`Key created: ${fresh?.name ?? ""}`}>
				<div className="space-y-4">
					<div className="flex gap-2.5 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-200 ring-1 ring-amber-400/20">
						<AlertTriangle size={16} className="mt-0.5 shrink-0" />
						Copy it now. It is stored only as a SHA-256 hash and cannot be shown again.
					</div>
					<div className="flex items-center gap-2">
						<code className="flex-1 break-all rounded-lg bg-ink-950/80 px-3 py-2 font-mono text-xs text-cyan-200 ring-1 ring-white/10">{fresh?.token}</code>
						{fresh && <CopyButton text={fresh.token} />}
					</div>
					<div className="flex justify-end">
						<Button variant="primary" onClick={() => setFresh(null)}>
							Done
						</Button>
					</div>
				</div>
			</Modal>
		</section>
	);
}

interface McpInfo {
	endpoint: string;
	protocolVersions: string[];
	tools: string[];
}

type McpClient = "claude-desktop" | "claude-connector" | "claude-code" | "cursor" | "vscode";

const MCP_CLIENTS: { id: McpClient; label: string }[] = [
	{ id: "claude-desktop", label: "Claude Desktop" },
	{ id: "claude-connector", label: "Claude connector" },
	{ id: "claude-code", label: "Claude Code" },
	{ id: "cursor", label: "Cursor" },
	{ id: "vscode", label: "VS Code" },
];

/** Config snippets for popular MCP clients. The API key stays a placeholder; paste your own. */
function mcpSnippet(client: McpClient, endpoint: string): { file: string; code: string; note: string } {
	const json = (v: unknown) => JSON.stringify(v, null, 2);
	switch (client) {
		case "claude-desktop":
			return {
				file: "claude_desktop_config.json",
				note: "Bridges the remote endpoint through mcp-remote (needs Node.js). Keeping the key in env avoids a Windows argument-quoting bug with spaces. Restart Claude Desktop after saving.",
				code: json({
					mcpServers: {
						"mission-control": {
							command: "npx",
							args: ["-y", "mcp-remote", endpoint, "--header", "Authorization:${AMC_AUTH}"],
							env: { AMC_AUTH: "Bearer amc_your_key_here" },
						},
					},
				}),
			};
		case "claude-connector":
			return {
				file: "Customize → Connectors → Add custom connector",
				note: "The native remote connector is called from Anthropic's cloud, so the Worker must be publicly reachable (not localhost). Choose \"No sign-in\" and add a request header; header support may depend on your plan.",
				code: `Server URL:      ${endpoint}\nAuthentication:  No sign-in\nRequest header:  authorization = Bearer amc_your_key_here`,
			};
		case "claude-code":
			return {
				file: "terminal",
				note: "Adds the server over Streamable HTTP for the current project (use --scope user for all projects).",
				code: `claude mcp add --transport http mission-control ${endpoint} \\\n  --header "Authorization: Bearer $AMC_API_KEY"`,
			};
		case "cursor":
			return {
				file: "~/.cursor/mcp.json (or .cursor/mcp.json)",
				note: "Cursor resolves ${env:NAME} in headers, so the key stays in your shell environment.",
				code: json({
					mcpServers: {
						"mission-control": { url: endpoint, headers: { Authorization: "Bearer ${env:AMC_API_KEY}" } },
					},
				}),
			};
		case "vscode":
			return {
				file: ".vscode/mcp.json",
				note: "VS Code prompts for the key once and keeps it in its secret storage.",
				code: json({
					inputs: [{ type: "promptString", id: "amc-api-key", description: "Agent Mission Control API key", password: true }],
					servers: {
						"mission-control": { type: "http", url: endpoint, headers: { Authorization: "Bearer ${input:amc-api-key}" } },
					},
				}),
			};
	}
}

function McpSection() {
	const [info, setInfo] = useState<McpInfo | null>(null);
	const [client, setClient] = useState<McpClient>("claude-desktop");
	useEffect(() => {
		api<{ mcp: McpInfo }>("/api/catalog")
			.then((r) => setInfo(r.mcp))
			.catch(() => undefined);
	}, []);
	const endpoint = info?.endpoint ?? `${window.location.origin}/mcp`;
	const snippet = mcpSnippet(client, endpoint);

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-white">
					<Plug size={15} /> MCP server
				</h2>
				{info && <span className="text-xs text-ink-400">{info.tools.length} tools</span>}
			</div>
			<p className="mb-4 text-xs text-ink-400">
				Every agent action below is also an MCP tool, so Claude, Cursor or VS Code can drive the board directly. Use the same API key as a bearer token. Streamable HTTP, stateless,
				protocol versions {info ? info.protocolVersions.join(", ") : "2026-07-28 and earlier"}.
			</p>
			<div className="panel space-y-4 p-5">
				<div>
					<label className="label">Endpoint</label>
					<div className="flex items-center gap-2">
						<code className="flex-1 break-all rounded-lg bg-ink-950/80 px-3 py-2 font-mono text-xs text-cyan-200 ring-1 ring-white/10">{endpoint}</code>
						<CopyButton text={endpoint} />
					</div>
				</div>
				<div>
					<div className="mb-2 flex flex-wrap gap-1.5" role="tablist">
						{MCP_CLIENTS.map((c) => (
							<button
								key={c.id}
								role="tab"
								aria-selected={client === c.id}
								onClick={() => setClient(c.id)}
								className={cx(
									"rounded-lg px-2.5 py-1 text-xs ring-1 transition",
									client === c.id ? "bg-cyan-400/10 text-cyan-200 ring-cyan-400/30" : "text-ink-300 ring-white/10 hover:bg-white/[0.04]",
								)}
							>
								{c.label}
							</button>
						))}
					</div>
					<p className="mb-2 font-mono text-[11px] text-ink-500">{snippet.file}</p>
					<div className="relative">
						<Code>{snippet.code}</Code>
						<CopyButton text={snippet.code} className="absolute right-2 top-2" />
					</div>
					<p className="mt-2 text-xs text-ink-400">{snippet.note}</p>
				</div>
				{info && (
					<div className="flex flex-wrap gap-1.5">
						{info.tools.map((t) => (
							<code key={t} className="kbd">
								{t}
							</code>
						))}
					</div>
				)}
			</div>
		</section>
	);
}

function CatalogSection() {
	const [actions, setActions] = useState<CatalogEntry[]>([]);
	const [q, setQ] = useState("");
	const [open, setOpen] = useState<string | null>("heartbeat");
	useEffect(() => {
		api<{ actions: CatalogEntry[] }>("/api/catalog")
			.then((r) => setActions(r.actions))
			.catch(() => undefined);
	}, []);

	const groups = useMemo(() => {
		const f = q.toLowerCase();
		const list = actions.filter((a) => !f || `${a.method} ${a.path} ${a.summary} ${a.id}`.toLowerCase().includes(f));
		const map = new Map<string, CatalogEntry[]>();
		for (const a of list) map.set(a.group, [...(map.get(a.group) ?? []), a]);
		return [...map.entries()];
	}, [actions, q]);

	return (
		<section>
			<div className="mb-3 flex flex-wrap items-center justify-between gap-3">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-white">
					<BookOpen size={15} /> Action Catalog
				</h2>
				<div className="flex items-center gap-2">
					<div className="relative">
						<Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
						<input className="input h-8 w-56 py-0 pl-8 text-xs" placeholder="Filter actions…" value={q} onChange={(e) => setQ(e.target.value)} />
					</div>
					<a className="text-xs text-cyan-300 hover:underline" href="/api/catalog" target="_blank" rel="noreferrer">
						JSON
					</a>
					<a className="text-xs text-cyan-300 hover:underline" href="/api/openapi.json" target="_blank" rel="noreferrer">
						OpenAPI
					</a>
				</div>
			</div>
			<p className="mb-4 text-xs text-ink-400">
				Generated from the Worker's route table, so it is always in sync. Agents can fetch <code className="kbd">GET /api/catalog</code> to discover what they can do.
			</p>
			<div className="space-y-5">
				{groups.map(([group, list]) => (
					<div key={group}>
						<h3 className="mb-2 text-[11px] font-medium uppercase tracking-wider text-ink-400">{group}</h3>
						<div className="panel divide-y divide-white/[0.05] overflow-hidden">
							{list.map((a) => (
								<div key={a.id}>
									<button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.02]" onClick={() => setOpen(open === a.id ? null : a.id)}>
										<MethodBadge method={a.method} />
										<code className="font-mono text-xs text-ink-100">{a.path}</code>
										<span className="ml-auto truncate pl-3 text-xs text-ink-400">{a.summary}</span>
									</button>
									{open === a.id && (
										<div className="space-y-3 border-t border-white/[0.04] bg-ink-950/30 px-4 py-4">
											{a.description && <p className="text-xs text-ink-300">{a.description}</p>}
											{a.params.length > 0 && (
												<table className="w-full text-left text-xs">
													<thead className="text-ink-500">
														<tr>
															<th className="pb-1.5 font-medium">Param</th>
															<th className="pb-1.5 font-medium">In</th>
															<th className="pb-1.5 font-medium">Type</th>
															<th className="pb-1.5 font-medium">Description</th>
														</tr>
													</thead>
													<tbody className="text-ink-200">
														{a.params.map((p) => (
															<tr key={p.name + p.in} className="border-t border-white/[0.04]">
																<td className="py-1.5 pr-3 font-mono">
																	{p.name}
																	{p.required && <span className="text-rose-300">*</span>}
																</td>
																<td className="py-1.5 pr-3 text-ink-400">{p.in}</td>
																<td className="py-1.5 pr-3 font-mono text-ink-400">{p.enum ? p.enum.join(" | ") : p.type}</td>
																<td className="py-1.5 text-ink-300">{p.description}</td>
															</tr>
														))}
													</tbody>
												</table>
											)}
											<div className="relative">
												<Code>{a.curl}</Code>
												<CopyButton text={a.curl} className="absolute right-2 top-2" />
											</div>
										</div>
									)}
								</div>
							))}
						</div>
					</div>
				))}
			</div>
		</section>
	);
}
