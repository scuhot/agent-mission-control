// Thin fetch wrapper for the dashboard. Cookie auth + the CSRF header the Worker requires on writes.

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		public body: Record<string, unknown> = {},
	) {
		super(message);
	}
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener) {
	unauthorizedListeners.add(fn);
	return () => {
		unauthorizedListeners.delete(fn);
	};
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
	const method = init.method ?? "GET";
	const headers: Record<string, string> = { Accept: "application/json" };
	if (method !== "GET") headers["X-AMC-Request"] = "1";
	if (init.body !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(path, {
		method,
		headers,
		credentials: "same-origin",
		body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
		signal: init.signal,
	});
	const text = await res.text();
	const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
	if (!res.ok) {
		if (res.status === 401 && !path.startsWith("/api/auth/")) unauthorizedListeners.forEach((fn) => fn());
		throw new ApiError(res.status, String(data.error ?? "error"), String(data.message ?? res.statusText), data);
	}
	return data as T;
}
