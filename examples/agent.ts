// Tiny TypeScript client: heartbeat loop + task helpers with optimistic-concurrency retries.
// Run with Node 18+ (or Bun/Deno):
//   AMC_URL=https://your-worker.workers.dev AMC_API_KEY=amc_... npx tsx examples/agent.ts

const BASE = process.env.AMC_URL ?? "http://localhost:8787";
const KEY = process.env.AMC_API_KEY ?? "";
const AGENT = process.env.AGENT_NAME ?? "ts-agent";

type Card = { id: string; title: string; column: string; version: number };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(BASE + path, {
		method,
		headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw Object.assign(new Error(`${res.status} ${data.message ?? res.statusText}`), { status: res.status, data });
	return data as T;
}

export class MissionControlAgent {
	private timer?: ReturnType<typeof setInterval>;
	private state: { status: "idle" | "working"; task?: string; cardId?: string } = { status: "idle" };

	constructor(
		public name: string,
		private intervalSec = 60,
	) {}

	async start(profile: { role?: string; emoji?: string } = {}) {
		await call("POST", "/api/agents", { name: this.name, heartbeatIntervalSec: this.intervalSec, ...profile });
		await this.beat();
		this.timer = setInterval(() => this.beat().catch((e) => console.error("heartbeat failed:", e.message)), this.intervalSec * 1000);
	}

	async stop() {
		clearInterval(this.timer);
		await call("POST", `/api/agents/${encodeURIComponent(this.name)}/heartbeat`, { status: "offline" });
	}

	beat() {
		return call("POST", `/api/agents/${encodeURIComponent(this.name)}/heartbeat`, this.state);
	}

	async working(task: string, cardId?: string) {
		this.state = { status: "working", task, cardId };
		await this.beat();
	}

	async idle() {
		this.state = { status: "idle" };
		await this.beat();
	}

	createCard(title: string, column = "todo") {
		return call<{ card: Card }>("POST", "/api/cards", { title, column, assignee: this.name, agentId: this.name }).then((r) => r.card);
	}

	/** Move with automatic retry when someone else changed the card (HTTP 409). */
	async move(card: Card, column: string): Promise<Card> {
		try {
			return (await call<{ card: Card }>("POST", `/api/cards/${card.id}/move`, { version: card.version, column, agentId: this.name })).card;
		} catch (e) {
			const err = e as { status?: number; data?: { current?: Card } };
			if (err.status === 409 && err.data?.current) return this.move(err.data.current, column);
			throw e;
		}
	}

	comment(card: Card, body: string) {
		return call("POST", `/api/cards/${card.id}/comments`, { body, agentId: this.name });
	}
}

// Demo
const agent = new MissionControlAgent(AGENT, 60);
await agent.start({ role: "Example TypeScript agent", emoji: "🟦" });
let card = await agent.createCard("Summarize today's news");
await agent.working("Summarizing today's news", card.id);
card = await agent.move(card, "in_progress");
await new Promise((r) => setTimeout(r, 5000));
await agent.comment(card, "Summary ready: 5 stories, 3 action items.");
card = await agent.move(card, "review");
await agent.idle();
console.log(`Done. ${AGENT} keeps heartbeating every 60 s; Ctrl+C to stop.`);
process.on("SIGINT", async () => {
	await agent.stop();
	process.exit(0);
});
