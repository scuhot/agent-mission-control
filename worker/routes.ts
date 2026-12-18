// Single source of truth for every HTTP route.
// The router, auth checks, the Action Catalog (GET /api/catalog), the OpenAPI document
// (GET /api/openapi.json), the MCP tool list (POST /mcp) and the dashboard's API reference
// are all generated from this list.

export type AuthMode = "public" | "admin" | "agent" | "admin_or_agent";
export type ParamType = "string" | "integer" | "number" | "boolean" | "object" | "array";

export interface ParamDef {
	name: string;
	in: "path" | "query" | "body" | "header";
	type: ParamType;
	required?: boolean;
	description: string;
	enum?: readonly string[];
	/** Element type for `array` params. */
	items?: ParamType;
	/** Also accepts JSON `null` (e.g. to unassign). */
	nullable?: boolean;
}

export interface RouteDef {
	/** Stable identifier; also the handler name in the Durable Object. */
	id: string;
	method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	path: string;
	auth: AuthMode;
	group: "Auth" | "Agents" | "Kanban" | "Activity" | "Forms" | "Webhooks" | "API keys" | "System";
	summary: string;
	description?: string;
	params?: ParamDef[];
	/** Example JSON body (rendered into the example curl). */
	example?: Record<string, unknown>;
	/** Listed in the agent Action Catalog and exposed as an MCP tool. */
	agentAction?: boolean;
	/** Repeating the same call has no additional effect (MCP `idempotentHint`). */
	idempotent?: boolean;
	/** Raw request body for routes whose body is not described by `params` (OpenAPI only). */
	requestBody?: { description: string; schema: Record<string, unknown> };
}

export const CARD_COLUMNS = ["backlog", "todo", "in_progress", "review", "done"] as const;
export type CardColumn = (typeof CARD_COLUMNS)[number];
export const CARD_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export const EVENT_CATEGORIES = ["task", "agent", "heartbeat", "webhook", "form", "auth", "system"] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

const versionParam: ParamDef = {
	name: "version",
	in: "body",
	type: "integer",
	required: true,
	description: "The card version you last read. A mismatch returns 409 with the current card (optimistic concurrency).",
};
const agentIdParam: ParamDef = {
	name: "agentId",
	in: "body",
	type: "string",
	description: "Agent id or name performing the action (defaults to the agent bound to the API key).",
};

export const ROUTES: RouteDef[] = [
	// ---------------------------------------------------------------- System
	{ id: "health", method: "GET", path: "/api/health", auth: "public", group: "System", summary: "Liveness check" },
	{
		id: "catalog",
		method: "GET",
		path: "/api/catalog",
		auth: "public",
		group: "System",
		summary: "Action Catalog: every agent action as JSON",
		agentAction: true,
	},
	{ id: "openapi", method: "GET", path: "/api/openapi.json", auth: "public", group: "System", summary: "OpenAPI 3.1 document" },
	{
		id: "mcp",
		method: "POST",
		path: "/mcp",
		auth: "agent",
		group: "System",
		summary: "MCP endpoint (Model Context Protocol over Streamable HTTP, stateless)",
		description:
			"Exposes every agent action of this catalog as an MCP tool. Authenticate with the same API key (`Authorization: Bearer amc_...`). Supports protocol version 2026-07-28 (per-request `_meta`, `server/discover`) and the `initialize`-based versions 2025-11-25, 2025-06-18 and 2025-03-26. Responses are always `application/json`; GET and DELETE return 405 (no standalone SSE stream, no sessions).",
		requestBody: {
			description: "A single JSON-RPC 2.0 request or notification (a batch array only for protocol version 2025-03-26).",
			schema: {
				type: "object",
				required: ["jsonrpc", "method"],
				properties: {
					jsonrpc: { const: "2.0" },
					id: { type: ["string", "integer"] },
					method: { type: "string", examples: ["tools/list", "tools/call", "server/discover", "initialize"] },
					params: { type: "object" },
				},
			},
		},
	},
	{
		id: "state",
		method: "GET",
		path: "/api/state",
		auth: "admin",
		group: "System",
		summary: "Dashboard snapshot (agents, cards, latest events). Used for polling when the WebSocket drops.",
	},
	{ id: "websocket", method: "GET", path: "/api/ws", auth: "admin", group: "System", summary: "Realtime event stream (WebSocket)" },

	// ---------------------------------------------------------------- Auth
	{
		id: "login",
		method: "POST",
		path: "/api/auth/login",
		auth: "public",
		group: "Auth",
		summary: "Sign in with the admin password (sets an HttpOnly session cookie)",
		params: [{ name: "password", in: "body", type: "string", required: true, description: "ADMIN_PASSWORD" }],
	},
	{ id: "logout", method: "POST", path: "/api/auth/logout", auth: "public", group: "Auth", summary: "Sign out" },
	{ id: "session", method: "GET", path: "/api/auth/session", auth: "public", group: "Auth", summary: "Is the current browser signed in?" },

	// ---------------------------------------------------------------- Agents
	{
		id: "listAgents",
		method: "GET",
		path: "/api/agents",
		auth: "admin_or_agent",
		group: "Agents",
		summary: "List agents with health",
		agentAction: true,
	},
	{
		id: "registerAgent",
		method: "POST",
		path: "/api/agents",
		auth: "admin_or_agent",
		group: "Agents",
		summary: "Register an agent (idempotent by name: re-registering updates it)",
		agentAction: true,
		idempotent: true,
		params: [
			{ name: "name", in: "body", type: "string", required: true, description: "Unique agent name, e.g. `researcher`" },
			{ name: "role", in: "body", type: "string", description: "Short role/description" },
			{ name: "emoji", in: "body", type: "string", description: "Avatar emoji" },
			{ name: "color", in: "body", type: "string", description: "Hex color for the avatar ring, e.g. `#22d3ee`" },
			{ name: "heartbeatIntervalSec", in: "body", type: "integer", description: "Expected heartbeat interval (10-3600, default 60)" },
		],
		example: { name: "researcher", role: "Finds and summarizes sources", emoji: "🔎", heartbeatIntervalSec: 60 },
	},
	{
		id: "heartbeat",
		method: "POST",
		path: "/api/agents/:agent/heartbeat",
		auth: "admin_or_agent",
		group: "Agents",
		summary: "Heartbeat: report status and current task",
		description:
			"Send every `heartbeatIntervalSec` seconds. Missing 1.5 intervals shows the agent as stale; missing 3 marks it offline. Heartbeats are summarized hourly in the feed; only status/task changes are logged individually.",
		agentAction: true,
		params: [
			{ name: "agent", in: "path", type: "string", required: true, description: "Agent id or name" },
			{ name: "status", in: "body", type: "string", enum: ["idle", "working", "offline"], description: "Defaults to `idle`" },
			{ name: "task", in: "body", type: "string", description: "What the agent is working on right now" },
			{ name: "cardId", in: "body", type: "string", description: "Kanban card the agent is working on" },
			{ name: "message", in: "body", type: "string", description: "Free-form status message" },
			{ name: "heartbeatIntervalSec", in: "body", type: "integer", description: "Change the expected heartbeat interval (10-3600)" },
		],
		example: { status: "working", task: "Summarizing Q3 reports", message: "3/7 done" },
	},
	{
		id: "updateAgent",
		method: "PATCH",
		path: "/api/agents/:agent",
		auth: "admin",
		group: "Agents",
		summary: "Edit an agent",
		params: [
			{ name: "agent", in: "path", type: "string", required: true, description: "Agent id or name" },
			{ name: "role", in: "body", type: "string", description: "Role" },
			{ name: "emoji", in: "body", type: "string", description: "Avatar emoji" },
			{ name: "color", in: "body", type: "string", description: "Hex color" },
			{ name: "heartbeatIntervalSec", in: "body", type: "integer", description: "Expected heartbeat interval" },
		],
	},
	{
		id: "deleteAgent",
		method: "DELETE",
		path: "/api/agents/:agent",
		auth: "admin",
		group: "Agents",
		summary: "Remove an agent",
		params: [{ name: "agent", in: "path", type: "string", required: true, description: "Agent id or name" }],
	},

	// ---------------------------------------------------------------- Kanban
	{
		id: "listCards",
		method: "GET",
		path: "/api/cards",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "List cards",
		agentAction: true,
		params: [
			{ name: "column", in: "query", type: "string", enum: CARD_COLUMNS, description: "Filter by column" },
			{ name: "assignee", in: "query", type: "string", description: "Filter by assigned agent id or name" },
		],
	},
	{
		id: "createCard",
		method: "POST",
		path: "/api/cards",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Create a card",
		agentAction: true,
		params: [
			{ name: "title", in: "body", type: "string", required: true, description: "Card title" },
			{ name: "description", in: "body", type: "string", description: "Markdown/plain description" },
			{ name: "column", in: "body", type: "string", enum: CARD_COLUMNS, description: "Defaults to `backlog`" },
			{ name: "priority", in: "body", type: "string", enum: CARD_PRIORITIES, description: "Defaults to `medium`" },
			{ name: "assignee", in: "body", type: "string", description: "Agent id or name" },
			{ name: "labels", in: "body", type: "array", items: "string", description: "List of label strings" },
			agentIdParam,
		],
		example: { title: "Draft launch blog post", column: "todo", priority: "high", assignee: "writer", labels: ["content"] },
	},
	{
		id: "getCard",
		method: "GET",
		path: "/api/cards/:id",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Get a card with its comments",
		agentAction: true,
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Card id" }],
	},
	{
		id: "updateCard",
		method: "PATCH",
		path: "/api/cards/:id",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Update card fields",
		agentAction: true,
		params: [
			{ name: "id", in: "path", type: "string", required: true, description: "Card id" },
			versionParam,
			{ name: "title", in: "body", type: "string", description: "Title" },
			{ name: "description", in: "body", type: "string", description: "Description" },
			{ name: "priority", in: "body", type: "string", enum: CARD_PRIORITIES, description: "Priority" },
			{ name: "labels", in: "body", type: "array", items: "string", description: "Labels" },
			agentIdParam,
		],
		example: { version: 3, description: "Outline approved, writing section 2" },
	},
	{
		id: "moveCard",
		method: "POST",
		path: "/api/cards/:id/move",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Move a card to a column/position",
		agentAction: true,
		params: [
			{ name: "id", in: "path", type: "string", required: true, description: "Card id" },
			versionParam,
			{ name: "column", in: "body", type: "string", required: true, enum: CARD_COLUMNS, description: "Target column" },
			{ name: "index", in: "body", type: "integer", description: "0-based position in the target column (default: end)" },
			agentIdParam,
		],
		example: { version: 4, column: "review" },
	},
	{
		id: "assignCard",
		method: "POST",
		path: "/api/cards/:id/assign",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Assign (or unassign with null) a card",
		agentAction: true,
		params: [
			{ name: "id", in: "path", type: "string", required: true, description: "Card id" },
			versionParam,
			{ name: "assignee", in: "body", type: "string", required: true, nullable: true, description: "Agent id or name, or null to unassign" },
			agentIdParam,
		],
		example: { version: 5, assignee: "reviewer" },
	},
	{
		id: "commentCard",
		method: "POST",
		path: "/api/cards/:id/comments",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Comment on a card",
		agentAction: true,
		params: [
			{ name: "id", in: "path", type: "string", required: true, description: "Card id" },
			{ name: "body", in: "body", type: "string", required: true, description: "Comment text" },
			agentIdParam,
		],
		example: { body: "First draft is ready for review." },
	},
	{
		id: "deleteCard",
		method: "DELETE",
		path: "/api/cards/:id",
		auth: "admin_or_agent",
		group: "Kanban",
		summary: "Delete a card",
		agentAction: true,
		idempotent: true,
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Card id" }],
	},

	// ---------------------------------------------------------------- Activity
	{
		id: "listEvents",
		method: "GET",
		path: "/api/events",
		auth: "admin_or_agent",
		group: "Activity",
		summary: "Query the activity feed (newest first, cursor pagination)",
		agentAction: true,
		params: [
			{ name: "category", in: "query", type: "string", enum: EVENT_CATEGORIES, description: "Comma-separated categories" },
			{ name: "agent", in: "query", type: "string", description: "Agent id or name" },
			{ name: "q", in: "query", type: "string", description: "Full-text search in summary and payload" },
			{ name: "before", in: "query", type: "string", description: "Cursor from `nextCursor` of the previous page" },
			{ name: "limit", in: "query", type: "integer", description: "Page size (1-200, default 50)" },
		],
	},
	{
		id: "logEvent",
		method: "POST",
		path: "/api/events",
		auth: "admin_or_agent",
		group: "Activity",
		summary: "Write a custom event to the feed",
		agentAction: true,
		params: [
			{ name: "summary", in: "body", type: "string", required: true, description: "One-line description" },
			{ name: "category", in: "body", type: "string", enum: EVENT_CATEGORIES, description: "Defaults to `agent`" },
			{ name: "level", in: "body", type: "string", enum: ["info", "success", "warning", "error"], description: "Defaults to `info`" },
			{ name: "data", in: "body", type: "object", description: "Arbitrary JSON payload" },
			{ name: "type", in: "body", type: "string", description: "Event type, e.g. `deploy.finished` (defaults to `custom`)" },
			{ name: "cardId", in: "body", type: "string", description: "Related card id" },
			agentIdParam,
		],
		example: { summary: "Deployed docs site", level: "success", data: { url: "https://example.com" } },
	},

	// ---------------------------------------------------------------- Forms
	{ id: "listForms", method: "GET", path: "/api/forms", auth: "admin", group: "Forms", summary: "List forms" },
	{
		id: "createForm",
		method: "POST",
		path: "/api/forms",
		auth: "admin",
		group: "Forms",
		summary: "Create a public form",
		params: [
			{ name: "title", in: "body", type: "string", required: true, description: "Form title" },
			{ name: "slug", in: "body", type: "string", description: "URL slug for /f/:slug (generated if empty)" },
			{ name: "description", in: "body", type: "string", description: "Shown above the form" },
			{ name: "fields", in: "body", type: "array", required: true, description: "Field definitions: {name,label,type,required,options}" },
			{ name: "createCard", in: "body", type: "boolean", description: "Also create a Backlog card per submission" },
		],
	},
	{
		id: "updateForm",
		method: "PATCH",
		path: "/api/forms/:id",
		auth: "admin",
		group: "Forms",
		summary: "Update a form",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Form id" }],
	},
	{
		id: "deleteForm",
		method: "DELETE",
		path: "/api/forms/:id",
		auth: "admin",
		group: "Forms",
		summary: "Delete a form",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Form id" }],
	},
	{
		id: "getPublicForm",
		method: "GET",
		path: "/api/public/forms/:slug",
		auth: "public",
		group: "Forms",
		summary: "Public form definition (used by /f/:slug)",
		params: [{ name: "slug", in: "path", type: "string", required: true, description: "Form slug" }],
	},
	{
		id: "submitForm",
		method: "POST",
		path: "/api/public/forms/:slug",
		auth: "public",
		group: "Forms",
		summary: "Submit a public form (rate limited per IP, honeypot protected)",
		params: [{ name: "slug", in: "path", type: "string", required: true, description: "Form slug" }],
	},

	// ---------------------------------------------------------------- Webhooks
	{ id: "listWebhooks", method: "GET", path: "/api/webhooks", auth: "admin", group: "Webhooks", summary: "List webhook endpoints" },
	{
		id: "createWebhook",
		method: "POST",
		path: "/api/webhooks",
		auth: "admin",
		group: "Webhooks",
		summary: "Create a catch-all webhook endpoint",
		params: [
			{ name: "name", in: "body", type: "string", required: true, description: "Display name" },
			{
				name: "preset",
				in: "body",
				type: "string",
				enum: ["none", "stripe", "github", "calcom", "hmac", "shared_secret"],
				description: "Signature verification preset",
			},
			{ name: "secret", in: "body", type: "string", description: "Signing secret / shared secret" },
			{ name: "headerName", in: "body", type: "string", description: "Header for `hmac` / `shared_secret` presets" },
			{ name: "createCard", in: "body", type: "boolean", description: "Also create a Backlog card per delivery" },
		],
	},
	{
		id: "updateWebhook",
		method: "PATCH",
		path: "/api/webhooks/:id",
		auth: "admin",
		group: "Webhooks",
		summary: "Update a webhook endpoint",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Webhook id" }],
	},
	{
		id: "deleteWebhook",
		method: "DELETE",
		path: "/api/webhooks/:id",
		auth: "admin",
		group: "Webhooks",
		summary: "Delete a webhook endpoint",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Webhook id" }],
	},
	{
		id: "receiveWebhook",
		method: "POST",
		path: "/hooks/:id",
		auth: "public",
		group: "Webhooks",
		summary: "Catch-all receiver: any JSON, form or text body",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Webhook id" }],
	},

	// ---------------------------------------------------------------- API keys
	{ id: "listKeys", method: "GET", path: "/api/keys", auth: "admin", group: "API keys", summary: "List API keys (never the secret)" },
	{
		id: "createKey",
		method: "POST",
		path: "/api/keys",
		auth: "admin",
		group: "API keys",
		summary: "Create an API key (returned once)",
		params: [
			{ name: "name", in: "body", type: "string", required: true, description: "Label, e.g. `researcher laptop`" },
			{ name: "agentId", in: "body", type: "string", description: "Bind the key to an agent (its actions are attributed to it)" },
		],
	},
	{
		id: "revokeKey",
		method: "DELETE",
		path: "/api/keys/:id",
		auth: "admin",
		group: "API keys",
		summary: "Revoke an API key",
		params: [{ name: "id", in: "path", type: "string", required: true, description: "Key id" }],
	},
];

// ------------------------------------------------------------------ Matching

interface Compiled {
	def: RouteDef;
	regex: RegExp;
	keys: string[];
}

const compiled: Compiled[] = ROUTES.map((def) => {
	const keys: string[] = [];
	const pattern = def.path
		.split("/")
		.map((seg) => {
			if (seg.startsWith(":")) {
				keys.push(seg.slice(1));
				return "([^/]+)";
			}
			return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		})
		.join("/");
	return { def, regex: new RegExp(`^${pattern}/?$`), keys };
});

export interface RouteMatch {
	def: RouteDef;
	params: Record<string, string>;
}

/** The MCP endpoint (with or without a trailing slash). */
export function isMcpPath(pathname: string): boolean {
	return pathname === "/mcp" || pathname === "/mcp/";
}

/** Methods registered for a path (for the `Allow` header of a 405). */
export function allowedMethods(pathname: string): string[] {
	return [...new Set(compiled.filter((c) => c.regex.test(pathname)).map((c) => c.def.method))];
}

/** Returns the matching route, `"method"` when the path exists with another method, or null. */
export function matchRoute(method: string, pathname: string): RouteMatch | "method" | null {
	let pathMatched = false;
	for (const c of compiled) {
		const m = c.regex.exec(pathname);
		if (!m) continue;
		pathMatched = true;
		if (c.def.method !== method) continue;
		const params: Record<string, string> = {};
		c.keys.forEach((k, i) => {
			params[k] = decodeURIComponent(m[i + 1]);
		});
		return { def: c.def, params };
	}
	return pathMatched ? "method" : null;
}
