// HTTP helpers shared by the Worker and the Durable Object.

export class HttpError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		public extra?: Record<string, unknown>,
		public headers?: Record<string, string>,
	) {
		super(message);
	}
}

const SECURITY_HEADERS: Record<string, string> = {
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cache-Control": "no-store",
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...headers },
	});
}

export function errorResponse(err: HttpError): Response {
	return json({ error: err.code, message: err.message, ...(err.extra ?? {}) }, err.status, err.headers);
}

/** Reads a request body up to `maxBytes`, throwing 413 beyond that (works without Content-Length). */
export async function readBodyLimited(req: Request, maxBytes: number): Promise<Uint8Array> {
	const declared = Number(req.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, "payload_too_large", `Body exceeds ${maxBytes} bytes`);
	if (!req.body) return new Uint8Array();
	const reader = req.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			throw new HttpError(413, "payload_too_large", `Body exceeds ${maxBytes} bytes`);
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.byteLength;
	}
	return out;
}

/** Parses JSON, urlencoded or multipart bodies into a plain object; text otherwise. */
export async function parseBody(raw: Uint8Array, contentType: string | null): Promise<unknown> {
	const ct = (contentType ?? "").toLowerCase();
	const text = new TextDecoder().decode(raw);
	if (ct.includes("application/x-www-form-urlencoded")) {
		return Object.fromEntries(new URLSearchParams(text));
	}
	if (ct.includes("multipart/form-data")) {
		const fd = await new Response(raw, { headers: { "Content-Type": contentType ?? "" } }).formData();
		const out: Record<string, string> = {};
		for (const [k, v] of fd.entries()) out[k] = typeof v === "string" ? v : `[file ${(v as File).name}]`;
		return out;
	}
	if (text.length === 0) return null;
	if (ct.includes("json") || /^\s*[{[]/.test(text)) {
		try {
			return JSON.parse(text);
		} catch {
			if (ct.includes("json")) throw new HttpError(400, "invalid_json", "Body is not valid JSON");
		}
	}
	return text;
}

export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
	const raw = await readBodyLimited(req, maxBytes);
	if (raw.byteLength === 0) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(raw));
	} catch {
		throw new HttpError(400, "invalid_json", "Body must be a JSON object");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "invalid_json", "Body must be a JSON object");
	return parsed as Record<string, unknown>;
}

// --------------------------------------------------------------- validation

export function str(v: unknown, field: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
	if (v === undefined || v === null || v === "") {
		if (opts.required) throw new HttpError(400, "validation", `\`${field}\` is required`);
		return undefined;
	}
	if (typeof v !== "string") throw new HttpError(400, "validation", `\`${field}\` must be a string`);
	const max = opts.max ?? 2000;
	if (v.length > max) throw new HttpError(400, "validation", `\`${field}\` must be at most ${max} characters`);
	return v;
}

export function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T | undefined {
	if (v === undefined || v === null || v === "") return undefined;
	if (typeof v !== "string" || !allowed.includes(v as T)) {
		throw new HttpError(400, "validation", `\`${field}\` must be one of: ${allowed.join(", ")}`);
	}
	return v as T;
}

export function int(v: unknown, field: string, opts: { required?: boolean } = {}): number | undefined {
	if (v === undefined || v === null || v === "") {
		if (opts.required) throw new HttpError(400, "validation", `\`${field}\` is required`);
		return undefined;
	}
	const n = typeof v === "number" ? v : Number(v);
	if (!Number.isInteger(n)) throw new HttpError(400, "validation", `\`${field}\` must be an integer`);
	return n;
}

export function bool(v: unknown): boolean | undefined {
	if (v === undefined || v === null) return undefined;
	if (typeof v === "boolean") return v;
	if (v === "true" || v === 1 || v === "1") return true;
	if (v === "false" || v === 0 || v === "0") return false;
	throw new HttpError(400, "validation", "Expected a boolean");
}

export function labels(v: unknown): string[] | undefined {
	if (v === undefined || v === null) return undefined;
	if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new HttpError(400, "validation", "`labels` must be an array of strings");
	return (v as string[]).map((s) => s.trim().slice(0, 40)).filter(Boolean).slice(0, 20);
}
