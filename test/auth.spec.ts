import { describe, expect, it } from "vitest";
import { signSession, sessionKey, verifySession } from "../worker/lib/session";
import { timingSafeEqual } from "../worker/lib/crypto";
import { PASSWORD, api, freshIp, j, login } from "./helpers";

describe("session cookies (unit)", () => {
	it("signs and verifies, rejects tampering and expiry", async () => {
		const key = await sessionKey("pw");
		const token = await signSession(key, 1_000, 60);
		expect(await verifySession(key, token, 2_000)).toMatchObject({ iat: 1_000, exp: 61_000 });
		expect(await verifySession(key, token, 61_001)).toBeNull();
		const [body, sig] = token.split(".");
		expect(await verifySession(key, `${body}x.${sig}`, 2_000)).toBeNull();
		expect(await verifySession(await sessionKey("other"), token, 2_000)).toBeNull();
		expect(await verifySession(key, "garbage", 2_000)).toBeNull();
	});

	it("SESSION_SECRET takes precedence over the derived key", async () => {
		const a = await sessionKey("pw", "explicit-secret");
		const b = await sessionKey("different-pw", "explicit-secret");
		const token = await signSession(a);
		expect(await verifySession(b, token)).not.toBeNull();
	});

	it("timingSafeEqual compares correctly", async () => {
		expect(await timingSafeEqual("abc", "abc")).toBe(true);
		expect(await timingSafeEqual("abc", "abd")).toBe(false);
		expect(await timingSafeEqual("abc", "abcd")).toBe(false);
	});
});

describe("admin auth (integration)", () => {
	it("rejects a wrong password and accepts the right one with a hardened cookie", async () => {
		const ip = freshIp();
		const bad = await api("/api/auth/login", { method: "POST", body: { password: "nope" }, ip });
		expect(bad.status).toBe(401);

		const ok = await api("/api/auth/login", { method: "POST", body: { password: PASSWORD }, ip });
		expect(ok.status).toBe(200);
		const cookie = ok.headers.get("Set-Cookie")!;
		expect(cookie).toMatch(/^amc_session=/);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("SameSite=Strict");

		const session = await j(await api("/api/auth/session", { cookie: cookie.split(";")[0] }));
		expect(session.authenticated).toBe(true);
	});

	it("protects admin routes", async () => {
		expect((await api("/api/state")).status).toBe(401);
		expect((await api("/api/keys")).status).toBe(401);
		const cookie = await login();
		expect((await api("/api/state", { cookie })).status).toBe(200);
	});

	it("requires the CSRF header and same origin for cookie-authenticated writes", async () => {
		const cookie = await login();
		const noHeader = await api("/api/keys", { method: "POST", cookie, csrf: false, body: { name: "x" } });
		expect(noHeader.status).toBe(403);
		const crossOrigin = await api("/api/keys", { method: "POST", cookie, body: { name: "x" }, headers: { Origin: "https://evil.example" } });
		expect(crossOrigin.status).toBe(403);
		const ok = await api("/api/keys", { method: "POST", cookie, body: { name: "x" }, headers: { Origin: "https://amc.example.com" } });
		expect(ok.status).toBe(201);
	});

	it("rate limits failed logins per IP", async () => {
		const ip = freshIp();
		for (let i = 0; i < 5; i++) {
			expect((await api("/api/auth/login", { method: "POST", body: { password: `wrong-${i}` }, ip })).status).toBe(401);
		}
		const blocked = await api("/api/auth/login", { method: "POST", body: { password: PASSWORD }, ip });
		expect(blocked.status).toBe(429);
		expect(blocked.headers.get("Retry-After")).toBe("900");
		// Another IP is unaffected.
		const other = await api("/api/auth/login", { method: "POST", body: { password: PASSWORD }, ip: freshIp() });
		expect(other.status).toBe(200);
	});

	it("logout clears the cookie", async () => {
		const res = await api("/api/auth/logout", { method: "POST" });
		expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
	});
});
