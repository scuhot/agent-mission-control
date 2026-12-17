import { describe, expect, it } from "vitest";
import * as entry from "../worker/index";

describe("worker entry module", () => {
	it("only exports handlers and classes (workerd rejects other exports at startup)", () => {
		for (const [name, value] of Object.entries(entry)) {
			if (name === "default") expect(typeof (value as { fetch?: unknown }).fetch).toBe("function");
			else expect(typeof value, `export "${name}"`).toBe("function");
		}
	});
});
