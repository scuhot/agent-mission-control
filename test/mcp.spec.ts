import { describe, expect, it } from "vitest";
import { buildMcpTools } from "../worker/catalog";
import { MODERN_PROTOCOL_VERSION } from "../worker/mcp";
import { api, createKey, j, login } from "./helpers";

const ACCEPT = "application/json, text/event-stream";

/** POST a raw JSON-RPC body to /mcp. */
function post(body: unknown, opts: { key?: string; headers?: Record<string, string> } = {}) {
	return api("/mcp", {
		method: "POST",
		key: opts.key,
		body,
		headers: { Accept: ACCEPT, ...(opts.headers ?? {}) },
	});
}

let rpcId = 0;

/** Legacy (initialize-based) request with the MCP-Protocol-Version header. */
function legacy(key: string, method: string, params?: unknown, version = "2025-11-25") {
	return post({ jsonrpc: "2.0", id: ++rpcId, method, ...(params === undefined ? {} : { params }) }, { key, headers: { "MCP-Protocol-Version": version } });
}

/** Modern (2026-07-28) request: per-request _meta mirrored into headers. */
function modern(key: string, method: string, params: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}, version = MODERN_PROTOCOL_VERSION) {
	const headers: Record<string, string> = { "MCP-Protocol-Version": version, "Mcp-Method": method };
	if (method === "tools/call") headers["Mcp-Name"] = String(params.name);
	return post(
		{
			jsonrpc: "2.0",
			id: ++rpcId,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": version,
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		},
		{ key, headers: { ...headers, ...extraHeaders } },
	);
}

async function setup() {
	const cookie = await login();
	const key = await createKey(cookie, "mcp-test");
	return { cookie, key };
}

const ADMIN_TOOL_NAMES = ["login", "logout", "session", "state", "websocket", "create_key", "list_keys", "revoke_key", "list_webhooks", "create_webhook", "delete_webhook", "list_forms", "create_form", "delete_form", "update_agent", "delete_agent", "receive_webhook", "submit_form", "mcp"];

describe("MCP: transport and auth", () => {
	it("requires an API key (401 + WWW-Authenticate)", async () => {
		const missing = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(missing.status).toBe(401);
		expect(missing.headers.get("WWW-Authenticate")).toMatch(/^Bearer realm=/);
		const bad = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { key: "amc_not_a_real_key" });
		expect(bad.status).toBe(401);
		expect(bad.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
	});

	it("rejects foreign Origins with 403 and accepts its own", async () => {
		const { key } = await setup();
		const evil = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { key, headers: { Origin: "https://evil.example" } });
		expect(evil.status).toBe(403);
		expect((await j(evil)).error.code).toBe(-32600);
		const same = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { key, headers: { Origin: "https://amc.example.com" } });
		expect(same.status).toBe(200);
	});

	it("answers GET and DELETE with 405 (no SSE stream, no sessions)", async () => {
		const { key } = await setup();
		for (const method of ["GET", "DELETE"]) {
			const res = await api("/mcp", { method, key, headers: { Accept: "text/event-stream" } });
			expect(res.status).toBe(405);
			expect(res.headers.get("Allow")).toBe("POST");
		}
	});

	it("checks Accept and Content-Type and reports parse errors", async () => {
		const { key } = await setup();
		expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { key, headers: { Accept: "text/html" } })).status).toBe(406);
		const wrongType = await api("/mcp", { method: "POST", key, raw: "{}", headers: { "Content-Type": "text/plain", Accept: ACCEPT } });
		expect(wrongType.status).toBe(415);
		const garbage = await api("/mcp", { method: "POST", key, raw: "{not json", headers: { "Content-Type": "application/json", Accept: ACCEPT } });
		expect(garbage.status).toBe(400);
		expect((await j(garbage)).error.code).toBe(-32700);
	});
});

describe("MCP: legacy (initialize-based) protocol", () => {
	it("negotiates the protocol version in initialize", async () => {
		const { key } = await setup();
		const init = await post(
			{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
			{ key },
		);
		expect(init.status).toBe(200);
		expect(init.headers.get("Mcp-Session-Id")).toBeNull();
		const r = await j(init);
		expect(r.result.protocolVersion).toBe("2025-06-18");
		expect(r.result.capabilities.tools).toBeDefined();
		expect(r.result.serverInfo.name).toBe("agent-mission-control");

		// An unknown requested version gets our latest legacy version back.
		const other = await j(await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01", capabilities: {} } }, { key }));
		expect(other.result.protocolVersion).toBe("2025-11-25");

		// notifications/initialized is accepted with 202 and no body.
		const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { key, headers: { "MCP-Protocol-Version": "2025-06-18" } });
		expect(note.status).toBe(202);
		expect(await note.text()).toBe("");

		const ping = await j(await legacy(key, "ping"));
		expect(ping.result).toEqual({});
	});

	it("rejects an unsupported MCP-Protocol-Version header with 400", async () => {
		const { key } = await setup();
		const res = await legacy(key, "tools/list", undefined, "2024-01-01");
		expect(res.status).toBe(400);
	});

	it("returns -32601 for unknown methods", async () => {
		const { key } = await setup();
		const r = await j(await legacy(key, "resources/list"));
		expect(r.error.code).toBe(-32601);
	});

	it("handles batches only for 2025-03-26", async () => {
		const { key } = await setup();
		const batch = [
			{ jsonrpc: "2.0", id: 1, method: "ping" },
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			{ jsonrpc: "2.0", id: 2, method: "tools/list" },
			{ jsonrpc: "2.0", id: 3, method: "nope" },
		];
		const res = await post(batch, { key, headers: { "MCP-Protocol-Version": "2025-03-26" } });
		expect(res.status).toBe(200);
		const out = await j(res);
		expect(out.map((m: { id: number }) => m.id)).toEqual([1, 2, 3]);
		expect(out[1].result.tools.length).toBeGreaterThan(5);
		expect(out[2].error.code).toBe(-32601);

		const rejected = await post(batch, { key, headers: { "MCP-Protocol-Version": "2025-06-18" } });
		expect(rejected.status).toBe(400);
		expect((await j(rejected)).error.code).toBe(-32600);
	});
});

describe("MCP: modern (2026-07-28) protocol", () => {
	it("implements server/discover", async () => {
		const { key } = await setup();
		const res = await modern(key, "server/discover");
		expect(res.status).toBe(200);
		const r = await j(res);
		expect(r.result.resultType).toBe("complete");
		expect(r.result.supportedVersions).toEqual(["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]);
		expect(r.result.capabilities.tools).toBeDefined();
		expect(r.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("agent-mission-control");
	});

	it("rejects unsupported versions with -32022 and the supported list", async () => {
		const { key } = await setup();
		const res = await modern(key, "tools/list", {}, {}, "1900-01-01");
		expect(res.status).toBe(400);
		const r = await j(res);
		expect(r.error.code).toBe(-32022);
		expect(r.error.data).toEqual({ supported: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"], requested: "1900-01-01" });
	});

	it("validates mirrored headers (-32020) and required _meta (-32602)", async () => {
		const { key } = await setup();
		const mismatch = await modern(key, "tools/list", {}, { "Mcp-Method": "tools/call" });
		expect(mismatch.status).toBe(400);
		expect((await j(mismatch)).error.code).toBe(-32020);

		const versionMismatch = await modern(key, "tools/list", {}, { "MCP-Protocol-Version": "2025-11-25" });
		expect((await j(versionMismatch)).error.code).toBe(-32020);

		const nameMismatch = await modern(key, "tools/call", { name: "list_cards", arguments: {} }, { "Mcp-Name": "list_agents" });
		expect((await j(nameMismatch)).error.code).toBe(-32020);

		// Base64-sentinel encoded Mcp-Name is decoded before comparison.
		const encoded = await modern(key, "tools/call", { name: "list_cards", arguments: {} }, { "Mcp-Name": `=?base64?${btoa("list_cards")}?=` });
		expect((await j(encoded)).result.isError).toBe(false);

		const noCaps = await post(
			{ jsonrpc: "2.0", id: 9, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION } } },
			{ key, headers: { "MCP-Protocol-Version": MODERN_PROTOCOL_VERSION, "Mcp-Method": "tools/list" } },
		);
		expect(noCaps.status).toBe(400);
		expect((await j(noCaps)).error.code).toBe(-32602);
	});

	it("returns 404 + -32601 for unknown methods (ping was removed in 2026-07-28)", async () => {
		const { key } = await setup();
		const res = await modern(key, "ping");
		expect(res.status).toBe(404);
		expect((await j(res)).error.code).toBe(-32601);
	});
});

describe("MCP: tools", () => {
	it("lists agent actions generated from the route table and no admin actions", async () => {
		const { key } = await setup();
		const r = await j(await modern(key, "tools/list"));
		const tools = r.result.tools as { name: string; description: string; inputSchema: any; annotations: any }[];
		const names = tools.map((t) => t.name);
		expect(names).toEqual(buildMcpTools().map((t) => t.name));
		expect(names).toEqual(
			expect.arrayContaining(["catalog", "list_agents", "register_agent", "heartbeat", "list_cards", "create_card", "get_card", "update_card", "move_card", "assign_card", "comment_card", "list_events", "log_event"]),
		);
		for (const bad of ADMIN_TOOL_NAMES) expect(names).not.toContain(bad);
		expect(r.result.cacheScope).toBe("private");

		const move = tools.find((t) => t.name === "move_card")!;
		expect(move.inputSchema.type).toBe("object");
		expect(move.inputSchema.required).toEqual(["id", "version", "column"]);
		expect(move.inputSchema.properties.column.enum).toEqual(["backlog", "todo", "in_progress", "review", "done"]);
		expect(move.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
		expect(tools.find((t) => t.name === "list_cards")!.annotations.readOnlyHint).toBe(true);
		expect(tools.find((t) => t.name === "delete_card")!.annotations.destructiveHint).toBe(true);
		expect(tools.find((t) => t.name === "assign_card")!.inputSchema.properties.assignee.anyOf).toEqual([{ type: "string" }, { type: "null" }]);

		// The legacy list is the same set.
		const legacyList = await j(await legacy(key, "tools/list"));
		expect(legacyList.result.tools.map((t: { name: string }) => t.name)).toEqual(names);
	});

	it("dispatches tools/call to the REST handlers and tags feed events with via=mcp", async () => {
		const { cookie, key } = await setup();
		const res = await modern(key, "tools/call", { name: "create_card", arguments: { title: "MCP made this", column: "todo", labels: ["mcp"] } });
		expect(res.status).toBe(200);
		const r = await j(res);
		expect(r.result.isError).toBe(false);
		const card = r.result.structuredContent.card;
		expect(card).toMatchObject({ title: "MCP made this", column: "todo", version: 1, source: "agent" });
		expect(JSON.parse(r.result.content[0].text).card.id).toBe(card.id);

		// Same card visible through REST, and the event is in the feed tagged as MCP.
		expect((await api(`/api/cards/${card.id}`, { key })).status).toBe(200);
		const { events } = await j(await api(`/api/events?category=task&q=${encodeURIComponent("MCP made this")}`, { cookie }));
		const created = events.find((e: { type: string }) => e.type === "card.created");
		expect(created.data.via).toBe("mcp");

		// Legacy path works too (query params + path params).
		const moved = await j(await legacy(key, "tools/call", { name: "move_card", arguments: { id: card.id, version: 1, column: "in_progress" } }));
		expect(moved.result.isError).toBe(false);
		expect(moved.result.structuredContent.card).toMatchObject({ column: "in_progress", version: 2 });
		const listed = await j(await legacy(key, "tools/call", { name: "list_cards", arguments: { column: "in_progress" } }));
		expect(listed.result.structuredContent.cards.map((c: { id: string }) => c.id)).toContain(card.id);

		const hb = await j(await modern(key, "tools/call", { name: "heartbeat", arguments: { agent: "mcp-bot", status: "working", task: "Testing MCP" } }));
		expect(hb.result.structuredContent.agent).toMatchObject({ name: "mcp-bot", status: "working" });
	});

	it("reports validation errors as tool errors (isError)", async () => {
		const { key } = await setup();
		const missingTitle = await j(await modern(key, "tools/call", { name: "create_card", arguments: { column: "todo" } }));
		expect(missingTitle.result.isError).toBe(true);
		expect(missingTitle.result.structuredContent).toMatchObject({ status: 400, error: "validation" });
		expect(missingTitle.result.content[0].text).toContain("`title` is required");

		const badEnum = await j(await modern(key, "tools/call", { name: "create_card", arguments: { title: "x", column: "nope" } }));
		expect(badEnum.result.isError).toBe(true);

		const unknownArg = await j(await modern(key, "tools/call", { name: "create_card", arguments: { title: "x", colour: "red" } }));
		expect(unknownArg.result.isError).toBe(true);
		expect(unknownArg.result.content[0].text).toContain("colour");

		const missingPath = await j(await modern(key, "tools/call", { name: "get_card", arguments: {} }));
		expect(missingPath.result.isError).toBe(true);

		const notFound = await j(await modern(key, "tools/call", { name: "get_card", arguments: { id: "card_missing" } }));
		expect(notFound.result).toMatchObject({ isError: true, structuredContent: { status: 404, error: "card_not_found" } });
	});

	it("maps a 409 version conflict to a tool error carrying the current card", async () => {
		const { key } = await setup();
		const created = await j(await modern(key, "tools/call", { name: "create_card", arguments: { title: "Conflict me" } }));
		const id = created.result.structuredContent.card.id;
		const first = await j(await modern(key, "tools/call", { name: "update_card", arguments: { id, version: 1, description: "first" } }));
		expect(first.result.structuredContent.card.version).toBe(2);
		const stale = await j(await modern(key, "tools/call", { name: "update_card", arguments: { id, version: 1, title: "Lost update" } }));
		expect(stale.result.isError).toBe(true);
		expect(stale.result.structuredContent).toMatchObject({ status: 409, error: "version_conflict" });
		expect(stale.result.structuredContent.current.version).toBe(2);
		expect(stale.result.content[0].text).toContain("version_conflict");
	});

	it("returns -32602 for unknown tools and malformed arguments", async () => {
		const { key } = await setup();
		const unknown = await j(await modern(key, "tools/call", { name: "create_key", arguments: { name: "x" } }));
		expect(unknown.error.code).toBe(-32602);
		const badArgs = await j(await legacy(key, "tools/call", { name: "list_cards", arguments: [1, 2] }));
		expect(badArgs.error.code).toBe(-32602);
	});

	it("is listed in the catalog and the OpenAPI document", async () => {
		const catalog = await j(await api("/api/catalog"));
		expect(catalog.mcp.endpoint).toBe("https://amc.example.com/mcp");
		expect(catalog.mcp.tools).toContain("create_card");
		expect(catalog.all.map((a: { path: string }) => a.path)).toContain("/mcp");
		const doc = await j(await api("/api/openapi.json"));
		expect(doc.paths["/mcp"].post.security).toEqual([{ bearer: [] }]);
		expect(doc.paths["/mcp"].post.requestBody.content["application/json"].schema.required).toEqual(["jsonrpc", "method"]);
	});
});
