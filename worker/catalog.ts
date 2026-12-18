// Generates the Action Catalog, the OpenAPI document and the MCP tool list from ROUTES.
import { ROUTES, type ParamDef, type RouteDef } from "./routes";

export interface CatalogEntry {
	id: string;
	method: string;
	path: string;
	auth: RouteDef["auth"];
	group: string;
	summary: string;
	description?: string;
	params: ParamDef[];
	example?: Record<string, unknown>;
	curl: string;
}

function samplePath(path: string, example?: Record<string, unknown>): string {
	return path.replace(/:([a-zA-Z]+)/g, (_, k: string) => {
		if (example && typeof example[k] === "string") return String(example[k]);
		if (k === "agent") return "researcher";
		if (k === "id") return "<id>";
		return `<${k}>`;
	});
}

export function exampleCurl(def: RouteDef, baseUrl: string): string {
	const url = `${baseUrl}${samplePath(def.path, def.example)}`;
	const lines = [`curl -X ${def.method} '${url}'`];
	if (def.auth === "agent" || def.auth === "admin_or_agent") lines.push(`  -H 'Authorization: Bearer $AMC_API_KEY'`);
	const bodyParams = (def.params ?? []).filter((p) => p.in === "body");
	if (def.method !== "GET" && def.method !== "DELETE" && (def.example || bodyParams.length)) {
		const body = def.example ?? Object.fromEntries(bodyParams.filter((p) => p.required).map((p) => [p.name, `<${p.type}>`]));
		lines.push(`  -H 'Content-Type: application/json'`);
		lines.push(`  -d '${JSON.stringify(body)}'`);
	}
	return lines.join(" \\\n");
}

export function buildCatalog(baseUrl: string, onlyAgentActions = true): CatalogEntry[] {
	return ROUTES.filter((r) => (onlyAgentActions ? r.agentAction : true)).map((r) => ({
		id: r.id,
		method: r.method,
		path: r.path,
		auth: r.auth,
		group: r.group,
		summary: r.summary,
		description: r.description,
		params: r.params ?? [],
		example: r.example,
		curl: exampleCurl(r, baseUrl),
	}));
}

/** JSON Schema (2020-12, also valid OpenAPI 3.1) for one parameter. */
export function schemaFor(p: ParamDef): Record<string, unknown> {
	const s: Record<string, unknown> = { type: p.type };
	if (p.enum) s.enum = [...p.enum];
	if (p.type === "array") s.items = p.items ? { type: p.items } : {};
	// Nullable as `anyOf` (single `type` per branch is the most portable form across model providers).
	if (p.nullable) return { anyOf: [s, { type: "null" }], description: p.description };
	return { ...s, description: p.description };
}

export function buildOpenApi(baseUrl: string): Record<string, unknown> {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const r of ROUTES) {
		const oaPath = r.path.replace(/:([a-zA-Z]+)/g, "{$1}");
		const params = r.params ?? [];
		const bodyParams = params.filter((p) => p.in === "body");
		const op: Record<string, unknown> = {
			operationId: r.id,
			summary: r.summary,
			tags: [r.group],
			parameters: params
				.filter((p) => p.in !== "body")
				.map((p) => ({ name: p.name, in: p.in, required: p.in === "path" ? true : !!p.required, schema: schemaFor(p), description: p.description })),
			responses: { "200": { description: "OK" }, "4XX": { description: "Error: `{ error, message }`" } },
		};
		if (r.description) op.description = r.description;
		if (r.requestBody) {
			op.requestBody = { required: true, description: r.requestBody.description, content: { "application/json": { schema: r.requestBody.schema } } };
		} else if (bodyParams.length) {
			op.requestBody = {
				required: bodyParams.some((p) => p.required),
				content: {
					"application/json": {
						schema: {
							type: "object",
							properties: Object.fromEntries(bodyParams.map((p) => [p.name, schemaFor(p)])),
							required: bodyParams.filter((p) => p.required).map((p) => p.name),
						},
						...(r.example ? { example: r.example } : {}),
					},
				},
			};
		}
		if (r.auth === "admin") op.security = [{ session: [] }];
		else if (r.auth === "agent") op.security = [{ bearer: [] }];
		else if (r.auth === "admin_or_agent") op.security = [{ bearer: [] }, { session: [] }];
		else op.security = [];
		(paths[oaPath] ??= {})[r.method.toLowerCase()] = op;
	}
	return {
		openapi: "3.1.0",
		info: {
			title: "Agent Mission Control API",
			version: "0.1.0",
			description: "Agents authenticate with `Authorization: Bearer <API key>`. The dashboard uses an HttpOnly session cookie.",
			license: { name: "MIT", identifier: "MIT" },
		},
		servers: [{ url: baseUrl }],
		components: {
			securitySchemes: {
				bearer: { type: "http", scheme: "bearer", description: "API key created in Integrations" },
				session: { type: "apiKey", in: "cookie", name: "amc_session" },
			},
		},
		paths,
	};
}

// ------------------------------------------------------------------ MCP tools

export interface McpTool {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations: {
		title: string;
		readOnlyHint: boolean;
		destructiveHint: boolean;
		idempotentHint: boolean;
		openWorldHint: boolean;
	};
	/** The REST route a call of this tool is dispatched to. */
	route: RouteDef;
}

/** Route groups that are never exposed over MCP, whatever their flags say. */
const MCP_EXCLUDED_GROUPS: ReadonlySet<RouteDef["group"]> = new Set(["Auth", "API keys", "Webhooks", "Forms"]);

/** `createCard` -> `create_card`. */
export function toolName(routeId: string): string {
	return routeId.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
}

/**
 * MCP tools generated from the same route table as the Action Catalog: every agent action,
 * never an admin-only route (keys, webhooks, forms, login, agent edits).
 */
export function buildMcpTools(): McpTool[] {
	return ROUTES.filter((r) => r.agentAction && r.auth !== "admin" && !MCP_EXCLUDED_GROUPS.has(r.group) && r.id !== "mcp").map((r) => {
		const params = r.params ?? [];
		const properties = Object.fromEntries(params.map((p) => [p.name, schemaFor(p)]));
		const required = params.filter((p) => p.in === "path" || p.required).map((p) => p.name);
		const inputSchema: Record<string, unknown> = { type: "object", properties, additionalProperties: false };
		if (required.length) inputSchema.required = required;
		if (r.example) inputSchema.examples = [withPathExamples(r)];
		const readOnly = r.method === "GET";
		const lines = [r.summary + "."];
		if (r.description) lines.push(r.description);
		if (params.some((p) => p.name === "version")) {
			lines.push("Pass the card `version` you last read; on a version_conflict error, re-read the card (get_card) and retry with the current version.");
		}
		lines.push(`REST equivalent: ${r.method} ${r.path}.`);
		return {
			name: toolName(r.id),
			title: r.summary,
			description: lines.join(" "),
			inputSchema,
			annotations: {
				title: r.summary,
				readOnlyHint: readOnly,
				destructiveHint: r.method === "DELETE",
				idempotentHint: readOnly || r.method === "DELETE" || !!r.idempotent,
				openWorldHint: false,
			},
			route: r,
		};
	});
}

function withPathExamples(r: RouteDef): Record<string, unknown> {
	const ex: Record<string, unknown> = { ...(r.example ?? {}) };
	for (const p of r.params ?? []) {
		if (p.in === "path" && ex[p.name] === undefined) ex[p.name] = p.name === "agent" ? "researcher" : "card_123";
	}
	return ex;
}
