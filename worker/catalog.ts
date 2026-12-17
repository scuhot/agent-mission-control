// Generates the Action Catalog and the OpenAPI document from ROUTES.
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

function schemaFor(p: ParamDef): Record<string, unknown> {
	const s: Record<string, unknown> = { type: p.type, description: p.description };
	if (p.enum) s.enum = [...p.enum];
	if (p.type === "array") s.items = {};
	return s;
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
		if (bodyParams.length) {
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
