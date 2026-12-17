// Small, dependency-free crypto helpers built on WebCrypto.

const encoder = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

export function toBase64(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

export function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
	return toBase64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
	const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
	const data = typeof input === "string" ? encoder.encode(input) : input;
	return toHex(await crypto.subtle.digest("SHA-256", data));
}

async function hmacKey(secret: string | Uint8Array): Promise<CryptoKey> {
	const raw = typeof secret === "string" ? encoder.encode(secret) : secret;
	return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function hmacSha256(secret: string | Uint8Array, message: string | Uint8Array): Promise<Uint8Array> {
	const key = await hmacKey(secret);
	const data = typeof message === "string" ? encoder.encode(message) : message;
	return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

export async function hmacSha256Hex(secret: string | Uint8Array, message: string | Uint8Array): Promise<string> {
	return toHex(await hmacSha256(secret, message));
}

/**
 * Constant-time string comparison. Both inputs are hashed first so the comparison
 * time does not depend on the length or content of either value.
 */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
	const [ha, hb] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(a)),
		crypto.subtle.digest("SHA-256", encoder.encode(b)),
	]);
	const x = new Uint8Array(ha);
	const y = new Uint8Array(hb);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	// Hash equality plus a plain check guards against the (astronomically unlikely) collision.
	return diff === 0 && a.length === b.length;
}

/** Random URL-safe token with `bytes` bytes of entropy. */
export function randomToken(bytes = 24): string {
	const buf = new Uint8Array(bytes);
	crypto.getRandomValues(buf);
	return toBase64Url(buf);
}

/** Sortable, unique id: 12 hex chars of millisecond time + 10 random hex chars. */
export function newId(prefix = ""): string {
	const time = Date.now().toString(16).padStart(12, "0");
	const rnd = new Uint8Array(5);
	crypto.getRandomValues(rnd);
	return prefix + time + toHex(rnd);
}
