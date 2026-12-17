// Stateless, HMAC-signed admin session cookies.
import { fromBase64Url, hmacSha256, randomToken, timingSafeEqual, toBase64Url } from "./crypto";

export const SESSION_COOKIE = "amc_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export interface SessionPayload {
	/** Session id (random). */
	sid: string;
	/** Issued at (ms). */
	iat: number;
	/** Expires at (ms). */
	exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The signing key. SESSION_SECRET wins when set; otherwise a key is derived from
 * ADMIN_PASSWORD, so rotating the password also invalidates every session.
 */
export async function sessionKey(adminPassword: string, sessionSecret?: string): Promise<Uint8Array> {
	if (sessionSecret && sessionSecret.length > 0) return encoder.encode(sessionSecret);
	return hmacSha256("agent-mission-control/session/v1", adminPassword);
}

export async function signSession(key: Uint8Array, now = Date.now(), ttlSec = SESSION_TTL_SEC): Promise<string> {
	const payload: SessionPayload = { sid: randomToken(12), iat: now, exp: now + ttlSec * 1000 };
	const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const sig = toBase64Url(await hmacSha256(key, body));
	return `${body}.${sig}`;
}

export async function verifySession(key: Uint8Array, token: string | undefined | null, now = Date.now()): Promise<SessionPayload | null> {
	if (!token) return null;
	const dot = token.indexOf(".");
	if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
	const body = token.slice(0, dot);
	const sig = token.slice(dot + 1);
	const expected = toBase64Url(await hmacSha256(key, body));
	if (!(await timingSafeEqual(sig, expected))) return null;
	try {
		const payload = JSON.parse(decoder.decode(fromBase64Url(body))) as SessionPayload;
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		return payload;
	} catch {
		return null;
	}
}

export function parseCookies(header: string | null): Record<string, string> {
	const out: Record<string, string> = {};
	if (!header) return out;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq < 0) continue;
		const name = part.slice(0, eq).trim();
		const value = part.slice(eq + 1).trim();
		if (name) out[name] = decodeURIComponent(value);
	}
	return out;
}

/** Secure is dropped only for plain-http localhost, so local `wrangler dev` works in every browser. */
export function isInsecureLocal(url: URL): boolean {
	return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

export function sessionCookie(token: string, url: URL, maxAgeSec = SESSION_TTL_SEC): string {
	const secure = isInsecureLocal(url) ? "" : "; Secure";
	return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

export function clearSessionCookie(url: URL): string {
	return sessionCookie("", url, 0);
}
