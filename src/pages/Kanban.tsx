import { AnimatePresence, motion } from "framer-motion";
import { Bot, GripVertical, MessageSquare, Plus, Trash2, User } from "lucide-react";
import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from "react";
import type { Agent, Card, CardColumn, CardPriority, Comment } from "../../shared/types";
import { Badge, Button, Modal, PageHeader, useToast } from "../components/ui";
import { ApiError, api } from "../lib/api";
import { COLUMNS, PRIORITY, columnLabel, cx, relTime } from "../lib/format";
import { useStore } from "../lib/store";

export function KanbanPage() {
	const { cards, agents, upsertCard, now } = useStore();
	const toast = useToast();
	const [dragId, setDragId] = useState<string | null>(null);
	const [over, setOver] = useState<{ column: CardColumn; index: number } | null>(null);
	const [creating, setCreating] = useState<CardColumn | null>(null);
	const [openId, setOpenId] = useState<string | null>(null);
	const [filter, setFilter] = useState<string>("");

	const byColumn = useMemo(() => {
		const map = Object.fromEntries(COLUMNS.map((c) => [c.id, [] as Card[]])) as Record<CardColumn, Card[]>;
		for (const c of cards) {
			if (filter && c.assignee !== filter) continue;
			map[c.column]?.push(c);
		}
		for (const k of Object.keys(map) as CardColumn[]) map[k].sort((a, b) => a.position - b.position);
		return map;
	}, [cards, filter]);

	const dropIndex = (e: DragEvent<HTMLDivElement>, column: CardColumn) => {
		const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-card-id]")).filter((el) => el.dataset.cardId !== dragId);
		const y = e.clientY;
		let index = items.length;
		for (let i = 0; i < items.length; i++) {
			const r = items[i].getBoundingClientRect();
			if (y < r.top + r.height / 2) {
				index = i;
				break;
			}
		}
		setOver((prev) => (prev?.column === column && prev.index === index ? prev : { column, index }));
		return index;
	};

	const drop = async (e: DragEvent<HTMLDivElement>, column: CardColumn) => {
		e.preventDefault();
		const id = dragId ?? e.dataTransfer.getData("text/plain");
		const index = dropIndex(e, column);
		setDragId(null);
		setOver(null);
		const card = cards.find((c) => c.id === id);
		if (!card) return;
		const siblings = byColumn[column].filter((c) => c.id !== id);
		const sameSpot = card.column === column && byColumn[column].findIndex((c) => c.id === id) === index;
		if (sameSpot) return;

		// Optimistic update: compute a local position between the neighbours, then reconcile with the server.
		const before = siblings[index - 1]?.position;
		const after = siblings[index]?.position;
		const optimisticPos = before === undefined && after === undefined ? 1024 : before === undefined ? after! - 1024 : after === undefined ? before + 1024 : (before + after) / 2;
		const previous = card;
		upsertCard({ ...card, column, position: optimisticPos });
		try {
			const res = await api<{ card: Card }>(`/api/cards/${card.id}/move`, { method: "POST", body: { version: card.version, column, index } });
			upsertCard(res.card);
		} catch (err) {
			if (err instanceof ApiError && err.status === 409 && err.body.current) {
				upsertCard(err.body.current as Card);
				toast("That card was changed by someone else. Showing the latest version.", "error");
			} else {
				upsertCard({ ...previous, version: previous.version });
				toast(err instanceof Error ? err.message : "Move failed", "error");
			}
		}
	};

	return (
		<div className="mx-auto max-w-[1600px]">
			<PageHeader
				title="Kanban"
				subtitle="Drag cards between columns. Agents create, move, assign and comment through the API, and you see it here live."
				actions={
					<>
						<select className="input h-9 w-44 py-0" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by assignee">
							<option value="">All assignees</option>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.emoji} {a.name}
								</option>
							))}
						</select>
						<Button variant="primary" onClick={() => setCreating("backlog")}>
							<Plus size={15} /> New card
						</Button>
					</>
				}
			/>
			<div className="grid auto-cols-[minmax(200px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-4">
				{COLUMNS.map((col) => {
					const list = byColumn[col.id];
					return (
						<div
							key={col.id}
							className={cx("flex min-h-[60vh] flex-col rounded-2xl border bg-ink-900/50 p-3 transition-colors", over?.column === col.id ? "border-cyan-400/30 bg-cyan-400/[0.03]" : "border-white/[0.05]")}
							onDragOver={(e) => {
								e.preventDefault();
								e.dataTransfer.dropEffect = "move";
								dropIndex(e, col.id);
							}}
							onDragLeave={(e) => {
								if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
							}}
							onDrop={(e) => drop(e, col.id)}
						>
							<div className="mb-3 flex items-center justify-between px-1">
								<div className="flex items-center gap-2">
									<span className={cx("h-2 w-2 rounded-full", col.accent)} />
									<span className="text-sm font-medium text-ink-100">{col.label}</span>
									<span className="rounded-md bg-white/5 px-1.5 font-mono text-[11px] text-ink-400">{list.length}</span>
								</div>
								<button onClick={() => setCreating(col.id)} className="rounded-md p-1 text-ink-400 hover:bg-white/5 hover:text-ink-100" aria-label={`Add card to ${col.label}`}>
									<Plus size={15} />
								</button>
							</div>
							<div className="flex flex-1 flex-col gap-2">
								<AnimatePresence initial={false}>
									{list.map((card, i) => (
										<div key={card.id}>
											{over?.column === col.id && over.index === i && dragId && <DropLine />}
											<CardTile
												card={card}
												agents={agents}
												now={now}
												dragging={dragId === card.id}
												onDragStart={(e) => {
													e.dataTransfer.setData("text/plain", card.id);
													e.dataTransfer.effectAllowed = "move";
													setDragId(card.id);
												}}
												onDragEnd={() => {
													setDragId(null);
													setOver(null);
												}}
												onOpen={() => setOpenId(card.id)}
											/>
										</div>
									))}
								</AnimatePresence>
								{over?.column === col.id && over.index >= list.filter((c) => c.id !== dragId).length && dragId && <DropLine />}
								{list.length === 0 && !dragId && <p className="px-1 pt-2 text-xs text-ink-500">No cards</p>}
							</div>
						</div>
					);
				})}
			</div>
			<CreateCardModal column={creating} agents={agents} onClose={() => setCreating(null)} />
			<CardDetailModal cardId={openId} onClose={() => setOpenId(null)} />
		</div>
	);
}

function DropLine() {
	return <motion.div layoutId="drop-line" className="my-0.5 h-0.5 rounded-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.8)]" />;
}

function CardTile({
	card,
	agents,
	now,
	dragging,
	onDragStart,
	onDragEnd,
	onOpen,
}: {
	card: Card;
	agents: Agent[];
	now: number;
	dragging: boolean;
	onDragStart: (e: DragEvent<HTMLDivElement>) => void;
	onDragEnd: () => void;
	onOpen: () => void;
}) {
	const assignee = agents.find((a) => a.id === card.assignee);
	const p = PRIORITY[card.priority];
	return (
		<motion.div layout initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: dragging ? 0.4 : 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: "spring", stiffness: 500, damping: 40 }}>
			<div
				data-card-id={card.id}
				draggable
				onDragStart={onDragStart}
				onDragEnd={onDragEnd}
				onClick={onOpen}
				onKeyDown={(e) => e.key === "Enter" && onOpen()}
				tabIndex={0}
				role="button"
				className="group cursor-grab rounded-xl border border-white/[0.06] bg-ink-850 p-3 shadow-sm transition hover:border-white/15 hover:bg-ink-800 focus:outline-none focus:ring-2 focus:ring-cyan-400/30 active:cursor-grabbing"
			>
				<div className="flex items-start gap-2">
					<GripVertical size={14} className="mt-0.5 shrink-0 text-ink-600 group-hover:text-ink-400" />
					<p className="flex-1 text-sm leading-snug text-ink-100">{card.title}</p>
				</div>
				<div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-5">
					<Badge className={p.cls}>{p.label}</Badge>
					{card.labels.slice(0, 3).map((l) => (
						<Badge key={l} className="bg-white/[0.03] text-ink-300 ring-white/10">
							{l}
						</Badge>
					))}
				</div>
				<div className="mt-2.5 flex items-center justify-between pl-5 text-[11px] text-ink-400">
					<span className="flex items-center gap-1.5">
						{assignee ? (
							<>
								<span>{assignee.emoji}</span>
								<span className="text-ink-300">{assignee.name}</span>
							</>
						) : (
							<span className="text-ink-500">Unassigned</span>
						)}
					</span>
					<span className="flex items-center gap-2">
						{!!card.commentCount && (
							<span className="flex items-center gap-0.5">
								<MessageSquare size={11} /> {card.commentCount}
							</span>
						)}
						<span title={new Date(card.updatedAt).toISOString()}>{relTime(card.updatedAt, now)}</span>
					</span>
				</div>
			</div>
		</motion.div>
	);
}

function CreateCardModal({ column, agents, onClose }: { column: CardColumn | null; agents: Agent[]; onClose: () => void }) {
	const toast = useToast();
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [priority, setPriority] = useState<CardPriority>("medium");
	const [assignee, setAssignee] = useState("");
	const [col, setCol] = useState<CardColumn>("backlog");
	const [labels, setLabels] = useState("");
	useEffect(() => {
		if (column) setCol(column);
	}, [column]);

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		try {
			await api("/api/cards", {
				method: "POST",
				body: { title, description, priority, column: col, assignee: assignee || undefined, labels: labels.split(",").map((s) => s.trim()).filter(Boolean) },
			});
			setTitle("");
			setDescription("");
			setLabels("");
			onClose();
		} catch (err) {
			toast(err instanceof Error ? err.message : "Could not create card", "error");
		}
	};

	return (
		<Modal open={!!column} onClose={onClose} title="New card">
			<form onSubmit={submit} className="space-y-4">
				<div>
					<label className="label">Title</label>
					<input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
				</div>
				<div>
					<label className="label">Description</label>
					<textarea className="input min-h-24" value={description} onChange={(e) => setDescription(e.target.value)} />
				</div>
				<div className="grid grid-cols-2 gap-3">
					<div>
						<label className="label">Column</label>
						<select className="input" value={col} onChange={(e) => setCol(e.target.value as CardColumn)}>
							{COLUMNS.map((c) => (
								<option key={c.id} value={c.id}>
									{c.label}
								</option>
							))}
						</select>
					</div>
					<div>
						<label className="label">Priority</label>
						<select className="input" value={priority} onChange={(e) => setPriority(e.target.value as CardPriority)}>
							{Object.entries(PRIORITY).map(([k, v]) => (
								<option key={k} value={k}>
									{v.label}
								</option>
							))}
						</select>
					</div>
					<div>
						<label className="label">Assignee</label>
						<select className="input" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
							<option value="">Unassigned</option>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.emoji} {a.name}
								</option>
							))}
						</select>
					</div>
					<div>
						<label className="label">Labels</label>
						<input className="input" placeholder="comma, separated" value={labels} onChange={(e) => setLabels(e.target.value)} />
					</div>
				</div>
				<div className="flex justify-end gap-2 pt-1">
					<Button type="button" variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button type="submit" variant="primary" disabled={!title.trim()}>
						Create card
					</Button>
				</div>
			</form>
		</Modal>
	);
}

function CardDetailModal({ cardId, onClose }: { cardId: string | null; onClose: () => void }) {
	const { cards, agents, upsertCard, now } = useStore();
	const toast = useToast();
	const card = cards.find((c) => c.id === cardId) ?? null;
	const [comments, setComments] = useState<Comment[]>([]);
	const [draft, setDraft] = useState("");
	const [editing, setEditing] = useState<{ title: string; description: string } | null>(null);
	const id = card?.id;
	const commentCount = card?.commentCount ?? 0;

	// (Re)load comments when the card opens or its comment count changes (live updates).
	useEffect(() => {
		if (!id) {
			setComments([]);
			setEditing(null);
			return;
		}
		const ctrl = new AbortController();
		api<{ comments: Comment[] }>(`/api/cards/${id}`, { signal: ctrl.signal })
			.then((r) => setComments(r.comments))
			.catch(() => undefined);
		return () => ctrl.abort();
	}, [id, commentCount]);

	const handleConflict = (err: unknown) => {
		if (err instanceof ApiError && err.status === 409 && err.body.current) {
			upsertCard(err.body.current as Card);
			toast("Someone else changed this card first. Reloaded the latest version.", "error");
		} else toast(err instanceof Error ? err.message : "Update failed", "error");
	};

	const patch = async (body: Record<string, unknown>, path = "") => {
		if (!card) return;
		try {
			const res = await api<{ card: Card }>(`/api/cards/${card.id}${path}`, { method: path ? "POST" : "PATCH", body: { ...body, version: card.version } });
			upsertCard(res.card);
		} catch (err) {
			handleConflict(err);
		}
	};

	if (!card) return null;
	return (
		<Modal open={!!card} onClose={onClose} title={columnLabel(card.column)} wide>
			<div className="space-y-5">
				{editing ? (
					<div className="space-y-3">
						<input className="input text-base font-medium" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
						<textarea className="input min-h-28" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
						<div className="flex justify-end gap-2">
							<Button variant="ghost" size="sm" onClick={() => setEditing(null)}>
								Cancel
							</Button>
							<Button
								variant="primary"
								size="sm"
								onClick={async () => {
									await patch({ title: editing.title, description: editing.description });
									setEditing(null);
								}}
							>
								Save
							</Button>
						</div>
					</div>
				) : (
					<div onDoubleClick={() => setEditing({ title: card.title, description: card.description })}>
						<h3 className="text-lg font-semibold text-white">{card.title}</h3>
						<p className="mt-2 whitespace-pre-wrap text-sm text-ink-300">{card.description || <span className="text-ink-500">No description</span>}</p>
						<button className="mt-2 text-xs text-cyan-300 hover:underline" onClick={() => setEditing({ title: card.title, description: card.description })}>
							Edit
						</button>
					</div>
				)}

				<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
					<div>
						<label className="label">Column</label>
						<select className="input" value={card.column} onChange={(e) => patch({ column: e.target.value }, "/move")}>
							{COLUMNS.map((c) => (
								<option key={c.id} value={c.id}>
									{c.label}
								</option>
							))}
						</select>
					</div>
					<div>
						<label className="label">Priority</label>
						<select className="input" value={card.priority} onChange={(e) => patch({ priority: e.target.value })}>
							{Object.entries(PRIORITY).map(([k, v]) => (
								<option key={k} value={k}>
									{v.label}
								</option>
							))}
						</select>
					</div>
					<div className="col-span-2">
						<label className="label">Assignee</label>
						<select className="input" value={card.assignee ?? ""} onChange={(e) => patch({ assignee: e.target.value || null }, "/assign")}>
							<option value="">Unassigned</option>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.emoji} {a.name}
								</option>
							))}
						</select>
					</div>
				</div>

				<div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-400">
					<span>
						Created by <span className="text-ink-200">{card.createdBy}</span> · {relTime(card.createdAt, now)}
					</span>
					<span>Source: {card.source}</span>
					<span className="font-mono">v{card.version}</span>
					<span className="font-mono text-ink-500">{card.id}</span>
				</div>

				<div>
					<h4 className="mb-2 text-xs font-medium uppercase tracking-wider text-ink-400">Comments</h4>
					<div className="max-h-64 space-y-2 overflow-y-auto">
						{comments.map((c) => (
							<div key={c.id} className="rounded-lg bg-white/[0.03] p-3 ring-1 ring-white/[0.05]">
								<div className="mb-1 flex items-center gap-1.5 text-xs">
									{c.agentId ? <Bot size={12} className="text-cyan-300" /> : <User size={12} className="text-ink-300" />}
									<span className="font-medium text-ink-200">{c.author}</span>
									<span className="text-ink-500">· {relTime(c.createdAt, now)}</span>
								</div>
								<p className="whitespace-pre-wrap text-sm text-ink-200">{c.body}</p>
							</div>
						))}
						{comments.length === 0 && <p className="text-xs text-ink-500">No comments yet.</p>}
					</div>
					<form
						className="mt-3 flex gap-2"
						onSubmit={async (e) => {
							e.preventDefault();
							if (!draft.trim()) return;
							try {
								await api(`/api/cards/${card.id}/comments`, { method: "POST", body: { body: draft } });
								setDraft("");
							} catch (err) {
								toast(err instanceof Error ? err.message : "Comment failed", "error");
							}
						}}
					>
						<input className="input" placeholder="Write a comment…" value={draft} onChange={(e) => setDraft(e.target.value)} />
						<Button type="submit" disabled={!draft.trim()}>
							Send
						</Button>
					</form>
				</div>

				<div className="flex justify-between border-t border-white/[0.06] pt-4">
					<Button
						variant="danger"
						size="sm"
						onClick={async () => {
							if (!confirm(`Delete "${card.title}"?`)) return;
							await api(`/api/cards/${card.id}`, { method: "DELETE" }).catch((err) => toast(err.message, "error"));
							onClose();
						}}
					>
						<Trash2 size={13} /> Delete
					</Button>
					<Button size="sm" onClick={onClose}>
						Close
					</Button>
				</div>
			</div>
		</Modal>
	);
}
