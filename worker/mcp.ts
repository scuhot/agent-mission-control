// Model Context Protocol server over Streamable HTTP, stateless.
//
// Hand-written on purpose: it is small, has no dependencies, and serves both protocol eras on
// one endpoint (a "dual-era" server in the spec's words):
//   - Modern (2026-07-28): no handshake. Every request carries its protocol version and client
//     capabilities in `params._meta`, mirrored into the `MCP-Protocol-Version`, `Mcp-Method`
//     and `Mcp-Name` headers, which must match the body.
//   - Legacy (2025-11-25, 2025-06-18, 2025-03-26): `initialize` handshake, version in the
//     `MCP-Protocol-Version` header afterwards. Served without sessions (no `Mcp-Session-Id`
//     is minted), which those revisions allow, so no state is kept between requests.
// The server never streams: every request gets a single `application/json` response, and
// GET/DELETE on the endpoint return 405 (no standalone SSE stream, no sessions to delete).
//
// Tools are generated from the REST route table (see buildMcpTools in catalog.ts) and a
// `tools/call` is dispatched to the very same REST handler, so validation, optimistic
// concurrency and activity-feed events are identical to the REST API.

import { buildMcpTools, type McpTool } from "./catalog";

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS];
/** What a legacy request without an `MCP-Protocol-Version` header is assumed to speak. */
const DEFAULT_LEGACY_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 256 * 1024;

export const SERVER_INFO = { name: "agent-mission-control", title: "Agent Mission Control", version: "0.1.0" };
export const SERVER_INSTRUCTIONS =
	"Agent Mission Control: a kanban board, an activity feed and agent presence. " +
	"Call `heartbeat` every heartbeatIntervalSec seconds while you work so you show as online. " +
	"Card mutations (update_card, move_card, assign_card) need the card `version` you last read; " +
	"on a version_conflict error, re-read the card with get_card and retry. " +
	"Everything you do is recorded in the activity feed (list_events).";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

// JSON-RPC / MCP error codes.
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const HEADER_MISMATCH = -32020;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

type Id = string | number;
type JsonObject = Record<string, unknown>;

interface RpcError {
	code: number;
	message: string;
	data?: unknown;
}

/** A failure that ends the whole HTTP request (status + optional JSON-RPC error body). */
class McpHttpError extends Error {
	constructor(
		public status: number,
		public rpc: RpcError,
		public id: Id | null = null,
	) {
		super(rpc.message);
	}
}

/** Result of dispatching a tool to its REST handler. */
export interface RouteResult {
	status: number;
	body: unknown;
}

export interface McpServerOptions<C> {
	/** Resolves a bearer token to a caller, or null when it is missing/invalid/revoked. */
	authenticate(token: string): Promise<C | null>;
	/** Runs the REST handler behind a tool, as `caller`. Path/query/body are built from the tool arguments. */
	callRoute(tool: McpTool, args: JsonObject, caller: C): Promise<RouteResult>;
	/** Extra origins allowed in addition to the endpoint's own origin. */
	allowedOrigins?: readonly string[];
}

const TOOLS = buildMcpTools();
const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Tool definitions as sent in `tools/list` (without the internal route reference). */
export function listedTools(): JsonObject[] {
	return TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }));
}

const JSON_HEADERS: Record<string, string> = {
	"Content-Type": "application/json; charset=utf-8",
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function rpcError(id: Id | null, err: RpcError): JsonObject {
	const out: JsonObject = { jsonrpc: "2.0", error: err };
	if (id !== null) out.id = id;
	return out;
}

function isObject(v: unknown): v is JsonObject {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validId(v: unknown): v is Id {
	return typeof v === "string" || (typeof v === "number" && Number.isInteger(v));
}

/** Decodes the `=?base64?...?=` sentinel used by `Mcp-Name` / `Mcp-Param-*` headers. */
export function decodeHeaderValue(v: string): string | null {
	const m = /^=\?base64\?(.*)\?=$/.exec(v);
	if (!m) return v;
	try {
		const bin = atob(m[1]);
		return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
	} catch {
		return null;
	}
}

/** Whether an Accept header admits `application/json` (absent header = anything). */
function acceptsJson(accept: string | null): boolean {
	if (!accept || !accept.trim()) return true;
	return accept
		.split(",")
		.map((part) => part.split(";")[0].trim().toLowerCase())
		.some((t) => t === "application/json" || t === "application/*" || t === "*/*");
}

function bearerToken(req: Request): string | null {
	const authz = req.headers.get("authorization");
	if (!authz || !/^bearer\s+/i.test(authz)) return null;
	const token = authz.replace(/^bearer\s+/i, "").trim();
	return token || null;
}

async function readLimited(req: Request): Promise<string> {
	const declared = Number(req.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new McpHttpError(413, { code: INVALID_REQUEST, message: `Body exceeds ${MAX_BODY_BYTES} bytes` });
	const buf = new Uint8Array(await req.arrayBuffer());
	if (buf.byteLength > MAX_BODY_BYTES) throw new McpHttpError(413, { code: INVALID_REQUEST, message: `Body exceeds ${MAX_BODY_BYTES} bytes` });
	return new TextDecoder().decode(buf);
}

/** Handles one HTTP request to the MCP endpoint. */
export async function handleMcpRequest<C>(req: Request, opts: McpServerOptions<C>): Promise<Response> {
	const url = new URL(req.url);
	try {
		// 1. Origin validation (DNS-rebinding / cross-site protection). Non-browser clients send no Origin.
		const origin = req.headers.get("origin");
		if (origin !== null && origin !== url.origin && !(opts.allowedOrigins ?? []).includes(origin)) {
			throw new McpHttpError(403, { code: INVALID_REQUEST, message: "Forbidden: Origin not allowed" });
		}

		// 2. Only POST carries messages. No standalone SSE stream (GET) and no sessions (DELETE).
		if (req.method !== "POST") {
			return jsonResponse(rpcError(null, { code: INVALID_REQUEST, message: `Method Not Allowed: ${req.method} is not supported; send JSON-RPC messages with POST` }), 405, {
				Allow: "POST",
			});
		}

		// 3. Authentication: the same API keys as the REST API.
		const token = bearerToken(req);
		const caller = token ? await opts.authenticate(token) : null;
		if (!caller) {
			const challenge = token
				? 'Bearer realm="agent-mission-control", error="invalid_token", error_description="API key is invalid or revoked"'
				: 'Bearer realm="agent-mission-control"';
			return jsonResponse(
				{ error: token ? "invalid_api_key" : "unauthorized", message: token ? "API key is invalid or revoked" : "API key required (Authorization: Bearer <key>)" },
				401,
				{ "WWW-Authenticate": challenge },
			);
		}

		// 4. Content negotiation. Responses are always a single JSON object.
		if (!acceptsJson(req.headers.get("accept"))) {
			throw new McpHttpError(406, { code: INVALID_REQUEST, message: "Not Acceptable: this server only replies with application/json" });
		}
		const ctype = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
		if (ctype !== "application/json") {
			throw new McpHttpError(415, { code: INVALID_REQUEST, message: "Unsupported Media Type: Content-Type must be application/json" });
		}

		// 5. Parse.
		const text = await readLimited(req);
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			throw new McpHttpError(400, { code: PARSE_ERROR, message: "Parse error: body is not valid JSON" });
		}

		const headerVersion = req.headers.get("mcp-protocol-version");
		const server = new Session(opts, caller, req);

		// 6. Batches exist only in 2025-03-26 (removed in 2025-06-18 and later).
		if (Array.isArray(body)) {
			const version = headerVersion ?? DEFAULT_LEGACY_VERSION;
			if (version !== "2025-03-26") {
				throw new McpHttpError(400, { code: INVALID_REQUEST, message: `JSON-RPC batches are not supported in protocol version ${version}` });
			}
			if (body.length === 0) throw new McpHttpError(400, { code: INVALID_REQUEST, message: "Invalid Request: empty batch" });
			const responses: JsonObject[] = [];
			for (const msg of body) {
				const out = await server.legacyMessage(msg, version, true);
				if (out) responses.push(out.body);
			}
			if (responses.length === 0) return new Response(null, { status: 202 });
			return jsonResponse(responses);
		}

		// 7. Single message: modern when it carries per-request `_meta`, legacy otherwise.
		const out = isModern(body) ? await server.modernMessage(body as JsonObject, headerVersion) : await server.legacyMessage(body, headerVersion, false);
		if (!out) return new Response(null, { status: 202 });
		return jsonResponse(out.body, out.status);
	} catch (err) {
		if (err instanceof McpHttpError) return jsonResponse(rpcError(err.id, err.rpc), err.status);
		console.error("MCP error", err);
		return jsonResponse(rpcError(null, { code: INTERNAL_ERROR, message: "Internal error" }), 500);
	}
}

function isModern(body: unknown): boolean {
	return isObject(body) && isObject(body.params) && isObject(body.params._meta) && META_VERSION in body.params._meta;
}

interface Reply {
	status: number;
	body: JsonObject;
}

class Session<C> {
	constructor(
		private opts: McpServerOptions<C>,
		private caller: C,
		private req: Request,
	) {}

	// ---------------------------------------------------------------- modern (2026-07-28)

	async modernMessage(msg: JsonObject, headerVersion: string | null): Promise<Reply | null> {
		const id = validId(msg.id) ? msg.id : null;
		if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
			throw new McpHttpError(400, { code: INVALID_REQUEST, message: "Invalid Request: expected a JSON-RPC 2.0 request" }, id);
		}
		const method = msg.method;
		const params = msg.params as JsonObject;
		const meta = params._meta as JsonObject;
		const version = meta[META_VERSION];

		// Header/body consistency (HeaderMismatch, -32020).
		if (headerVersion === null) throw new McpHttpError(400, { code: HEADER_MISMATCH, message: "Header mismatch: MCP-Protocol-Version header is required" }, id);
		if (typeof version !== "string" || headerVersion !== version) {
			throw new McpHttpError(400, { code: HEADER_MISMATCH, message: `Header mismatch: MCP-Protocol-Version header value '${headerVersion}' does not match body value '${String(version)}'` }, id);
		}
		const headerMethod = this.req.headers.get("mcp-method");
		if (headerMethod === null) throw new McpHttpError(400, { code: HEADER_MISMATCH, message: "Header mismatch: Mcp-Method header is required" }, id);
		if (headerMethod !== method) {
			throw new McpHttpError(400, { code: HEADER_MISMATCH, message: `Header mismatch: Mcp-Method header value '${headerMethod}' does not match body value '${method}'` }, id);
		}

		if (!SUPPORTED_PROTOCOL_VERSIONS.includes(version)) {
			throw new McpHttpError(400, { code: UNSUPPORTED_PROTOCOL_VERSION, message: "Unsupported protocol version", data: { supported: SUPPORTED_PROTOCOL_VERSIONS, requested: version } }, id);
		}

		// Notifications: none is defined for client->server over Streamable HTTP in this revision; accept and ignore.
		if (msg.id === undefined) return null;
		if (id === null) throw new McpHttpError(400, { code: INVALID_REQUEST, message: "Invalid Request: id must be a string or an integer" });
		if (!isObject(meta[META_CAPABILITIES])) {
			throw new McpHttpError(400, { code: INVALID_PARAMS, message: `Invalid params: _meta["${META_CAPABILITIES}"] is required` }, id);
		}

		if (method === "tools/call") {
			const headerName = this.req.headers.get("mcp-name");
			if (headerName === null) throw new McpHttpError(400, { code: HEADER_MISMATCH, message: "Header mismatch: Mcp-Name header is required for tools/call" }, id);
			const decoded = decodeHeaderValue(headerName);
			if (decoded === null || decoded !== params.name) {
				throw new McpHttpError(400, { code: HEADER_MISMATCH, message: `Header mismatch: Mcp-Name header value '${headerName}' does not match body value '${String(params.name)}'` }, id);
			}
		}

		const complete = (result: JsonObject): Reply => ({
			status: 200,
			body: { jsonrpc: "2.0", id, result: { resultType: "complete", ...result, _meta: { [META_SERVER_INFO]: SERVER_INFO } } },
		});

		switch (method) {
			case "server/discover":
				return complete({
					supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
					capabilities: { tools: { listChanged: false } },
					instructions: SERVER_INSTRUCTIONS,
					ttlMs: 3_600_000,
					cacheScope: "private",
				});
			case "tools/list":
				return complete({ tools: listedTools(), ttlMs: 3_600_000, cacheScope: "private" });
			case "tools/call": {
				const r = await this.callTool(id, params);
				return r.error ? { status: 200, body: r.error } : complete(r.result!);
			}
			default:
				// Unknown methods are 404 + -32601 on the modern binding (this includes `ping`, removed in 2026-07-28).
				throw new McpHttpError(404, { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` }, id);
		}
	}

	// ---------------------------------------------------------------- legacy (initialize-based)

	async legacyMessage(msg: unknown, headerVersion: string | null, inBatch: boolean): Promise<Reply | null> {
		if (headerVersion === MODERN_PROTOCOL_VERSION) {
			// A modern version without the per-request `_meta` fields is a malformed modern request.
			const id = isObject(msg) && validId(msg.id) ? msg.id : null;
			throw new McpHttpError(400, { code: INVALID_PARAMS, message: `Invalid params: _meta["${META_VERSION}"] and _meta["${META_CAPABILITIES}"] are required` }, id);
		}
		const version = headerVersion ?? DEFAULT_LEGACY_VERSION;
		const fail = (status: number, id: Id | null, err: RpcError): Reply => {
			if (!inBatch) throw new McpHttpError(status, err, id);
			return { status, body: rpcError(id, err) };
		};

		if (!isObject(msg) || msg.jsonrpc !== "2.0") return fail(400, null, { code: INVALID_REQUEST, message: "Invalid Request: expected a JSON-RPC 2.0 message" });
		const hasId = "id" in msg;
		const id = validId(msg.id) ? msg.id : null;

		// A JSON-RPC response from the client (e.g. to a server request). We never send requests; accept it.
		if (typeof msg.method !== "string") {
			if (hasId && ("result" in msg || "error" in msg)) return null;
			return fail(400, id, { code: INVALID_REQUEST, message: "Invalid Request: missing method" });
		}
		const method = msg.method;
		const params = msg.params === undefined ? {} : msg.params;
		if (!isObject(params)) return fail(400, id, { code: INVALID_PARAMS, message: "Invalid params: params must be an object" });

		// The protocol version header must name a version we speak (initialize negotiates its own).
		if (method !== "initialize" && !(LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
			return fail(400, id, { code: INVALID_REQUEST, message: `Bad Request: unsupported MCP-Protocol-Version '${version}'`, data: { supported: SUPPORTED_PROTOCOL_VERSIONS, requested: version } });
		}

		// Notifications (no id): accepted and ignored (notifications/initialized, notifications/cancelled, ...).
		if (!hasId) return null;
		if (id === null) return fail(400, null, { code: INVALID_REQUEST, message: "Invalid Request: id must be a string or an integer" });

		const ok = (result: JsonObject): Reply => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
		switch (method) {
			case "initialize": {
				if (inBatch) return fail(400, id, { code: INVALID_REQUEST, message: "Invalid Request: initialize must not be part of a batch" });
				const requested = params.protocolVersion;
				if (typeof requested !== "string") return fail(400, id, { code: INVALID_PARAMS, message: "Invalid params: protocolVersion is required" });
				// Echo a supported legacy version, otherwise offer our latest legacy version.
				const negotiated = (LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LEGACY_PROTOCOL_VERSIONS[0];
				return ok({
					protocolVersion: negotiated,
					capabilities: { tools: { listChanged: false } },
					serverInfo: SERVER_INFO,
					instructions: SERVER_INSTRUCTIONS,
				});
			}
			case "ping":
				return ok({});
			case "tools/list":
				return ok({ tools: listedTools() });
			case "tools/call": {
				const r = await this.callTool(id, params);
				return r.error ? { status: 200, body: r.error } : ok(r.result!);
			}
			default:
				return { status: 200, body: rpcError(id, { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` }) };
		}
	}

	// ---------------------------------------------------------------- tools/call (shared)

	private async callTool(id: Id, params: JsonObject): Promise<{ result?: JsonObject; error?: JsonObject }> {
		const name = params.name;
		if (typeof name !== "string" || !name) return { error: rpcError(id, { code: INVALID_PARAMS, message: "Invalid params: tool name is required" }) };
		const tool = TOOLS_BY_NAME.get(name);
		if (!tool) return { error: rpcError(id, { code: INVALID_PARAMS, message: `Unknown tool: ${name}` }) };
		const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
		if (!isObject(args)) return { error: rpcError(id, { code: INVALID_PARAMS, message: "Invalid params: arguments must be an object" }) };

		// Arguments that cannot reach the handler at all are tool errors the model can fix.
		const known = new Set((tool.route.params ?? []).map((p) => p.name));
		const unknown = Object.keys(args).filter((k) => !known.has(k));
		if (unknown.length) return { result: toolError(400, { error: "validation", message: `Unknown argument(s): ${unknown.join(", ")}` }) };
		for (const p of tool.route.params ?? []) {
			if (p.in !== "path") continue;
			const v = args[p.name];
			if (typeof v !== "string" || !v) return { result: toolError(400, { error: "validation", message: `\`${p.name}\` is required and must be a string` }) };
		}

		const res = await this.opts.callRoute(tool, args, this.caller);
		if (res.status >= 200 && res.status < 300) {
			return {
				result: {
					content: [{ type: "text", text: JSON.stringify(res.body, null, 2) }],
					structuredContent: isObject(res.body) ? res.body : { result: res.body },
					isError: false,
				},
			};
		}
		return { result: toolError(res.status, res.body) };
	}
}

/** A REST error (4xx/5xx) as an MCP tool execution error the model can act on. */
function toolError(status: number, body: unknown): JsonObject {
	const b = isObject(body) ? body : { message: String(body) };
	const code = typeof b.error === "string" ? b.error : "error";
	const message = typeof b.message === "string" ? b.message : "Request failed";
	let text = `Error ${status} ${code}: ${message}`;
	if (code === "version_conflict") text += "\nRe-read the card and retry with its current `version` (the current card is included below).";
	text += `\n${JSON.stringify(b, null, 2)}`;
	return { content: [{ type: "text", text }], structuredContent: { status, ...b }, isError: true };
}
