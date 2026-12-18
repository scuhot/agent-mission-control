// Worker entry point.
// Static assets (the SPA) are served by Workers Static Assets before this code runs.
// This Worker only sees /api/*, /hooks/* and /mcp (see `run_worker_first` in wrangler.jsonc).
import { CLIENT_IP_HEADER, MissionControl } from "./mission-control";
import { HttpError, errorResponse } from "./lib/http";
import { allowedMethods, isMcpPath, matchRoute } from "./routes";

export { MissionControl };

/** All state lives in one Durable Object instance. (Not exported: an entry module may only export handlers and classes.) */
const MAIN_OBJECT = "main";

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);

		const mcp = isMcpPath(url.pathname);
		if (mcp || url.pathname.startsWith("/api/") || url.pathname.startsWith("/hooks/")) {
			// Reject unknown routes here so junk traffic never costs a Durable Object request.
			// (The MCP endpoint answers wrong methods itself, after validating the Origin header.)
			const match = mcp ? null : matchRoute(request.method, url.pathname);
			if (!mcp && match === null) return errorResponse(new HttpError(404, "not_found", "No such route"));
			if (match === "method") {
				return errorResponse(
					new HttpError(405, "method_not_allowed", `${request.method} is not allowed here`, undefined, { Allow: allowedMethods(url.pathname).join(", ") }),
				);
			}

			// Cheap early check: oversized webhook bodies are refused before reaching the object.
			if (match?.def.id === "receiveWebhook") {
				const max = Number(env.WEBHOOK_MAX_BODY_BYTES) || 262144;
				const len = Number(request.headers.get("content-length") ?? "0");
				if (len > max) return errorResponse(new HttpError(413, "payload_too_large", `Body exceeds ${max} bytes`));
			}

			// Forward with the real client IP (overwriting anything the client sent).
			const headers = new Headers(request.headers);
			headers.set(CLIENT_IP_HEADER, request.headers.get("cf-connecting-ip") ?? "local");
			const forwarded = new Request(request, { headers });
			const stub = env.MISSION_CONTROL.getByName(MAIN_OBJECT);
			return stub.fetch(forwarded);
		}

		// Anything else falls through to the SPA (index.html for client-side routes).
		return env.ASSETS.fetch(request);
	},
} satisfies ExportedHandler<Env>;
