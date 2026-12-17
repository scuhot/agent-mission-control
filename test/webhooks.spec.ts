import { describe, expect, it } from "vitest";
import { hmacSha256Hex, hmacSha256, toBase64 } from "../worker/lib/crypto";
import { verifyWebhook } from "../worker/lib/signatures";
import { api, freshIp, j, login } from "./helpers";

const enc = new TextEncoder();
const body = '{"id":"evt_1","object":"event","type":"invoice.paid"}';
const raw = enc.encode(body);

describe("signature presets (unit)", () => {
	it("Stripe: valid, wrong secret, stale timestamp, malformed", async () => {
		const secret = "whsec_test";
		const now = 1_700_000_000_000;
		const t = Math.floor(now / 1000);
		const sig = await hmacSha256Hex(secret, `${t}.${body}`);
		const h = (v: string) => new Headers({ "Stripe-Signature": v });
		expect((await verifyWebhook({ preset: "stripe", secret }, h(`t=${t},v1=${sig}`), raw, now)).ok).toBe(true);
		// Multiple v1 signatures (secret rotation) are accepted if any matches.
		expect((await verifyWebhook({ preset: "stripe", secret }, h(`t=${t},v1=deadbeef,v1=${sig}`), raw, now)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "stripe", secret: "whsec_other" }, h(`t=${t},v1=${sig}`), raw, now)).ok).toBe(false);
		const stale = await verifyWebhook({ preset: "stripe", secret }, h(`t=${t},v1=${sig}`), raw, now + 301_000);
		expect(stale).toEqual({ ok: false, reason: "timestamp outside tolerance" });
		expect((await verifyWebhook({ preset: "stripe", secret }, h("garbage"), raw, now)).ok).toBe(false);
		expect((await verifyWebhook({ preset: "stripe", secret }, new Headers(), raw, now)).ok).toBe(false);
	});

	it("GitHub X-Hub-Signature-256", async () => {
		const secret = "gh-secret";
		const sig = "sha256=" + (await hmacSha256Hex(secret, body));
		expect((await verifyWebhook({ preset: "github", secret }, new Headers({ "X-Hub-Signature-256": sig }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "github", secret }, new Headers({ "X-Hub-Signature-256": "sha256=00" }), raw)).ok).toBe(false);
		const tampered = enc.encode(body.replace("paid", "void"));
		expect((await verifyWebhook({ preset: "github", secret }, new Headers({ "X-Hub-Signature-256": sig }), tampered)).ok).toBe(false);
	});

	it("Cal.com X-Cal-Signature-256", async () => {
		const secret = "cal-secret";
		const sig = await hmacSha256Hex(secret, body);
		expect((await verifyWebhook({ preset: "calcom", secret }, new Headers({ "X-Cal-Signature-256": sig }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "calcom", secret }, new Headers({ "X-Cal-Signature-256": "no-secret-provided" }), raw)).ok).toBe(false);
	});

	it("generic HMAC (hex, base64, prefix, custom header)", async () => {
		const secret = "generic";
		const mac = await hmacSha256(secret, body);
		const hex = await hmacSha256Hex(secret, body);
		expect((await verifyWebhook({ preset: "hmac", secret }, new Headers({ "X-Signature": hex }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "hmac", secret }, new Headers({ "X-Signature": `sha256=${hex}` }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "hmac", secret }, new Headers({ "X-Signature": toBase64(mac) }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "hmac", secret, headerName: "X-Custom-Sig" }, new Headers({ "X-Custom-Sig": hex }), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "hmac", secret }, new Headers({ "X-Signature": "nope" }), raw)).ok).toBe(false);
	});

	it("shared secret header (Zapier)", async () => {
		const cfg = { preset: "shared_secret" as const, secret: "s3cret" };
		expect((await verifyWebhook(cfg, new Headers({ "X-Webhook-Secret": "s3cret" }), raw)).ok).toBe(true);
		expect((await verifyWebhook(cfg, new Headers({ "X-Webhook-Secret": "wrong" }), raw)).ok).toBe(false);
		expect((await verifyWebhook({ ...cfg, headerName: "X-Zap-Key" }, new Headers({ "X-Zap-Key": "s3cret" }), raw)).ok).toBe(true);
	});

	it("none accepts everything; a preset without a secret rejects", async () => {
		expect((await verifyWebhook({ preset: "none" }, new Headers(), raw)).ok).toBe(true);
		expect((await verifyWebhook({ preset: "github", secret: "" }, new Headers(), raw)).ok).toBe(false);
	});
});

describe("webhook endpoints (integration)", () => {
	it("verifies GitHub deliveries, logs them and can auto-create cards", async () => {
		const cookie = await login();
		const created = await j(await api("/api/webhooks", { method: "POST", cookie, body: { name: "Repo", preset: "github", secret: "gh", createCard: true } }));
		expect(created.url).toMatch(/\/hooks\/wh_/);
		const id = created.webhook.id;
		expect(JSON.stringify(created.webhook)).not.toContain('"secret":"gh"');

		const payload = JSON.stringify({ action: "opened", issue: { title: "Bug" } });
		const sig = "sha256=" + (await hmacSha256Hex("gh", payload));
		const ok = await api(`/hooks/${id}`, {
			method: "POST",
			raw: payload,
			ip: freshIp(),
			headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sig, "X-GitHub-Event": "issues" },
		});
		expect(ok.status).toBe(200);

		const bad = await api(`/hooks/${id}`, { method: "POST", raw: payload, ip: freshIp(), headers: { "X-Hub-Signature-256": "sha256=00" } });
		expect(bad.status).toBe(401);

		const { events } = await j(await api("/api/events?category=webhook", { cookie }));
		const received = events.find((e: { type: string }) => e.type === "webhook.received");
		expect(received.summary).toBe("Repo: github issues.opened");
		expect(received.data.body.issue.title).toBe("Bug");
		expect(received.cardId).toMatch(/^card_/);
		expect(events.some((e: { type: string }) => e.type === "webhook.rejected")).toBe(true);
	});

	it("accepts form-encoded bodies and enforces the body size limit", async () => {
		const cookie = await login();
		const { webhook } = await j(await api("/api/webhooks", { method: "POST", cookie, body: { name: "Zap", preset: "shared_secret", secret: "z" } }));
		const form = await api(`/hooks/${webhook.id}`, {
			method: "POST",
			raw: "event=lead.created&email=a%40b.co",
			ip: freshIp(),
			headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Webhook-Secret": "z" },
		});
		expect(form.status).toBe(200);
		const big = await api(`/hooks/${webhook.id}`, { method: "POST", raw: "x".repeat(5000), ip: freshIp(), headers: { "X-Webhook-Secret": "z" } });
		expect(big.status).toBe(413);
		const { events } = await j(await api("/api/events?category=webhook&q=lead.created", { cookie }));
		expect(events[0].data.body.email).toBe("a@b.co");
	});

	it("returns 404 for unknown webhooks", async () => {
		expect((await api("/hooks/wh_nope", { method: "POST", raw: "{}" })).status).toBe(404);
	});
});
