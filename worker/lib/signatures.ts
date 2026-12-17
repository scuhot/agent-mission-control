// Webhook signature verification presets.
import { hmacSha256, timingSafeEqual, toBase64, toHex } from "./crypto";

export const WEBHOOK_PRESETS = ["none", "stripe", "github", "calcom", "hmac", "shared_secret"] as const;
export type WebhookPreset = (typeof WEBHOOK_PRESETS)[number];

export interface VerifyConfig {
	preset: WebhookPreset;
	secret?: string | null;
	/** Header carrying the signature/secret for the `hmac` and `shared_secret` presets. */
	headerName?: string | null;
	/** Stripe timestamp tolerance in seconds (default 300). */
	toleranceSec?: number;
}

export interface VerifyResult {
	ok: boolean;
	reason?: string;
}

export const PRESET_INFO: Record<WebhookPreset, { label: string; header: string; description: string }> = {
	none: { label: "No verification", header: "", description: "Accept every request. Keep the URL secret." },
	stripe: {
		label: "Stripe",
		header: "Stripe-Signature",
		description: "HMAC-SHA256 of `timestamp.body` with the endpoint signing secret (whsec_...), 5 minute tolerance.",
	},
	github: { label: "GitHub", header: "X-Hub-Signature-256", description: "`sha256=` + hex HMAC-SHA256 of the raw body." },
	calcom: { label: "Cal.com", header: "X-Cal-Signature-256", description: "Hex HMAC-SHA256 of the raw body." },
	hmac: {
		label: "Generic HMAC",
		header: "X-Signature",
		description: "HMAC-SHA256 of the raw body, hex or base64, optional `sha256=` prefix. Header is configurable.",
	},
	shared_secret: {
		label: "Shared secret header (Zapier, Make, n8n)",
		header: "X-Webhook-Secret",
		description: "The header must equal the secret exactly. Header is configurable.",
	},
};

function header(headers: Headers, name: string): string | null {
	return headers.get(name);
}

export async function verifyWebhook(cfg: VerifyConfig, headers: Headers, rawBody: Uint8Array, nowMs = Date.now()): Promise<VerifyResult> {
	if (cfg.preset === "none") return { ok: true };
	const secret = cfg.secret ?? "";
	if (!secret) return { ok: false, reason: "webhook has no secret configured" };

	switch (cfg.preset) {
		case "stripe": {
			const sigHeader = header(headers, "stripe-signature");
			if (!sigHeader) return { ok: false, reason: "missing Stripe-Signature header" };
			let t: string | null = null;
			const v1: string[] = [];
			for (const part of sigHeader.split(",")) {
				const [k, v] = part.split("=", 2).map((s) => s.trim());
				if (k === "t") t = v;
				else if (k === "v1" && v) v1.push(v);
			}
			if (!t || !/^\d+$/.test(t) || v1.length === 0) return { ok: false, reason: "malformed Stripe-Signature header" };
			const tolerance = cfg.toleranceSec ?? 300;
			if (Math.abs(nowMs / 1000 - Number(t)) > tolerance) return { ok: false, reason: "timestamp outside tolerance" };
			const signedPayload = concat(new TextEncoder().encode(`${t}.`), rawBody);
			const expected = toHex(await hmacSha256(secret, signedPayload));
			for (const candidate of v1) if (await timingSafeEqual(candidate.toLowerCase(), expected)) return { ok: true };
			return { ok: false, reason: "signature mismatch" };
		}
		case "github": {
			const sig = header(headers, "x-hub-signature-256");
			if (!sig) return { ok: false, reason: "missing X-Hub-Signature-256 header" };
			const expected = "sha256=" + toHex(await hmacSha256(secret, rawBody));
			return (await timingSafeEqual(sig.trim().toLowerCase(), expected)) ? { ok: true } : { ok: false, reason: "signature mismatch" };
		}
		case "calcom": {
			const sig = header(headers, "x-cal-signature-256");
			if (!sig) return { ok: false, reason: "missing X-Cal-Signature-256 header" };
			const expected = toHex(await hmacSha256(secret, rawBody));
			const got = sig.trim().toLowerCase().replace(/^sha256=/, "");
			return (await timingSafeEqual(got, expected)) ? { ok: true } : { ok: false, reason: "signature mismatch" };
		}
		case "hmac": {
			const name = cfg.headerName || PRESET_INFO.hmac.header;
			const sig = header(headers, name);
			if (!sig) return { ok: false, reason: `missing ${name} header` };
			const mac = await hmacSha256(secret, rawBody);
			const got = sig.trim().replace(/^sha256=/i, "");
			const hex = toHex(mac);
			const b64 = toBase64(mac);
			if (await timingSafeEqual(got.toLowerCase(), hex)) return { ok: true };
			if (await timingSafeEqual(got, b64)) return { ok: true };
			return { ok: false, reason: "signature mismatch" };
		}
		case "shared_secret": {
			const name = cfg.headerName || PRESET_INFO.shared_secret.header;
			const got = header(headers, name);
			if (!got) return { ok: false, reason: `missing ${name} header` };
			return (await timingSafeEqual(got.trim(), secret)) ? { ok: true } : { ok: false, reason: "secret mismatch" };
		}
	}
	return { ok: false, reason: "unknown preset" };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	const out = new Uint8Array(a.length + b.length);
	out.set(a, 0);
	out.set(b, a.length);
	return out;
}
