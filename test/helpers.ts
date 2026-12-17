import { exports } from "cloudflare:workers";

export const BASE = "https://amc.example.com";
export const PASSWORD = "correct horse battery staple";

let ipCounter = 0;
/** A fresh client IP per call site keeps per-IP rate limits independent between tests. */
export function freshIp(): string {
	ipCounter++;
	return `198.51.100.${ipCounter % 250}-${Date.now() % 100000}`;
}

export interface ApiInit extends Omit<RequestInit, "body"> {
	body?: unknown;
	cookie?: string;
	key?: string;
	ip?: string;
	csrf?: boolean;
	raw?: BodyInit;
}

export async function api(path: string, init: ApiInit = {}): Promise<Response> {
	const headers = new Headers(init.headers as HeadersInit | undefined);
	if (init.cookie) headers.set("Cookie", init.cookie);
	if (init.key) headers.set("Authorization", `Bearer ${init.key}`);
	if (init.ip) headers.set("CF-Connecting-IP", init.ip);
	if (init.csrf !== false && init.cookie && init.method && init.method !== "GET") headers.set("X-AMC-Request", "1");
	let body: BodyInit | undefined = init.raw;
	if (init.body !== undefined) {
		body = JSON.stringify(init.body);
		if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
	}
	return (exports as unknown as { default: Fetcher }).default.fetch(`${BASE}${path}`, { method: init.method ?? "GET", headers, body });
}

export async function login(): Promise<string> {
	const res = await api("/api/auth/login", { method: "POST", body: { password: PASSWORD }, ip: freshIp() });
	if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
	const setCookie = res.headers.get("Set-Cookie")!;
	return setCookie.split(";")[0];
}

export async function createKey(cookie: string, name = "test", agentId?: string): Promise<string> {
	const res = await api("/api/keys", { method: "POST", cookie, body: { name, agentId } });
	const data = (await res.json()) as { token: string };
	return data.token;
}

export async function j<T = any>(res: Response): Promise<T> {
	return (await res.json()) as T;
}

export function mainStub(env: Env) {
	return env.MISSION_CONTROL.getByName("main");
}
