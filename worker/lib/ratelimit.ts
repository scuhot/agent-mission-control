// Fixed-window rate limiter. Lives in Durable Object memory: the single object sees every
// request, so no storage writes are needed (keeps us well inside the free-tier row-write budget).
// If the object is evicted the counters reset, which is acceptable for abuse throttling.

export interface RateLimitResult {
	allowed: boolean;
	remaining: number;
	/** Milliseconds until the current window resets. */
	retryAfterMs: number;
}

export class FixedWindowLimiter {
	private windows = new Map<string, { start: number; count: number }>();

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly maxKeys = 10_000,
	) {}

	hit(key: string, now = Date.now()): RateLimitResult {
		let w = this.windows.get(key);
		if (!w || now - w.start >= this.windowMs) {
			w = { start: now, count: 0 };
			this.windows.set(key, w);
			if (this.windows.size > this.maxKeys) this.sweep(now);
		}
		w.count++;
		const retryAfterMs = w.start + this.windowMs - now;
		if (w.count > this.limit) return { allowed: false, remaining: 0, retryAfterMs };
		return { allowed: true, remaining: this.limit - w.count, retryAfterMs };
	}

	/** Check without consuming. */
	peek(key: string, now = Date.now()): boolean {
		const w = this.windows.get(key);
		if (!w || now - w.start >= this.windowMs) return true;
		return w.count < this.limit;
	}

	reset(key: string): void {
		this.windows.delete(key);
	}

	private sweep(now: number) {
		for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
		// Still too big (an attack with many keys): drop the oldest half.
		if (this.windows.size > this.maxKeys) {
			const keys = [...this.windows.keys()].slice(0, Math.floor(this.windows.size / 2));
			for (const k of keys) this.windows.delete(k);
		}
	}
}
