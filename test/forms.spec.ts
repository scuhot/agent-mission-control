import { describe, expect, it } from "vitest";
import { FixedWindowLimiter } from "../worker/lib/ratelimit";
import { api, freshIp, j, login } from "./helpers";

describe("rate limiter (unit)", () => {
	it("allows `limit` hits per window then blocks until the window resets", () => {
		const rl = new FixedWindowLimiter(3, 1000);
		expect([1, 2, 3].map(() => rl.hit("a", 0).allowed)).toEqual([true, true, true]);
		const blocked = rl.hit("a", 500);
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfterMs).toBe(500);
		expect(rl.hit("b", 500).allowed).toBe(true);
		expect(rl.hit("a", 1000).allowed).toBe(true);
	});
});

describe("public forms", () => {
	async function makeForm(slug: string, createCard = false) {
		const cookie = await login();
		const res = await api("/api/forms", {
			method: "POST",
			cookie,
			body: {
				title: "Contact us",
				slug,
				createCard,
				fields: [
					{ label: "Name", type: "text", required: true },
					{ label: "Email", type: "email", required: true },
					{ label: "Topic", type: "select", options: ["Sales", "Support"] },
				],
			},
		});
		expect(res.status).toBe(201);
		return { cookie, form: (await j(res)).form };
	}

	it("serves the public definition and records submissions in the feed", async () => {
		const { cookie, form } = await makeForm("contact-ok", true);
		expect(form.fields.map((f: { name: string }) => f.name)).toEqual(["name", "email", "topic"]);
		const pub = await j(await api("/api/public/forms/contact-ok"));
		expect(pub.form.title).toBe("Contact us");
		expect(pub.form.id).toBeUndefined();

		const ok = await api("/api/public/forms/contact-ok", { method: "POST", ip: freshIp(), body: { name: "Ada", email: "ada@example.com", topic: "Sales" } });
		expect(ok.status).toBe(200);
		const { events } = await j(await api("/api/events?category=form&q=Ada", { cookie }));
		expect(events[0]).toMatchObject({ type: "form.submission", category: "form" });
		expect(events[0].data.values).toEqual({ name: "Ada", email: "ada@example.com", topic: "Sales" });
		expect(events[0].cardId).toMatch(/^card_/);
	});

	it("validates fields", async () => {
		await makeForm("contact-validate");
		const ip = freshIp();
		expect((await api("/api/public/forms/contact-validate", { method: "POST", ip, body: { name: "Ada" } })).status).toBe(400);
		expect((await api("/api/public/forms/contact-validate", { method: "POST", ip, body: { name: "Ada", email: "nope" } })).status).toBe(400);
		expect((await api("/api/public/forms/contact-validate", { method: "POST", ip, body: { name: "A", email: "a@b.co", topic: "Other" } })).status).toBe(400);
	});

	it("silently drops honeypot submissions", async () => {
		const { cookie } = await makeForm("contact-honeypot");
		const res = await api("/api/public/forms/contact-honeypot", { method: "POST", ip: freshIp(), body: { name: "Bot", email: "bot@spam.io", _gotcha: "http://spam" } });
		expect(res.status).toBe(200);
		const { events } = await j(await api("/api/events?category=form&q=bot%40spam.io", { cookie }));
		expect(events).toHaveLength(0);
	});

	it("rate limits submissions per IP", async () => {
		await makeForm("contact-ratelimit");
		const ip = freshIp();
		const send = () => api("/api/public/forms/contact-ratelimit", { method: "POST", ip, body: { name: "Ada", email: "ada@example.com" } });
		for (let i = 0; i < 5; i++) expect((await send()).status).toBe(200);
		const blocked = await send();
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
		// A different IP still gets through.
		expect((await api("/api/public/forms/contact-ratelimit", { method: "POST", ip: freshIp(), body: { name: "Bo", email: "bo@example.com" } })).status).toBe(200);
	});

	it("accepts urlencoded posts and 404s disabled forms", async () => {
		const { cookie, form } = await makeForm("contact-urlencoded");
		const res = await api("/api/public/forms/contact-urlencoded", {
			method: "POST",
			ip: freshIp(),
			raw: "name=Grace&email=grace%40example.com",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
		});
		expect(res.status).toBe(200);
		await api(`/api/forms/${form.id}`, { method: "PATCH", cookie, body: { enabled: false } });
		expect((await api("/api/public/forms/contact-urlencoded")).status).toBe(404);
	});

	it("rejects duplicate slugs", async () => {
		const { cookie } = await makeForm("contact-dupe");
		const dupe = await api("/api/forms", { method: "POST", cookie, body: { title: "x", slug: "contact-dupe", fields: [{ label: "A" }] } });
		expect(dupe.status).toBe(409);
	});
});
