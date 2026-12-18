// The MissionControl Durable Object: the single source of truth.
// One instance (named "main") owns all data in its private SQLite database, serves the API,
// pushes realtime updates over hibernatable WebSockets and runs housekeeping from its alarm.
import { DurableObject } from "cloudflare:workers";
import type {
	Agent,
	ApiKey,
	Card,
	CardColumn,
	Comment,
	EventCategory,
	EventLevel,
	FeedEvent,
	FormDef,
	FormField,
	RealtimeMessage,
	Webhook,
	WebhookPreset,
} from "../shared/types";
import { buildCatalog, buildOpenApi, type McpTool } from "./catalog";
import { newId, randomToken, sha256Hex, timingSafeEqual } from "./lib/crypto";
import { HttpError, bool, errorResponse, int, json, labels, oneOf, parseBody, readBodyLimited, readJson, str } from "./lib/http";
import { positionForIndex, renumber } from "./lib/kanban";
import { AGENT_STATUSES, clampInterval, computeHealth, offlineDeadline, type AgentStatus } from "../shared/presence";
import { FixedWindowLimiter } from "./lib/ratelimit";
import { SESSION_COOKIE, clearSessionCookie, parseCookies, sessionCookie, sessionKey, signSession, verifySession } from "./lib/session";
import { WEBHOOK_PRESETS, verifyWebhook } from "./lib/signatures";
import { MODERN_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, handleMcpRequest, listedTools } from "./mcp";
import { CARD_COLUMNS, CARD_PRIORITIES, EVENT_CATEGORIES, allowedMethods, isMcpPath, matchRoute, type RouteDef, type RouteMatch } from "./routes";
import { MIGRATIONS } from "./schema";

/** Header the Worker sets with the real client IP (any client-sent value is overwritten). */
export const CLIENT_IP_HEADER = "X-AMC-Client-IP";
/** Custom header the dashboard sends on state-changing requests (CSRF defense in depth). */
export const CSRF_HEADER = "X-AMC-Request";

const HOUR = 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_PER_IP = 5;
const LOGIN_MAX_GLOBAL = 50;
const KEY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const FORM_MAX_BODY = 32 * 1024;
const MAX_EVENT_DATA_CHARS = 16 * 1024;

type Caller =
	| { kind: "admin" }
	| { kind: "agent"; keyId: string; keyName: string; agentId: string | null }
	| { kind: "public" };

interface Ctx {
	req: Request;
	url: URL;
	params: Record<string, string>;
	caller: Caller;
	ip: string;
	route: RouteDef;
	/** Which interface the call came through; MCP calls are tagged in the activity feed. */
	via: "rest" | "mcp";
}

type Row = Record<string, SqlStorageValue>;

interface AgentRow extends Row {
	id: string;
	name: string;
	role: string;
	emoji: string;
	color: string;
	status: string;
	task: string | null;
	card_id: string | null;
	message: string | null;
	heartbeat_interval_sec: number;
	last_seen: number | null;
	hb_since_summary: number;
	desk: number;
	created_at: number;
}

interface CardRow extends Row {
	id: string;
	title: string;
	description: string;
	col: string;
	position: number;
	priority: string;
	assignee: string | null;
	labels: string;
	source: string;
	version: number;
	created_by: string;
	created_at: number;
	updated_at: number;
}

interface EventRow extends Row {
	id: string;
	ts: number;
	category: string;
	type: string;
	level: string;
	summary: string;
	agent_id: string | null;
	card_id: string | null;
	actor: string | null;
	data: string | null;
}

interface KeyRow extends Row {
	id: string;
	name: string;
	prefix: string;
	hash: string;
	agent_id: string | null;
	created_at: number;
	last_used_at: number | null;
	revoked_at: number | null;
}

interface FormRow extends Row {
	id: string;
	slug: string;
	title: string;
	description: string;
	fields: string;
	create_card: number;
	enabled: number;
	submissions: number;
	created_at: number;
	updated_at: number;
}

interface WebhookRow extends Row {
	id: string;
	name: string;
	preset: string;
	secret: string | null;
	header_name: string | null;
	create_card: number;
	enabled: number;
	deliveries: number;
	last_delivery_at: number | null;
	created_at: number;
}

export interface NewEvent {
	category: EventCategory;
	type: string;
	summary: string;
	level?: EventLevel;
	agentId?: string | null;
	cardId?: string | null;
	actor?: string | null;
	data?: unknown;
}

export class MissionControl extends DurableObject<Env> {
	private sql: SqlStorage;
	private keyCache = new Map<string, KeyRow | null>();
	private sessionKeyCache: Promise<Uint8Array> | null = null;
	private formLimiter: FixedWindowLimiter;
	private webhookLimiter = new FixedWindowLimiter(120, 60_000);
	private rejectLogLimiter = new FixedWindowLimiter(10, 60_000);

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.formLimiter = new FixedWindowLimiter(this.numVar(env.FORM_RATE_LIMIT_PER_MINUTE, 5), 60_000);
		ctx.blockConcurrencyWhile(async () => this.migrate());
		// Answer client "ping" frames without waking the object (free, keeps sockets healthy).
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	// ------------------------------------------------------------------ setup

	private migrate() {
		this.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
		const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'").toArray()[0];
		let version = row ? Number(row.value) : 0;
		while (version < MIGRATIONS.length) {
			this.ctx.storage.transactionSync(() => {
				this.sql.exec(MIGRATIONS[version]);
				version++;
				this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)", String(version));
			});
		}
	}

	private numVar(v: string | undefined, fallback: number): number {
		const n = Number(v);
		return Number.isFinite(n) && n > 0 ? n : fallback;
	}

	private get defaultInterval() {
		return clampInterval(this.env.DEFAULT_HEARTBEAT_INTERVAL_SEC, 60);
	}

	private getSessionKey(): Promise<Uint8Array> {
		this.sessionKeyCache ??= sessionKey(this.env.ADMIN_PASSWORD ?? "", this.env.SESSION_SECRET);
		return this.sessionKeyCache;
	}

	// ------------------------------------------------------------------ entry

	async fetch(req: Request): Promise<Response> {
		const url = new URL(req.url);
		const ip = req.headers.get(CLIENT_IP_HEADER) ?? "unknown";
		// The MCP endpoint answers every method itself (405 + Allow for GET/DELETE, after its Origin check).
		if (isMcpPath(url.pathname)) return this.handleMcp(req);
		const match = matchRoute(req.method, url.pathname);
		if (match === null) return errorResponse(new HttpError(404, "not_found", "No such route"));
		if (match === "method") {
			return errorResponse(new HttpError(405, "method_not_allowed", `${req.method} is not allowed here`, undefined, { Allow: allowedMethods(url.pathname).join(", ") }));
		}
		return this.execute(req, url, match, ip, null, "rest");
	}

	/** Runs a route's handler. With `caller` set, authentication already happened (MCP tool calls). */
	private async execute(req: Request, url: URL, match: RouteMatch, ip: string, caller: Caller | null, via: Ctx["via"]): Promise<Response> {
		try {
			if (caller && match.def.auth === "admin") throw new HttpError(403, "forbidden", "Not available to API keys");
			const who = caller ?? (await this.authenticate(req, url, match.def));
			const ctx: Ctx = { req, url, params: match.params, caller: who, ip, route: match.def, via };
			const handler = (this.handlers as Record<string, (c: Ctx) => Promise<Response> | Response>)[match.def.id];
			if (!handler) throw new HttpError(501, "not_implemented", match.def.id);
			return await handler(ctx);
		} catch (err) {
			if (err instanceof HttpError) return errorResponse(err);
			console.error("Unhandled error", err);
			return errorResponse(new HttpError(500, "internal_error", "Something went wrong"));
		}
	}

	// ------------------------------------------------------------------ MCP

	/** MCP over Streamable HTTP. Tool calls are dispatched to the REST handlers above, as the key's caller. */
	private handleMcp(req: Request): Promise<Response> {
		const ip = req.headers.get(CLIENT_IP_HEADER) ?? "unknown";
		return handleMcpRequest<Caller>(req, {
			authenticate: async (token) => {
				const key = await this.lookupKey(token);
				return key ? { kind: "agent", keyId: key.id, keyName: key.name, agentId: key.agent_id } : null;
			},
			callRoute: async (tool, args, caller) => {
				const internal = toolRequest(tool, args, new URL(req.url).origin);
				const url = new URL(internal.url);
				const match = matchRoute(internal.method, url.pathname);
				if (!match || match === "method" || match.def.id !== tool.route.id) {
					return { status: 400, body: { error: "validation", message: "Arguments do not form a valid request path" } };
				}
				const res = await this.execute(internal, url, match, ip, caller, "mcp");
				const text = await res.text();
				let body: unknown = null;
				try {
					body = text ? JSON.parse(text) : null;
				} catch {
					body = { message: text };
				}
				return { status: res.status, body };
			},
		});
	}

	// ------------------------------------------------------------------ auth

	private async authenticate(req: Request, url: URL, route: RouteDef): Promise<Caller> {
		if (route.auth === "public") return { kind: "public" };

		const authz = req.headers.get("authorization");
		if (authz && /^bearer\s+/i.test(authz) && (route.auth === "agent" || route.auth === "admin_or_agent")) {
			const token = authz.replace(/^bearer\s+/i, "").trim();
			const key = await this.lookupKey(token);
			if (!key) throw new HttpError(401, "invalid_api_key", "API key is invalid or revoked");
			return { kind: "agent", keyId: key.id, keyName: key.name, agentId: key.agent_id };
		}

		if (route.auth === "admin" || route.auth === "admin_or_agent") {
			if (!this.env.ADMIN_PASSWORD) throw new HttpError(503, "not_configured", "ADMIN_PASSWORD is not set");
			const token = parseCookies(req.headers.get("cookie"))[SESSION_COOKIE];
			const session = await verifySession(await this.getSessionKey(), token);
			if (!session) throw new HttpError(401, "unauthorized", "Sign in required");
			this.assertSameOrigin(req, url);
			// Cookie-authenticated writes must carry the custom header (cannot be sent cross-site without CORS).
			if (req.method !== "GET" && req.method !== "HEAD" && req.headers.get(CSRF_HEADER) !== "1") {
				throw new HttpError(403, "csrf", `Missing ${CSRF_HEADER} header`);
			}
			return { kind: "admin" };
		}
		throw new HttpError(401, "unauthorized", "API key required (Authorization: Bearer <key>)");
	}

	private assertSameOrigin(req: Request, url: URL) {
		const origin = req.headers.get("origin");
		if (origin && origin !== url.origin) throw new HttpError(403, "bad_origin", "Cross-origin request rejected");
	}

	private async lookupKey(token: string): Promise<KeyRow | null> {
		if (!token.startsWith("amc_") || token.length > 200) return null;
		const hash = await sha256Hex(token);
		let row = this.keyCache.get(hash);
		if (row === undefined) {
			row = this.sql.exec<KeyRow>("SELECT * FROM api_keys WHERE hash = ? AND revoked_at IS NULL", hash).toArray()[0] ?? null;
			this.keyCache.set(hash, row);
		}
		if (!row) return null;
		// Throttled last-used tracking keeps row writes low.
		const now = Date.now();
		if (!row.last_used_at || now - row.last_used_at > KEY_TOUCH_INTERVAL_MS) {
			row.last_used_at = now;
			this.sql.exec("UPDATE api_keys SET last_used_at = ? WHERE id = ?", now, row.id);
		}
		return row;
	}

	private actorLabel(c: Caller, agentId?: string | null): string {
		if (agentId) {
			const a = this.findAgent(agentId);
			if (a) return a.name;
		}
		if (c.kind === "agent") return c.agentId ? (this.findAgent(c.agentId)?.name ?? `key:${c.keyName}`) : `key:${c.keyName}`;
		if (c.kind === "admin") return "admin";
		return "public";
	}

	/** The agent an action is attributed to: explicit `agentId`, else the key's bound agent. */
	private actingAgent(c: Caller, explicit: unknown): string | null {
		if (typeof explicit === "string" && explicit) {
			const a = this.findAgent(explicit);
			if (!a) throw new HttpError(404, "agent_not_found", `No agent "${explicit}"`);
			return a.id;
		}
		return c.kind === "agent" ? c.agentId : null;
	}

	// ------------------------------------------------------------------ events & realtime

	emit(e: NewEvent): FeedEvent {
		const ts = Date.now();
		const id = newId("ev_");
		let data: string | null = null;
		if (e.data !== undefined) {
			data = JSON.stringify(e.data);
			if (data.length > MAX_EVENT_DATA_CHARS) data = JSON.stringify({ truncated: true, preview: data.slice(0, MAX_EVENT_DATA_CHARS) });
		}
		const row: EventRow = {
			id,
			ts,
			category: e.category,
			type: e.type,
			level: e.level ?? "info",
			summary: e.summary.slice(0, 500),
			agent_id: e.agentId ?? null,
			card_id: e.cardId ?? null,
			actor: e.actor ?? null,
			data,
		};
		this.sql.exec(
			"INSERT INTO events (id, ts, category, type, level, summary, agent_id, card_id, actor, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			row.id,
			row.ts,
			row.category,
			row.type,
			row.level,
			row.summary,
			row.agent_id,
			row.card_id,
			row.actor,
			row.data,
		);
		const event = toEvent(row);
		this.broadcast({ type: "event", event });
		return event;
	}

	/** Emits on behalf of a request; events caused through MCP carry `data.via = "mcp"`. */
	private emitAs(c: Ctx, e: NewEvent): FeedEvent {
		return this.emit(c.via === "mcp" ? tagVia(e) : e);
	}

	broadcast(msg: RealtimeMessage) {
		const payload = JSON.stringify(msg);
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(payload);
			} catch {
				// Socket already closing; the client reconnects or falls back to polling.
			}
		}
	}

	async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer) {
		// The dashboard only listens. "ping" is answered by the auto-response without waking us.
	}

	async webSocketClose(ws: WebSocket, code: number, reason: string) {
		try {
			if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
			else ws.close();
		} catch {
			// already closed
		}
	}

	async webSocketError(ws: WebSocket) {
		try {
			ws.close(1011, "error");
		} catch {
			// already closed
		}
	}

	// ------------------------------------------------------------------ alarm: offline detection, summaries, retention

	async alarm() {
		const now = Date.now();
		this.markOfflineAgents(now);

		const lastSummary = Number(this.ctx.storage.kv.get<number>("hb_summary_at") ?? 0);
		if (now - lastSummary >= HOUR) {
			this.summarizeHeartbeats(lastSummary || now - HOUR);
			this.ctx.storage.kv.put("hb_summary_at", now);
		}
		const lastPrune = Number(this.ctx.storage.kv.get<number>("pruned_at") ?? 0);
		if (now - lastPrune >= HOUR) {
			this.pruneEvents(now);
			this.ctx.storage.kv.put("pruned_at", now);
		}
		await this.scheduleNextAlarm(now);
	}

	markOfflineAgents(now = Date.now()): number {
		const rows = this.sql.exec<AgentRow>("SELECT * FROM agents WHERE status != 'offline' AND last_seen IS NOT NULL").toArray();
		let count = 0;
		for (const r of rows) {
			if (now < offlineDeadline(r.last_seen!, r.heartbeat_interval_sec)) continue;
			this.sql.exec("UPDATE agents SET status = 'offline' WHERE id = ?", r.id);
			count++;
			const missed = Math.floor((now - r.last_seen!) / (r.heartbeat_interval_sec * 1000));
			this.emit({
				category: "agent",
				type: "agent.offline",
				level: "warning",
				summary: `${r.name} went offline (no heartbeat for ${missed} intervals)`,
				agentId: r.id,
				actor: "system",
				data: { lastSeen: r.last_seen, lastSeenIso: new Date(r.last_seen!).toISOString(), intervalSec: r.heartbeat_interval_sec },
			});
			this.broadcast({ type: "agent", agent: this.agentById(r.id)! });
		}
		return count;
	}

	private summarizeHeartbeats(since: number) {
		const rows = this.sql.exec<{ id: string; name: string; n: number }>("SELECT id, name, hb_since_summary AS n FROM agents WHERE hb_since_summary > 0").toArray();
		if (rows.length === 0) return;
		const total = rows.reduce((s, r) => s + r.n, 0);
		this.sql.exec("UPDATE agents SET hb_since_summary = 0 WHERE hb_since_summary > 0");
		this.emit({
			category: "heartbeat",
			type: "heartbeat.summary",
			summary: `${total} heartbeat${total === 1 ? "" : "s"} from ${rows.length} agent${rows.length === 1 ? "" : "s"} since ${new Date(since).toISOString().slice(11, 16)} UTC`,
			actor: "system",
			data: { since, sinceIso: new Date(since).toISOString(), perAgent: Object.fromEntries(rows.map((r) => [r.name, r.n])) },
		});
	}

	pruneEvents(now = Date.now()): number {
		const days = this.numVar(this.env.RETENTION_DAYS, 30);
		const max = this.numVar(this.env.RETENTION_MAX_EVENTS, 10_000);
		let deleted = this.sql.exec("DELETE FROM events WHERE ts < ?", now - days * 24 * HOUR).rowsWritten;
		const cutoff = this.sql.exec<{ ts: number; id: string }>("SELECT ts, id FROM events ORDER BY ts DESC, id DESC LIMIT 1 OFFSET ?", max - 1).toArray()[0];
		if (cutoff) {
			deleted += this.sql.exec("DELETE FROM events WHERE ts < ? OR (ts = ? AND id < ?)", cutoff.ts, cutoff.ts, cutoff.id).rowsWritten;
		}
		return deleted;
	}

	/** Next alarm: the earliest agent offline deadline, but at least hourly for housekeeping. */
	private async scheduleNextAlarm(now = Date.now()) {
		let next = now + HOUR;
		const rows = this.sql
			.exec<{ last_seen: number; heartbeat_interval_sec: number }>("SELECT last_seen, heartbeat_interval_sec FROM agents WHERE status != 'offline' AND last_seen IS NOT NULL")
			.toArray();
		for (const r of rows) next = Math.min(next, offlineDeadline(r.last_seen, r.heartbeat_interval_sec) + 1000);
		await this.ctx.storage.setAlarm(Math.max(next, now + 1000));
	}

	/** Only moves the alarm earlier (each setAlarm is a billed row write). */
	private async ensureAlarmBy(at: number) {
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > at) await this.ctx.storage.setAlarm(at);
	}

	// ------------------------------------------------------------------ data access

	findAgent(idOrName: string): AgentRow | undefined {
		return this.sql.exec<AgentRow>("SELECT * FROM agents WHERE id = ? OR name = ? LIMIT 1", idOrName, idOrName).toArray()[0];
	}

	agentById(id: string): Agent | null {
		const r = this.sql.exec<AgentRow>("SELECT * FROM agents WHERE id = ?", id).toArray()[0];
		return r ? toAgent(r) : null;
	}

	private requireAgent(idOrName: string): AgentRow {
		const a = this.findAgent(idOrName);
		if (!a) throw new HttpError(404, "agent_not_found", `No agent "${idOrName}"`);
		return a;
	}

	private cardRow(id: string): CardRow | undefined {
		return this.sql.exec<CardRow>("SELECT * FROM cards WHERE id = ?", id).toArray()[0];
	}

	private requireCard(id: string): CardRow {
		const c = this.cardRow(id);
		if (!c) throw new HttpError(404, "card_not_found", `No card "${id}"`);
		return c;
	}

	private cardWithCount(id: string): Card {
		const r = this.requireCard(id);
		const n = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM comments WHERE card_id = ?", id).one().n;
		return { ...toCard(r), commentCount: n };
	}

	private listCards(filter: { column?: string; assignee?: string } = {}): Card[] {
		const where: string[] = [];
		const args: SqlStorageValue[] = [];
		if (filter.column) {
			where.push("c.col = ?");
			args.push(filter.column);
		}
		if (filter.assignee) {
			where.push("c.assignee = ?");
			args.push(filter.assignee);
		}
		const sql = `SELECT c.*, (SELECT COUNT(*) FROM comments m WHERE m.card_id = c.id) AS comment_count FROM cards c ${
			where.length ? "WHERE " + where.join(" AND ") : ""
		} ORDER BY c.col, c.position`;
		return this.sql.exec<CardRow & { comment_count: number }>(sql, ...args).toArray().map((r) => ({ ...toCard(r), commentCount: r.comment_count }));
	}

	private listAgents(): Agent[] {
		return this.sql.exec<AgentRow>("SELECT * FROM agents ORDER BY desk, created_at").toArray().map(toAgent);
	}

	private recentEvents(limit = 50): FeedEvent[] {
		return this.sql.exec<EventRow>("SELECT * FROM events ORDER BY ts DESC, id DESC LIMIT ?", limit).toArray().map(toEvent);
	}

	private columnPositions(col: string, excludeId?: string): { id: string; position: number }[] {
		return this.sql
			.exec<{ id: string; position: number }>("SELECT id, position FROM cards WHERE col = ? AND id != ? ORDER BY position", col, excludeId ?? "")
			.toArray();
	}

	private placeInColumn(col: string, index: number | undefined, excludeId?: string): number {
		let rows = this.columnPositions(col, excludeId);
		let pos = positionForIndex(
			rows.map((r) => r.position),
			index,
		);
		if (pos === null) {
			const fresh = renumber(rows.length);
			rows.forEach((r, i) => this.sql.exec("UPDATE cards SET position = ? WHERE id = ?", fresh[i], r.id));
			rows = this.columnPositions(col, excludeId);
			pos = positionForIndex(
				rows.map((r) => r.position),
				index,
			)!;
		}
		return pos;
	}

	/** Creates a card (used by the API, forms and webhooks). */
	createCardInternal(input: {
		title: string;
		description?: string;
		column?: CardColumn;
		priority?: string;
		assignee?: string | null;
		labels?: string[];
		source: string;
		createdBy: string;
		agentId?: string | null;
		via?: Ctx["via"];
	}): Card {
		const now = Date.now();
		const id = newId("card_");
		const col = input.column ?? "backlog";
		const position = this.placeInColumn(col, undefined);
		this.sql.exec(
			`INSERT INTO cards (id, title, description, col, position, priority, assignee, labels, source, version, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
			id,
			input.title,
			input.description ?? "",
			col,
			position,
			input.priority ?? "medium",
			input.assignee ?? null,
			JSON.stringify(input.labels ?? []),
			input.source,
			input.createdBy,
			now,
			now,
		);
		const card = this.cardWithCount(id);
		this.broadcast({ type: "card", card });
		const created: NewEvent = {
			category: "task",
			type: "card.created",
			summary: `${input.createdBy} created "${card.title}" in ${columnLabel(col)}`,
			cardId: id,
			agentId: input.agentId ?? null,
			actor: input.createdBy,
			data: { column: col, priority: card.priority, assignee: card.assignee, source: input.source },
		};
		this.emit(input.via === "mcp" ? tagVia(created) : created);
		return card;
	}

	/** Version-checked update. Throws 409 with the current card on a version mismatch. */
	private updateCardVersioned(id: string, expectedVersion: number | undefined, sets: Record<string, SqlStorageValue>): CardRow {
		if (expectedVersion === undefined) throw new HttpError(400, "validation", "`version` is required (optimistic concurrency)");
		const cols = Object.keys(sets);
		const assignments = cols.map((c) => `${c} = ?`).join(", ");
		const res = this.sql.exec(
			`UPDATE cards SET ${assignments}${cols.length ? ", " : ""}version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
			...cols.map((c) => sets[c]),
			Date.now(),
			id,
			expectedVersion,
		);
		if (res.rowsWritten === 0) {
			const current = this.cardRow(id);
			if (!current) throw new HttpError(404, "card_not_found", `No card "${id}"`);
			throw new HttpError(409, "version_conflict", `Card was changed by someone else (current version ${current.version})`, {
				current: { ...toCard(current) },
			});
		}
		return this.cardRow(id)!;
	}

	private resolveAssignee(v: unknown): string | null | undefined {
		if (v === undefined) return undefined;
		if (v === null || v === "") return null;
		if (typeof v !== "string") throw new HttpError(400, "validation", "`assignee` must be an agent id or name");
		return this.requireAgent(v).id;
	}

	// ------------------------------------------------------------------ handlers

	private handlers = {
		// ---------------- system
		health: () => json({ ok: true, time: Date.now() }),

		catalog: (c: Ctx) =>
			json({
				baseUrl: c.url.origin,
				actions: buildCatalog(c.url.origin, true),
				all: buildCatalog(c.url.origin, false),
				mcp: {
					endpoint: `${c.url.origin}/mcp`,
					transport: "streamable-http",
					auth: "Authorization: Bearer <API key>",
					protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
					latestProtocolVersion: MODERN_PROTOCOL_VERSION,
					tools: listedTools().map((t) => t.name),
				},
			}),

		openapi: (c: Ctx) => json(buildOpenApi(c.url.origin)),

		state: () =>
			json({
				serverTime: Date.now(),
				agents: this.listAgents(),
				cards: this.listCards(),
				events: this.recentEvents(50),
			}),

		websocket: (c: Ctx) => {
			if (c.req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "upgrade_required", "Expected a WebSocket upgrade");
			const pair = new WebSocketPair();
			const [client, server] = Object.values(pair);
			this.ctx.acceptWebSocket(server);
			server.send(JSON.stringify({ type: "hello", serverTime: Date.now() } satisfies RealtimeMessage));
			return new Response(null, { status: 101, webSocket: client });
		},

		// ---------------- auth
		login: async (c: Ctx) => {
			if (!this.env.ADMIN_PASSWORD) throw new HttpError(503, "not_configured", "ADMIN_PASSWORD secret is not set on this Worker");
			this.assertSameOrigin(c.req, c.url);
			const now = Date.now();
			const ipKey = `login:${c.ip}`;
			if (this.throttled(ipKey, LOGIN_MAX_PER_IP, now) || this.throttled("login:*", LOGIN_MAX_GLOBAL, now)) {
				throw new HttpError(429, "rate_limited", "Too many failed attempts. Try again in 15 minutes.", undefined, { "Retry-After": "900" });
			}
			const body = await readJson(c.req, 4096);
			const password = typeof body.password === "string" ? body.password : "";
			const ok = await timingSafeEqual(password, this.env.ADMIN_PASSWORD);
			if (!ok) {
				this.recordFailure(ipKey, now);
				this.recordFailure("login:*", now);
				this.emitAs(c, { category: "auth", type: "auth.login_failed", level: "warning", summary: "Failed dashboard sign-in attempt", actor: "public" });
				throw new HttpError(401, "invalid_password", "Wrong password");
			}
			this.sql.exec("DELETE FROM auth_throttle WHERE key = ?", ipKey);
			const token = await signSession(await this.getSessionKey(), now);
			this.emitAs(c, { category: "auth", type: "auth.login", level: "success", summary: "Admin signed in", actor: "admin" });
			return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, c.url) });
		},

		logout: (c: Ctx) => json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(c.url) }),

		session: async (c: Ctx) => {
			const token = parseCookies(c.req.headers.get("cookie"))[SESSION_COOKIE];
			const s = this.env.ADMIN_PASSWORD ? await verifySession(await this.getSessionKey(), token) : null;
			return json({ authenticated: !!s, configured: !!this.env.ADMIN_PASSWORD, expiresAt: s?.exp ?? null });
		},

		// ---------------- agents
		listAgents: () => json({ agents: this.listAgents(), serverTime: Date.now() }),

		registerAgent: async (c: Ctx) => {
			const b = await readJson(c.req);
			const name = str(b.name, "name", { required: true, max: 60 })!.trim();
			if (!/^[\w .\-@]+$/u.test(name)) throw new HttpError(400, "validation", "`name` may contain letters, digits, spaces, _ . - @");
			const role = str(b.role, "role", { max: 200 });
			const emoji = str(b.emoji, "emoji", { max: 16 });
			const color = str(b.color, "color", { max: 9 });
			if (color && !/^#[0-9a-fA-F]{3,8}$/.test(color)) throw new HttpError(400, "validation", "`color` must be a hex color");
			const interval = b.heartbeatIntervalSec !== undefined ? clampInterval(b.heartbeatIntervalSec, this.defaultInterval) : undefined;
			const existing = this.findAgent(name);
			if (existing) {
				this.sql.exec(
					"UPDATE agents SET role = COALESCE(?, role), emoji = COALESCE(?, emoji), color = COALESCE(?, color), heartbeat_interval_sec = COALESCE(?, heartbeat_interval_sec) WHERE id = ?",
					role ?? null,
					emoji ?? null,
					color ?? null,
					interval ?? null,
					existing.id,
				);
				const agent = this.agentById(existing.id)!;
				this.broadcast({ type: "agent", agent });
				return json({ agent, created: false });
			}
			const id = newId("agt_");
			const desk = this.sql.exec<{ d: number }>("SELECT COALESCE(MAX(desk) + 1, 0) AS d FROM agents").one().d;
			this.sql.exec(
				"INSERT INTO agents (id, name, role, emoji, color, status, heartbeat_interval_sec, desk, created_at) VALUES (?, ?, ?, ?, ?, 'offline', ?, ?, ?)",
				id,
				name,
				role ?? "",
				emoji ?? "🤖",
				color ?? pickColor(desk),
				interval ?? this.defaultInterval,
				desk,
				Date.now(),
			);
			const agent = this.agentById(id)!;
			this.broadcast({ type: "agent", agent });
			this.emitAs(c, { category: "agent", type: "agent.registered", summary: `Agent ${name} registered`, agentId: id, actor: this.actorLabel(c.caller) });
			return json({ agent, created: true }, 201);
		},

		heartbeat: async (c: Ctx) => {
			const b = await readJson(c.req, 16 * 1024);
			const ident = c.params.agent;
			let a = this.findAgent(ident);
			if (!a) {
				// Unknown agent: auto-register on first heartbeat so `curl` one-liners just work.
				if (!/^[\w .\-@]{1,60}$/u.test(ident)) throw new HttpError(404, "agent_not_found", `No agent "${ident}"`);
				const id = newId("agt_");
				const desk = this.sql.exec<{ d: number }>("SELECT COALESCE(MAX(desk) + 1, 0) AS d FROM agents").one().d;
				this.sql.exec(
					"INSERT INTO agents (id, name, color, status, heartbeat_interval_sec, desk, created_at) VALUES (?, ?, ?, 'offline', ?, ?, ?)",
					id,
					ident,
					pickColor(desk),
					this.defaultInterval,
					desk,
					Date.now(),
				);
				this.emitAs(c, { category: "agent", type: "agent.registered", summary: `Agent ${ident} registered (first heartbeat)`, agentId: id, actor: this.actorLabel(c.caller) });
				a = this.findAgent(id)!;
			}
			if (c.caller.kind === "agent" && c.caller.agentId && c.caller.agentId !== a.id) {
				throw new HttpError(403, "forbidden", "This API key is bound to a different agent");
			}
			const status = (oneOf(b.status, "status", AGENT_STATUSES) ?? "idle") as AgentStatus;
			const taskIn = str(b.task, "task", { max: 300 });
			const message = str(b.message, "message", { max: 500 }) ?? null;
			const cardIdIn = str(b.cardId, "cardId", { max: 64 });
			const task = taskIn !== undefined ? taskIn : status === "working" ? a.task : null;
			const cardId = cardIdIn !== undefined ? cardIdIn : status === "working" ? a.card_id : null;
			const interval = b.heartbeatIntervalSec !== undefined ? clampInterval(b.heartbeatIntervalSec, a.heartbeat_interval_sec) : a.heartbeat_interval_sec;
			const now = Date.now();
			const prevHealth = computeHealth({ status: a.status as AgentStatus, lastSeen: a.last_seen, heartbeatIntervalSec: a.heartbeat_interval_sec }, now);

			this.sql.exec(
				"UPDATE agents SET status = ?, task = ?, card_id = ?, message = ?, heartbeat_interval_sec = ?, last_seen = ?, hb_since_summary = hb_since_summary + 1 WHERE id = ?",
				status,
				task ?? null,
				cardId ?? null,
				message,
				interval,
				now,
				a.id,
			);
			const agent = this.agentById(a.id)!;
			this.broadcast({ type: "agent", agent });

			// Only meaningful changes reach the feed; routine heartbeats are summarized hourly.
			const actor = agent.name;
			if (prevHealth === "offline" && status !== "offline") {
				this.emitAs(c, { category: "agent", type: "agent.online", level: "success", summary: `${agent.name} is online (${status})`, agentId: a.id, actor });
			} else if (a.status !== status) {
				this.emitAs(c, { category: "agent", type: "agent.status", summary: `${agent.name} is now ${status}`, agentId: a.id, actor, data: { from: a.status, to: status } });
			}
			if ((task ?? null) !== (a.task ?? null) && task) {
				this.emitAs(c, { category: "agent", type: "agent.task", summary: `${agent.name} started: ${task}`, agentId: a.id, cardId: cardId ?? null, actor, data: { task, message } });
			}
			if (status !== "offline") await this.ensureAlarmBy(offlineDeadline(now, interval) + 1000);
			return json({ ok: true, agent, nextHeartbeatInSec: interval });
		},

		updateAgent: async (c: Ctx) => {
			const a = this.requireAgent(c.params.agent);
			const b = await readJson(c.req);
			const color = str(b.color, "color", { max: 9 });
			if (color && !/^#[0-9a-fA-F]{3,8}$/.test(color)) throw new HttpError(400, "validation", "`color` must be a hex color");
			this.sql.exec(
				"UPDATE agents SET role = COALESCE(?, role), emoji = COALESCE(?, emoji), color = COALESCE(?, color), heartbeat_interval_sec = COALESCE(?, heartbeat_interval_sec) WHERE id = ?",
				str(b.role, "role", { max: 200 }) ?? null,
				str(b.emoji, "emoji", { max: 16 }) ?? null,
				color ?? null,
				b.heartbeatIntervalSec !== undefined ? clampInterval(b.heartbeatIntervalSec, a.heartbeat_interval_sec) : null,
				a.id,
			);
			const agent = this.agentById(a.id)!;
			this.broadcast({ type: "agent", agent });
			return json({ agent });
		},

		deleteAgent: (c: Ctx) => {
			const a = this.requireAgent(c.params.agent);
			this.sql.exec("DELETE FROM agents WHERE id = ?", a.id);
			this.sql.exec("UPDATE cards SET assignee = NULL WHERE assignee = ?", a.id);
			this.broadcast({ type: "agent_deleted", id: a.id });
			this.emitAs(c, { category: "agent", type: "agent.deleted", summary: `Agent ${a.name} removed`, actor: this.actorLabel(c.caller) });
			return json({ ok: true });
		},

		// ---------------- kanban
		listCards: (c: Ctx) => {
			const column = oneOf(c.url.searchParams.get("column"), "column", CARD_COLUMNS);
			const assigneeQ = c.url.searchParams.get("assignee");
			const assignee = assigneeQ ? this.requireAgent(assigneeQ).id : undefined;
			return json({ cards: this.listCards({ column, assignee }) });
		},

		createCard: async (c: Ctx) => {
			const b = await readJson(c.req);
			const agentId = this.actingAgent(c.caller, b.agentId);
			const card = this.createCardInternal({
				title: str(b.title, "title", { required: true, max: 200 })!,
				description: str(b.description, "description", { max: 10_000 }),
				column: oneOf(b.column, "column", CARD_COLUMNS),
				priority: oneOf(b.priority, "priority", CARD_PRIORITIES),
				assignee: this.resolveAssignee(b.assignee),
				labels: labels(b.labels),
				source: c.caller.kind === "agent" ? "agent" : "manual",
				createdBy: this.actorLabel(c.caller, agentId),
				agentId,
				via: c.via,
			});
			return json({ card }, 201);
		},

		getCard: (c: Ctx) => {
			const card = this.cardWithCount(c.params.id);
			const comments = this.sql
				.exec<Row>("SELECT * FROM comments WHERE card_id = ? ORDER BY created_at", card.id)
				.toArray()
				.map(toComment);
			return json({ card, comments });
		},

		updateCard: async (c: Ctx) => {
			const b = await readJson(c.req);
			const agentId = this.actingAgent(c.caller, b.agentId);
			const sets: Record<string, SqlStorageValue> = {};
			const title = str(b.title, "title", { max: 200 });
			if (title !== undefined) sets.title = title;
			if (b.description !== undefined) sets.description = str(b.description, "description", { max: 10_000 }) ?? "";
			const priority = oneOf(b.priority, "priority", CARD_PRIORITIES);
			if (priority) sets.priority = priority;
			const lbls = labels(b.labels);
			if (lbls) sets.labels = JSON.stringify(lbls);
			if (b.column !== undefined || b.assignee !== undefined) {
				throw new HttpError(400, "validation", "Use /move to change the column and /assign to change the assignee");
			}
			const before = this.requireCard(c.params.id);
			const row = this.updateCardVersioned(c.params.id, int(b.version, "version"), sets);
			const card = this.cardWithCount(row.id);
			this.broadcast({ type: "card", card });
			const changed = Object.keys(sets);
			this.emitAs(c, {
				category: "task",
				type: "card.updated",
				summary: `${this.actorLabel(c.caller, agentId)} updated "${card.title}"${changed.length ? ` (${changed.join(", ")})` : ""}`,
				cardId: card.id,
				agentId,
				actor: this.actorLabel(c.caller, agentId),
				data: { fields: changed, version: card.version, previousTitle: before.title !== card.title ? before.title : undefined },
			});
			return json({ card });
		},

		moveCard: async (c: Ctx) => {
			const b = await readJson(c.req);
			const agentId = this.actingAgent(c.caller, b.agentId);
			const column = oneOf(b.column, "column", CARD_COLUMNS);
			if (!column) throw new HttpError(400, "validation", "`column` is required");
			const before = this.requireCard(c.params.id);
			const version = int(b.version, "version");
			if (version !== undefined && version !== before.version) {
				throw new HttpError(409, "version_conflict", `Card was changed by someone else (current version ${before.version})`, { current: toCard(before) });
			}
			const position = this.placeInColumn(column, int(b.index, "index"), before.id);
			const row = this.updateCardVersioned(before.id, version, { col: column, position });
			const card = this.cardWithCount(row.id);
			this.broadcast({ type: "card", card });
			if (before.col !== column) {
				this.emitAs(c, {
					category: "task",
					type: "card.moved",
					level: column === "done" ? "success" : "info",
					summary: `${this.actorLabel(c.caller, agentId)} moved "${card.title}" from ${columnLabel(before.col)} to ${columnLabel(column)}`,
					cardId: card.id,
					agentId,
					actor: this.actorLabel(c.caller, agentId),
					data: { from: before.col, to: column, version: card.version },
				});
			}
			return json({ card });
		},

		assignCard: async (c: Ctx) => {
			const b = await readJson(c.req);
			if (!("assignee" in b)) throw new HttpError(400, "validation", "`assignee` is required (null to unassign)");
			const agentId = this.actingAgent(c.caller, b.agentId);
			const assignee = this.resolveAssignee(b.assignee) ?? null;
			const row = this.updateCardVersioned(c.params.id, int(b.version, "version"), { assignee });
			const card = this.cardWithCount(row.id);
			this.broadcast({ type: "card", card });
			const who = assignee ? (this.agentById(assignee)?.name ?? assignee) : null;
			this.emitAs(c, {
				category: "task",
				type: "card.assigned",
				summary: who ? `"${card.title}" assigned to ${who}` : `"${card.title}" unassigned`,
				cardId: card.id,
				agentId: assignee ?? agentId,
				actor: this.actorLabel(c.caller, agentId),
				data: { assignee, version: card.version },
			});
			return json({ card });
		},

		commentCard: async (c: Ctx) => {
			const b = await readJson(c.req);
			const card = this.requireCard(c.params.id);
			const agentId = this.actingAgent(c.caller, b.agentId);
			const body = str(b.body, "body", { required: true, max: 5000 })!;
			const author = this.actorLabel(c.caller, agentId);
			const id = newId("cmt_");
			const now = Date.now();
			this.sql.exec("INSERT INTO comments (id, card_id, author, agent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, card.id, author, agentId, body, now);
			const fresh = this.cardWithCount(card.id);
			this.broadcast({ type: "card", card: fresh });
			this.emitAs(c, {
				category: "task",
				type: "card.commented",
				summary: `${author} commented on "${card.title}": ${body.slice(0, 120)}`,
				cardId: card.id,
				agentId,
				actor: author,
				data: { commentId: id },
			});
			return json({ comment: { id, cardId: card.id, author, agentId, body, createdAt: now } satisfies Comment }, 201);
		},

		deleteCard: (c: Ctx) => {
			const card = this.requireCard(c.params.id);
			this.sql.exec("DELETE FROM comments WHERE card_id = ?", card.id);
			this.sql.exec("DELETE FROM cards WHERE id = ?", card.id);
			this.broadcast({ type: "card_deleted", id: card.id });
			this.emitAs(c, { category: "task", type: "card.deleted", summary: `"${card.title}" deleted`, cardId: card.id, actor: this.actorLabel(c.caller) });
			return json({ ok: true });
		},

		// ---------------- activity
		listEvents: (c: Ctx) => {
			const sp = c.url.searchParams;
			const where: string[] = [];
			const args: SqlStorageValue[] = [];
			const cats = (sp.get("category") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
			for (const cat of cats) oneOf(cat, "category", EVENT_CATEGORIES);
			if (cats.length) {
				where.push(`category IN (${cats.map(() => "?").join(",")})`);
				args.push(...cats);
			}
			const agentQ = sp.get("agent");
			if (agentQ) {
				const a = this.findAgent(agentQ);
				where.push("agent_id = ?");
				args.push(a ? a.id : agentQ);
			}
			const q = sp.get("q")?.trim();
			if (q) {
				const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
				where.push("(summary LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\' OR actor LIKE ? ESCAPE '\\')");
				args.push(like, like, like);
			}
			const before = sp.get("before");
			if (before) {
				const [tsStr, id] = before.split("~");
				const ts = Number(tsStr);
				if (!Number.isFinite(ts) || !id) throw new HttpError(400, "validation", "Invalid `before` cursor");
				where.push("(ts < ? OR (ts = ? AND id < ?))");
				args.push(ts, ts, id);
			}
			const limit = Math.min(200, Math.max(1, int(sp.get("limit"), "limit") ?? 50));
			const rows = this.sql
				.exec<EventRow>(`SELECT * FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ts DESC, id DESC LIMIT ?`, ...args, limit + 1)
				.toArray();
			const page = rows.slice(0, limit).map(toEvent);
			const last = page[page.length - 1];
			return json({ events: page, nextCursor: rows.length > limit && last ? `${last.ts}~${last.id}` : null });
		},

		logEvent: async (c: Ctx) => {
			const b = await readJson(c.req);
			const agentId = this.actingAgent(c.caller, b.agentId);
			const event = this.emitAs(c, {
				category: oneOf(b.category, "category", EVENT_CATEGORIES) ?? "agent",
				type: str(b.type, "type", { max: 60 }) ?? "custom",
				level: oneOf(b.level, "level", ["info", "success", "warning", "error"] as const) ?? "info",
				summary: str(b.summary, "summary", { required: true, max: 500 })!,
				agentId,
				cardId: str(b.cardId, "cardId", { max: 64 }) ?? null,
				actor: this.actorLabel(c.caller, agentId),
				data: b.data,
			});
			return json({ event }, 201);
		},

		// ---------------- forms
		listForms: () => json({ forms: this.sql.exec<FormRow>("SELECT * FROM forms ORDER BY created_at DESC").toArray().map(toForm) }),

		createForm: async (c: Ctx) => {
			const b = await readJson(c.req);
			const title = str(b.title, "title", { required: true, max: 120 })!;
			const slug = normalizeSlug(str(b.slug, "slug", { max: 60 }) ?? title) || randomToken(4).toLowerCase();
			if (this.sql.exec("SELECT 1 FROM forms WHERE slug = ?", slug).toArray().length) throw new HttpError(409, "slug_taken", `Slug "${slug}" is already used`);
			const fields = validateFields(b.fields);
			const now = Date.now();
			const id = newId("frm_");
			this.sql.exec(
				"INSERT INTO forms (id, slug, title, description, fields, create_card, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
				id,
				slug,
				title,
				str(b.description, "description", { max: 1000 }) ?? "",
				JSON.stringify(fields),
				bool(b.createCard) ? 1 : 0,
				now,
				now,
			);
			this.emitAs(c, { category: "form", type: "form.created", summary: `Form "${title}" created at /f/${slug}`, actor: "admin" });
			return json({ form: toForm(this.sql.exec<FormRow>("SELECT * FROM forms WHERE id = ?", id).one()) }, 201);
		},

		updateForm: async (c: Ctx) => {
			const f = this.sql.exec<FormRow>("SELECT * FROM forms WHERE id = ?", c.params.id).toArray()[0];
			if (!f) throw new HttpError(404, "form_not_found", "No such form");
			const b = await readJson(c.req);
			let slug = f.slug;
			if (b.slug !== undefined) {
				slug = normalizeSlug(str(b.slug, "slug", { required: true, max: 60 })!);
				if (!slug) throw new HttpError(400, "validation", "Invalid slug");
				if (slug !== f.slug && this.sql.exec("SELECT 1 FROM forms WHERE slug = ?", slug).toArray().length) throw new HttpError(409, "slug_taken", `Slug "${slug}" is already used`);
			}
			this.sql.exec(
				"UPDATE forms SET slug = ?, title = ?, description = ?, fields = ?, create_card = ?, enabled = ?, updated_at = ? WHERE id = ?",
				slug,
				str(b.title, "title", { max: 120 }) ?? f.title,
				b.description !== undefined ? (str(b.description, "description", { max: 1000 }) ?? "") : f.description,
				b.fields !== undefined ? JSON.stringify(validateFields(b.fields)) : f.fields,
				b.createCard !== undefined ? (bool(b.createCard) ? 1 : 0) : f.create_card,
				b.enabled !== undefined ? (bool(b.enabled) ? 1 : 0) : f.enabled,
				Date.now(),
				f.id,
			);
			return json({ form: toForm(this.sql.exec<FormRow>("SELECT * FROM forms WHERE id = ?", f.id).one()) });
		},

		deleteForm: (c: Ctx) => {
			const f = this.sql.exec<FormRow>("SELECT * FROM forms WHERE id = ?", c.params.id).toArray()[0];
			if (!f) throw new HttpError(404, "form_not_found", "No such form");
			this.sql.exec("DELETE FROM forms WHERE id = ?", f.id);
			this.emitAs(c, { category: "form", type: "form.deleted", summary: `Form "${f.title}" deleted`, actor: "admin" });
			return json({ ok: true });
		},

		getPublicForm: (c: Ctx) => {
			const f = this.sql.exec<FormRow>("SELECT * FROM forms WHERE slug = ? AND enabled = 1", c.params.slug).toArray()[0];
			if (!f) throw new HttpError(404, "form_not_found", "This form does not exist or is closed");
			const form = toForm(f);
			return json({ form: { slug: form.slug, title: form.title, description: form.description, fields: form.fields } }, 200, {
				"Cache-Control": "public, max-age=30",
			});
		},

		submitForm: async (c: Ctx) => {
			const f = this.sql.exec<FormRow>("SELECT * FROM forms WHERE slug = ? AND enabled = 1", c.params.slug).toArray()[0];
			if (!f) throw new HttpError(404, "form_not_found", "This form does not exist or is closed");
			const limit = this.formLimiter.hit(`${c.ip}|${f.slug}`);
			if (!limit.allowed) {
				throw new HttpError(429, "rate_limited", "Too many submissions. Please wait a minute.", undefined, {
					"Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)),
				});
			}
			const raw = await readBodyLimited(c.req, FORM_MAX_BODY);
			const parsed = await parseBody(raw, c.req.headers.get("content-type"));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "validation", "Expected form fields");
			const input = parsed as Record<string, unknown>;
			// Honeypot: bots fill every field. Pretend success, record nothing.
			if (typeof input._gotcha === "string" && input._gotcha.length > 0) return json({ ok: true });

			const form = toForm(f);
			const values: Record<string, string | number | boolean> = {};
			for (const field of form.fields) values[field.name] = coerceField(field, input[field.name]);
			this.sql.exec("UPDATE forms SET submissions = submissions + 1 WHERE id = ?", f.id);
			const first = form.fields.find((x) => typeof values[x.name] === "string" && values[x.name]);
			const headline = first ? String(values[first.name]).slice(0, 80) : "new submission";
			let cardId: string | null = null;
			if (f.create_card) {
				const card = this.createCardInternal({
					title: `${form.title}: ${headline}`,
					description: form.fields.map((x) => `**${x.label}:** ${values[x.name] ?? ""}`).join("\n"),
					source: "form",
					createdBy: `form:${form.slug}`,
					labels: ["form"],
				});
				cardId = card.id;
			}
			this.emitAs(c, {
				category: "form",
				type: "form.submission",
				level: "success",
				summary: `New "${form.title}" submission: ${headline}`,
				cardId,
				actor: `form:${form.slug}`,
				data: { form: form.slug, values },
			});
			return json({ ok: true });
		},

		// ---------------- webhooks
		listWebhooks: () => json({ webhooks: this.sql.exec<WebhookRow>("SELECT * FROM webhooks ORDER BY created_at DESC").toArray().map(toWebhook) }),

		createWebhook: async (c: Ctx) => {
			const b = await readJson(c.req);
			const name = str(b.name, "name", { required: true, max: 80 })!;
			const preset = (oneOf(b.preset, "preset", WEBHOOK_PRESETS) ?? "none") as WebhookPreset;
			const secret = str(b.secret, "secret", { max: 500 }) ?? null;
			if (preset !== "none" && !secret) throw new HttpError(400, "validation", "This preset needs a `secret`");
			const id = "wh_" + randomToken(12);
			this.sql.exec(
				"INSERT INTO webhooks (id, name, preset, secret, header_name, create_card, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
				id,
				name,
				preset,
				secret,
				str(b.headerName, "headerName", { max: 80 }) ?? null,
				bool(b.createCard) ? 1 : 0,
				Date.now(),
			);
			this.emitAs(c, { category: "webhook", type: "webhook.created", summary: `Webhook "${name}" created (${preset})`, actor: "admin" });
			return json({ webhook: toWebhook(this.sql.exec<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", id).one()), url: `${c.url.origin}/hooks/${id}` }, 201);
		},

		updateWebhook: async (c: Ctx) => {
			const w = this.sql.exec<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", c.params.id).toArray()[0];
			if (!w) throw new HttpError(404, "webhook_not_found", "No such webhook");
			const b = await readJson(c.req);
			const preset = oneOf(b.preset, "preset", WEBHOOK_PRESETS) ?? w.preset;
			const secret = b.secret !== undefined ? (str(b.secret, "secret", { max: 500 }) ?? null) : w.secret;
			if (preset !== "none" && !secret) throw new HttpError(400, "validation", "This preset needs a `secret`");
			this.sql.exec(
				"UPDATE webhooks SET name = ?, preset = ?, secret = ?, header_name = ?, create_card = ?, enabled = ? WHERE id = ?",
				str(b.name, "name", { max: 80 }) ?? w.name,
				preset,
				secret,
				b.headerName !== undefined ? (str(b.headerName, "headerName", { max: 80 }) ?? null) : w.header_name,
				b.createCard !== undefined ? (bool(b.createCard) ? 1 : 0) : w.create_card,
				b.enabled !== undefined ? (bool(b.enabled) ? 1 : 0) : w.enabled,
				w.id,
			);
			return json({ webhook: toWebhook(this.sql.exec<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", w.id).one()) });
		},

		deleteWebhook: (c: Ctx) => {
			const w = this.sql.exec<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", c.params.id).toArray()[0];
			if (!w) throw new HttpError(404, "webhook_not_found", "No such webhook");
			this.sql.exec("DELETE FROM webhooks WHERE id = ?", w.id);
			this.emitAs(c, { category: "webhook", type: "webhook.deleted", summary: `Webhook "${w.name}" deleted`, actor: "admin" });
			return json({ ok: true });
		},

		receiveWebhook: async (c: Ctx) => {
			const w = this.sql.exec<WebhookRow>("SELECT * FROM webhooks WHERE id = ? AND enabled = 1", c.params.id).toArray()[0];
			if (!w) throw new HttpError(404, "webhook_not_found", "Unknown webhook");
			if (!this.webhookLimiter.hit(`${c.ip}|${w.id}`).allowed) throw new HttpError(429, "rate_limited", "Too many requests");
			const maxBytes = this.numVar(this.env.WEBHOOK_MAX_BODY_BYTES, 256 * 1024);
			const raw = await readBodyLimited(c.req, maxBytes);
			const verdict = await verifyWebhook({ preset: w.preset as WebhookPreset, secret: w.secret, headerName: w.header_name }, c.req.headers, raw);
			if (!verdict.ok) {
				if (this.rejectLogLimiter.hit(w.id).allowed) {
					this.emitAs(c, {
						category: "webhook",
						type: "webhook.rejected",
						level: "warning",
						summary: `Rejected delivery to "${w.name}": ${verdict.reason}`,
						actor: "public",
						data: { webhookId: w.id, preset: w.preset },
					});
				}
				throw new HttpError(401, "invalid_signature", verdict.reason ?? "Signature verification failed");
			}
			const payload = await parseBody(raw, c.req.headers.get("content-type"));
			const eventName = inferWebhookEvent(c.req.headers, payload);
			const now = Date.now();
			this.sql.exec("UPDATE webhooks SET deliveries = deliveries + 1, last_delivery_at = ? WHERE id = ?", now, w.id);
			let cardId: string | null = null;
			if (w.create_card) {
				const card = this.createCardInternal({
					title: `${w.name}: ${eventName}`.slice(0, 200),
					description: "```json\n" + JSON.stringify(payload, null, 2).slice(0, 4000) + "\n```",
					source: "webhook",
					createdBy: `webhook:${w.name}`,
					labels: ["webhook"],
				});
				cardId = card.id;
			}
			const headers: Record<string, string> = {};
			for (const h of ["content-type", "user-agent", "x-github-event", "x-github-delivery", "x-cal-webhook-version", "stripe-signature"]) {
				const v = c.req.headers.get(h);
				if (v) headers[h] = h === "stripe-signature" ? "[present]" : v;
			}
			this.emitAs(c, {
				category: "webhook",
				type: "webhook.received",
				summary: `${w.name}: ${eventName}`,
				cardId,
				actor: `webhook:${w.name}`,
				data: { webhookId: w.id, verified: w.preset !== "none", bytes: raw.byteLength, headers, body: payload },
			});
			return json({ ok: true, received: now });
		},

		// ---------------- api keys
		listKeys: () => json({ keys: this.sql.exec<KeyRow>("SELECT * FROM api_keys ORDER BY created_at DESC").toArray().map(toKey) }),

		createKey: async (c: Ctx) => {
			const b = await readJson(c.req);
			const name = str(b.name, "name", { required: true, max: 80 })!;
			const agentId = typeof b.agentId === "string" && b.agentId ? this.requireAgent(b.agentId).id : null;
			const token = "amc_" + randomToken(24);
			const id = newId("key_");
			this.sql.exec(
				"INSERT INTO api_keys (id, name, prefix, hash, agent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
				id,
				name,
				token.slice(0, 10),
				await sha256Hex(token),
				agentId,
				Date.now(),
			);
			this.emitAs(c, { category: "auth", type: "api_key.created", summary: `API key "${name}" created`, agentId, actor: "admin" });
			const key = toKey(this.sql.exec<KeyRow>("SELECT * FROM api_keys WHERE id = ?", id).one());
			return json({ key, token, notice: "Copy this key now. It is stored only as a SHA-256 hash and cannot be shown again." }, 201);
		},

		revokeKey: (c: Ctx) => {
			const k = this.sql.exec<KeyRow>("SELECT * FROM api_keys WHERE id = ?", c.params.id).toArray()[0];
			if (!k) throw new HttpError(404, "key_not_found", "No such key");
			if (!k.revoked_at) {
				this.sql.exec("UPDATE api_keys SET revoked_at = ? WHERE id = ?", Date.now(), k.id);
				this.keyCache.delete(k.hash);
				this.emitAs(c, { category: "auth", type: "api_key.revoked", level: "warning", summary: `API key "${k.name}" revoked`, actor: "admin" });
			}
			return json({ key: toKey(this.sql.exec<KeyRow>("SELECT * FROM api_keys WHERE id = ?", k.id).one()) });
		},
	};

	// ------------------------------------------------------------------ login throttle (persisted)

	private throttled(key: string, max: number, now: number): boolean {
		const r = this.sql.exec<{ window_start: number; count: number }>("SELECT window_start, count FROM auth_throttle WHERE key = ?", key).toArray()[0];
		return !!r && now - r.window_start < LOGIN_WINDOW_MS && r.count >= max;
	}

	private recordFailure(key: string, now: number) {
		const r = this.sql.exec<{ window_start: number; count: number }>("SELECT window_start, count FROM auth_throttle WHERE key = ?", key).toArray()[0];
		if (!r || now - r.window_start >= LOGIN_WINDOW_MS) {
			this.sql.exec("INSERT OR REPLACE INTO auth_throttle (key, window_start, count) VALUES (?, ?, 1)", key, now);
		} else {
			this.sql.exec("UPDATE auth_throttle SET count = count + 1 WHERE key = ?", key);
		}
	}
}

// ------------------------------------------------------------------ row mappers & helpers

const COLORS = ["#22d3ee", "#a78bfa", "#34d399", "#f472b6", "#fbbf24", "#60a5fa", "#fb7185", "#4ade80"];
function pickColor(i: number) {
	return COLORS[i % COLORS.length];
}

function columnLabel(col: string): string {
	return ({ backlog: "Backlog", todo: "To Do", in_progress: "In Progress", review: "Review", done: "Done" } as Record<string, string>)[col] ?? col;
}

function toAgent(r: AgentRow): Agent {
	const status = r.status as AgentStatus;
	return {
		id: r.id,
		name: r.name,
		role: r.role,
		emoji: r.emoji,
		color: r.color,
		status,
		health: computeHealth({ status, lastSeen: r.last_seen, heartbeatIntervalSec: r.heartbeat_interval_sec }),
		task: r.task,
		cardId: r.card_id,
		message: r.message,
		heartbeatIntervalSec: r.heartbeat_interval_sec,
		lastSeen: r.last_seen,
		desk: r.desk,
		createdAt: r.created_at,
	};
}

function toCard(r: CardRow): Card {
	return {
		id: r.id,
		title: r.title,
		description: r.description,
		column: r.col as CardColumn,
		position: r.position,
		priority: r.priority as Card["priority"],
		assignee: r.assignee,
		labels: safeJson<string[]>(r.labels, []),
		source: r.source,
		version: r.version,
		createdBy: r.created_by,
		createdAt: r.created_at,
		updatedAt: r.updated_at,
	};
}

function toComment(r: Row): Comment {
	return {
		id: r.id as string,
		cardId: r.card_id as string,
		author: r.author as string,
		agentId: (r.agent_id as string) ?? null,
		body: r.body as string,
		createdAt: r.created_at as number,
	};
}

function toEvent(r: EventRow): FeedEvent {
	return {
		id: r.id,
		ts: r.ts,
		iso: new Date(r.ts).toISOString(),
		category: r.category as EventCategory,
		type: r.type,
		level: r.level as EventLevel,
		summary: r.summary,
		agentId: r.agent_id,
		cardId: r.card_id,
		actor: r.actor,
		data: r.data ? safeJson(r.data, null) : null,
	};
}

function toForm(r: FormRow): FormDef {
	return {
		id: r.id,
		slug: r.slug,
		title: r.title,
		description: r.description,
		fields: safeJson<FormField[]>(r.fields, []),
		createCard: !!r.create_card,
		enabled: !!r.enabled,
		submissions: r.submissions,
		createdAt: r.created_at,
		updatedAt: r.updated_at,
	};
}

function toWebhook(r: WebhookRow): Webhook {
	return {
		id: r.id,
		name: r.name,
		preset: r.preset as WebhookPreset,
		hasSecret: !!r.secret,
		secretPreview: r.secret ? `${r.secret.slice(0, 4)}…${r.secret.slice(-2)}` : null,
		headerName: r.header_name,
		createCard: !!r.create_card,
		enabled: !!r.enabled,
		deliveries: r.deliveries,
		lastDeliveryAt: r.last_delivery_at,
		createdAt: r.created_at,
	};
}

function toKey(r: KeyRow): ApiKey {
	return { id: r.id, name: r.name, prefix: r.prefix, agentId: r.agent_id, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at };
}

function safeJson<T>(s: string, fallback: T): T {
	try {
		return JSON.parse(s) as T;
	} catch {
		return fallback;
	}
}

export function normalizeSlug(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^\w\s-]/g, "")
		.trim()
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);
}

const FIELD_TYPES = ["text", "textarea", "email", "number", "url", "select", "checkbox"] as const;

export function validateFields(v: unknown): FormField[] {
	if (!Array.isArray(v) || v.length === 0) throw new HttpError(400, "validation", "`fields` must be a non-empty array");
	if (v.length > 30) throw new HttpError(400, "validation", "At most 30 fields");
	const names = new Set<string>();
	return v.map((raw, i) => {
		if (!raw || typeof raw !== "object") throw new HttpError(400, "validation", `Field ${i + 1} is invalid`);
		const f = raw as Record<string, unknown>;
		const label = str(f.label, `fields[${i}].label`, { required: true, max: 120 })!;
		const name = (str(f.name, `fields[${i}].name`, { max: 60 }) ?? normalizeSlug(label).replace(/-/g, "_")) || `field_${i + 1}`;
		if (!/^[a-z0-9_]+$/i.test(name) || name === "_gotcha") throw new HttpError(400, "validation", `Invalid field name "${name}"`);
		if (names.has(name)) throw new HttpError(400, "validation", `Duplicate field name "${name}"`);
		names.add(name);
		const type = oneOf(f.type, `fields[${i}].type`, FIELD_TYPES) ?? "text";
		const options = type === "select" ? (Array.isArray(f.options) ? f.options.map(String).filter(Boolean).slice(0, 50) : []) : undefined;
		if (type === "select" && !options?.length) throw new HttpError(400, "validation", `Select field "${label}" needs options`);
		return {
			name,
			label,
			type,
			required: !!f.required,
			placeholder: str(f.placeholder, `fields[${i}].placeholder`, { max: 120 }),
			...(options ? { options } : {}),
		};
	});
}

export function coerceField(field: FormField, value: unknown): string | number | boolean {
	const empty = value === undefined || value === null || value === "";
	if (field.type === "checkbox") {
		const checked = value === true || value === "on" || value === "true" || value === "1";
		if (field.required && !checked) throw new HttpError(400, "validation", `"${field.label}" must be checked`);
		return checked;
	}
	if (empty) {
		if (field.required) throw new HttpError(400, "validation", `"${field.label}" is required`);
		return "";
	}
	const s = String(value).slice(0, field.type === "textarea" ? 5000 : 500);
	switch (field.type) {
		case "email":
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, "validation", `"${field.label}" must be an email address`);
			return s;
		case "number": {
			const n = Number(s);
			if (!Number.isFinite(n)) throw new HttpError(400, "validation", `"${field.label}" must be a number`);
			return n;
		}
		case "url":
			try {
				const u = new URL(s);
				if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
			} catch {
				throw new HttpError(400, "validation", `"${field.label}" must be a URL`);
			}
			return s;
		case "select":
			if (!field.options?.includes(s)) throw new HttpError(400, "validation", `"${field.label}" has an invalid choice`);
			return s;
		default:
			return s;
	}
}

export function inferWebhookEvent(headers: Headers, payload: unknown): string {
	const gh = headers.get("x-github-event");
	if (gh) {
		const action = payload && typeof payload === "object" && "action" in payload ? `.${String((payload as Record<string, unknown>).action)}` : "";
		return `github ${gh}${action}`;
	}
	if (payload && typeof payload === "object" && !Array.isArray(payload)) {
		const p = payload as Record<string, unknown>;
		if (typeof p.triggerEvent === "string") return `cal.com ${p.triggerEvent}`;
		if (typeof p.type === "string" && p.object === "event") return `stripe ${p.type}`;
		for (const k of ["event", "type", "event_type", "action", "topic"]) if (typeof p[k] === "string") return String(p[k]).slice(0, 80);
	}
	return "delivery received";
}

// ------------------------------------------------------------------ MCP helpers

function tagVia(e: NewEvent): NewEvent {
	const d = e.data;
	const data = d === undefined ? { via: "mcp" } : typeof d === "object" && d !== null && !Array.isArray(d) ? { ...(d as Record<string, unknown>), via: "mcp" } : { value: d, via: "mcp" };
	return { ...e, data };
}

/** Builds the internal REST request for a tool call: path params, query params, JSON body. */
function toolRequest(tool: McpTool, args: Record<string, unknown>, origin: string): Request {
	const params = tool.route.params ?? [];
	const path = tool.route.path.replace(/:([a-zA-Z]+)/g, (_, k: string) => encodeURIComponent(String(args[k] ?? "")));
	const url = new URL(path, origin);
	const body: Record<string, unknown> = {};
	for (const p of params) {
		const v = args[p.name];
		if (v === undefined || p.in === "path") continue;
		if (p.in === "query") {
			if (v !== null) url.searchParams.set(p.name, String(v));
		} else if (p.in === "body") body[p.name] = v;
	}
	const hasBody = tool.route.method !== "GET" && tool.route.method !== "DELETE";
	return new Request(url, {
		method: tool.route.method,
		headers: hasBody ? { "Content-Type": "application/json" } : {},
		body: hasBody ? JSON.stringify(body) : undefined,
	});
}
