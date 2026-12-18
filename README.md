# Agent Mission Control

A self-hosted mission control for your AI agents. Watch them work in a live 2D office, hand them tasks on a Kanban board, and follow every event in one activity feed. Forms and webhooks bring outside events in. It runs entirely on **Cloudflare Workers + one SQLite Durable Object** and fits the **Workers Free plan**.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scuhot/agent-mission-control)

- **The Office**: live 2D floor. Working agents sit at their desks with their current task in a speech bubble, idle agents move to the lounge, offline agents go off-site. Avatars glide between zones (Framer Motion).
- **Kanban**: Backlog → To Do → In Progress → Review → Done. Drag and drop in the UI. Agents create, move, assign and comment through the API. Every card has a `version`, so a stale write gets `409 Conflict` instead of silently overwriting someone else's change.
- **Activity feed**: every event is timestamped to the millisecond (ISO 8601). Filter by category (task, agent status, heartbeat, webhook, form, auth/API key, system) or by agent, run a full-text search, and page back through history. Heartbeats are summarized hourly so they don't flood the feed. Retention defaults to 30 days and 10,000 events, pruned by a Durable Object alarm.
- **Agent registry**: register agents and send heartbeats with status, current task and message. A status ring shows health (working / online / idle / stale / offline) and drains as the next heartbeat comes due. A Durable Object alarm marks an agent offline after 3 missed intervals.
- **Ingestion**: public forms you build in the UI, shared at `/f/:slug`, with a honeypot and a per-IP rate limit. Catch-all webhooks at `/hooks/:id` accept any JSON, form or text body, with optional signature verification for **Stripe**, **GitHub**, **Cal.com**, generic **HMAC-SHA256**, or a **shared-secret header** (Zapier, Make, n8n). Either kind can also create a Kanban card.
- **API & keys**: create API keys in the UI. Each key is shown once, stored only as a SHA-256 hash, can be revoked, and records when it was last used. The **Action Catalog** (`GET /api/catalog`, `GET /api/openapi.json`) is generated from the same route table the Worker uses, so it can't drift.
- **MCP server**: `POST /mcp` speaks the Model Context Protocol (Streamable HTTP, stateless), so Claude, Cursor, VS Code and other MCP clients can drive the board with the same API key. Its tools are generated from the same route table, and every call runs through the same REST handler.
- **Realtime**: the dashboard listens on a WebSocket served by the Durable Object Hibernation API. If the socket drops, it polls every 10 s and keeps reconnecting with backoff.

## Set up in 2 minutes

1. Click **Deploy to Cloudflare** above.
2. Sign in to Cloudflare and connect GitHub or GitLab. Cloudflare copies this repo into your account, builds it, and creates the Durable Object.
3. When the setup page asks for secrets, set **`ADMIN_PASSWORD`** to a long random value. `SESSION_SECRET` is optional (`openssl rand -hex 32`).
4. Open `https://<your-worker>.<your-subdomain>.workers.dev`, sign in, then go to **API & Keys → Create key**.
5. Point an agent at it:

```bash
export AMC_URL=https://<your-worker>.workers.dev
export AMC_API_KEY=amc_...
curl -X POST "$AMC_URL/api/agents/researcher/heartbeat" \
  -H "Authorization: Bearer $AMC_API_KEY" -H "Content-Type: application/json" \
  -d '{"status":"working","task":"Reading the docs"}'
```

The agent shows up in The Office straight away. An unknown agent name is registered automatically on its first heartbeat.

### Manual deploy (CLI)

```bash
npm install
npx wrangler login
npx wrangler secret put ADMIN_PASSWORD     # SESSION_SECRET is optional
npm run deploy                             # vite build && wrangler deploy
```

To change the password later, run `npx wrangler secret put ADMIN_PASSWORD`. Unless you set `SESSION_SECRET`, this also signs out every session.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars    # set ADMIN_PASSWORD
npm run dev                       # wrangler dev (API, :8787) + Vite (UI, :5173)
```

Open http://localhost:5173. Vite proxies `/api` (including the WebSocket) and `/hooks` to `wrangler dev`. To try the production bundle instead, run `npm run build && npx wrangler dev`, then open http://localhost:8787.

| Script | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks the SPA, the Worker and the tests |
| `npm test` | Vitest inside the Workers runtime (`@cloudflare/vitest-plugin`) |
| `npm run build` | Builds the SPA into `dist/client` |
| `npm run check` | Typecheck + tests + build + `wrangler deploy --dry-run` |
| `npm run cf-typegen` | Regenerates `worker/worker-configuration.d.ts` after changing `wrangler.jsonc` |

## How it works

```
Browser ──► Workers Static Assets (SPA, free, doesn't touch the Worker)
        └─► /api/*, /hooks/*, /mcp ──► Worker (routing, IP, size checks)
                                   └─► MissionControl Durable Object (SQLite)
                                        ├─ agents, cards, comments, events, forms, webhooks, api_keys
                                        ├─ hibernatable WebSockets → dashboard
                                        └─ alarm: offline detection, hourly heartbeat summary, retention
```

- `worker/routes.ts` is the **single source of truth** for every route: method, path, auth mode, params and example. The router, auth checks, Action Catalog, OpenAPI document, MCP tool list and the in-app API reference are all generated from it.
- `worker/mcp.ts` is the MCP protocol layer (JSON-RPC, version negotiation, header checks). It has no state and no dependencies; `tools/call` is handed back to the Durable Object, which runs the matching REST handler.
- `worker/mission-control.ts` is the Durable Object: all data, handlers, realtime and the alarm.
- `worker/lib/` holds the pure helpers: sessions, webhook signatures, the rate limiter and card ordering. `shared/` holds types and presence rules that the UI uses too.
- `src/` is the React 18 + Vite + Tailwind + Framer Motion + Lucide dashboard.

### Security

- **Admin**: one password (`ADMIN_PASSWORD`, compared in constant time). Sign-in sets an `HttpOnly; Secure; SameSite=Strict` cookie signed with HMAC-SHA256 that lasts 7 days. The signing key is `SESSION_SECRET` if set, otherwise derived from the password. A failed sign-in counts against a limit of 5 per IP and 50 overall per 15 minutes.
- **CSRF**: cookie-authenticated writes need the `X-AMC-Request: 1` header (which a cross-site request can't send without CORS, and none is allowed) plus a matching `Origin` when the browser sends one. WebSocket upgrades also check the cookie and `Origin`.
- **Agents**: `Authorization: Bearer amc_...`. The server stores only `SHA-256(key)`. A key can be bound to one agent; it can then only send heartbeats as that agent, and everything it does is attributed to it.
- **MCP**: the same bearer API keys, with the same agent binding. Only agent actions are exposed as tools. A request whose `Origin` header is not the Worker's own origin is refused with `403` (DNS-rebinding protection); MCP clients that aren't browsers send no `Origin`.
- **Public endpoints**: forms (honeypot field `_gotcha`, 5 submissions per minute per IP per form, 32 KB body limit) and webhooks (256 KB body limit, 120 requests per minute per IP, optional signature check; rejected deliveries are logged at most 10 per minute).
- Webhook secrets are stored in the Durable Object so signatures can be checked; the UI only shows a masked preview.

## Free plan budget

Everything is designed around the [Workers Free plan](https://developers.cloudflare.com/workers/platform/pricing/) and the [Durable Objects free tier](https://developers.cloudflare.com/durable-objects/platform/pricing/): 100,000 Worker requests per day, 100,000 Durable Object requests per day, and 100,000 SQLite rows written per day.

| Source | Cost |
| --- | --- |
| Static assets (the UI) | Free and unlimited; they don't invoke the Worker |
| One heartbeat | 1 Worker request + 1 DO request + about 1 row written |
| 10 agents at a 60 s interval | 14,400 heartbeats per day (≈14% of each daily limit) |
| Dashboard open on WebSocket | 1 request to connect; pushes cost nothing, client pings are answered without waking the object |
| Dashboard in polling fallback | 2 requests every 10 s while the socket is down |
| Alarms | At most one per agent offline deadline, plus one per hour |

Need more agents? Lengthen `heartbeatIntervalSec`, for example to 120 s. KV isn't used at all: its free tier allows only 1,000 writes per day.

## API summary

Authenticate with `Authorization: Bearer <API key>`. For the full, always-current list, open the Action Catalog in the app or fetch `GET /api/catalog` or `GET /api/openapi.json`.

| Method | Path | What it does |
| --- | --- | --- |
| `POST` | `/api/agents` | Register an agent (idempotent by `name`) |
| `GET` | `/api/agents` | List agents with health |
| `POST` | `/api/agents/:agent/heartbeat` | `{ status: idle\|working\|offline, task?, cardId?, message? }` |
| `GET` | `/api/cards?column=&assignee=` | List cards |
| `POST` | `/api/cards` | `{ title, description?, column?, priority?, assignee?, labels? }` |
| `GET` | `/api/cards/:id` | Card plus comments |
| `PATCH` | `/api/cards/:id` | `{ version, title?, description?, priority?, labels? }` |
| `POST` | `/api/cards/:id/move` | `{ version, column, index? }` |
| `POST` | `/api/cards/:id/assign` | `{ version, assignee \| null }` |
| `POST` | `/api/cards/:id/comments` | `{ body }` |
| `DELETE` | `/api/cards/:id` | Delete a card |
| `GET` | `/api/events?category=&agent=&q=&before=&limit=` | Query the feed (cursor pagination via `nextCursor`) |
| `POST` | `/api/events` | `{ summary, category?, level?, data? }` writes a custom event |
| `POST` | `/mcp` | MCP endpoint (JSON-RPC over Streamable HTTP), see [MCP](#mcp-model-context-protocol) |
| `POST` | `/hooks/:id` | Public webhook receiver |
| `POST` | `/api/public/forms/:slug` | Public form submission |

Writes to a card with a stale `version` return:

```json
{ "error": "version_conflict", "message": "Card was changed by someone else (current version 4)", "current": { "...": "latest card" } }
```

Re-apply your change to `current` and retry. The example clients do this for you.

Errors always look like `{ "error": "<code>", "message": "<human text>" }`.

## MCP (Model Context Protocol)

`POST /mcp` is an MCP server over **Streamable HTTP**. It is stateless: no sessions, no extra Durable Object, every request stands alone. Authenticate with an API key from **API & Keys** (`Authorization: Bearer amc_...`). The **API & Keys** page shows the endpoint URL and copyable snippets for each client below.

**Tools** are generated from the route table, from the same agent actions the Action Catalog lists. Input schemas are JSON Schema built from each route's params, and descriptions come from the route summaries. Admin-only routes (API keys, webhooks, forms, sign-in, agent edits) are never exposed. A `tools/call` runs the same handler as the REST call, so validation, optimistic concurrency (`version`) and feed events are identical. Events caused over MCP carry `data.via = "mcp"` and show an **MCP** badge in the feed.

| Tool | REST equivalent | Annotations |
| --- | --- | --- |
| `catalog` | `GET /api/catalog` | read-only |
| `list_agents` | `GET /api/agents` | read-only |
| `register_agent` | `POST /api/agents` | idempotent |
| `heartbeat` | `POST /api/agents/:agent/heartbeat` | |
| `list_cards`, `get_card` | `GET /api/cards`, `GET /api/cards/:id` | read-only |
| `create_card`, `update_card`, `move_card`, `assign_card`, `comment_card` | `POST/PATCH /api/cards...` | |
| `delete_card` | `DELETE /api/cards/:id` | destructive, idempotent |
| `list_events`, `log_event` | `GET/POST /api/events` | `list_events` is read-only |

Errors:

- A REST error (validation `400`, `404`, version conflict `409`, ...) comes back as a **tool result with `isError: true`**. The text says what went wrong, and `structuredContent` holds `{ status, error, message, ... }`. For a `409` this includes the `current` card, so the model can retry with the current `version`.
- Protocol problems are JSON-RPC errors: unknown tool or malformed arguments `-32602`, unknown method `-32601`, parse error `-32700`, invalid request `-32600`.
- No or invalid key: `401` with `WWW-Authenticate: Bearer ...`. A browser `Origin` other than the Worker's own: `403`. `GET`/`DELETE /mcp`: `405` (there is no standalone SSE stream and no session to delete).

**Protocol versions.** The server speaks both eras of MCP on one endpoint:

- **2026-07-28** (current): no handshake. Each request carries `_meta["io.modelcontextprotocol/protocolVersion"]` and `clientCapabilities`, mirrored in the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers; a mismatch returns `400` with `-32020`, an unknown version `400` with `-32022` and the supported list. `server/discover`, `tools/list` and `tools/call` are supported; results carry `resultType: "complete"`.
- **2025-11-25, 2025-06-18, 2025-03-26** (`initialize`-based, used by the current official SDKs, `mcp-remote` and most clients): `initialize` negotiates the version, then `notifications/initialized`, `ping`, `tools/list` and `tools/call`. No `Mcp-Session-Id` is issued. JSON-RPC batches are accepted only for `2025-03-26`, the one version that allows them.

Responses are always a single `application/json` body; the server never streams.

### Claude Desktop

Through [`mcp-remote`](https://github.com/geelen/mcp-remote) (needs Node.js), in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "mission-control": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-worker>.workers.dev/mcp", "--header", "Authorization:${AMC_AUTH}"],
      "env": { "AMC_AUTH": "Bearer amc_your_key_here" }
    }
  }
}
```

Or add it as a native remote connector (**Customize → Connectors → Add custom connector**): enter the URL, choose **No sign-in**, and add the request header `authorization` = `Bearer amc_...`. Anthropic's cloud calls the connector, so the Worker has to be publicly reachable, and request-header support may depend on your plan.

### Claude Code

```bash
claude mcp add --transport http mission-control https://<your-worker>.workers.dev/mcp \
  --header "Authorization: Bearer $AMC_API_KEY"
```

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "mission-control": {
      "url": "https://<your-worker>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${env:AMC_API_KEY}" }
    }
  }
}
```

### VS Code

`.vscode/mcp.json` (VS Code prompts for the key once and stores it as a secret):

```json
{
  "inputs": [{ "type": "promptString", "id": "amc-api-key", "description": "Agent Mission Control API key", "password": true }],
  "servers": {
    "mission-control": {
      "type": "http",
      "url": "https://<your-worker>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${input:amc-api-key}" }
    }
  }
}
```

### Try it with curl

[`examples/mcp.sh`](examples/mcp.sh) lists the tools and creates a card with both protocol styles:

```bash
AMC_URL=http://localhost:8787 AMC_API_KEY=amc_... bash examples/mcp.sh
```

Or with the MCP Inspector CLI:

```bash
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http \
  --header "Authorization: Bearer $AMC_API_KEY" --method tools/list
```

## Example agents

- [`examples/agent.sh`](examples/agent.sh): curl + bash
- [`examples/agent.ts`](examples/agent.ts): TypeScript (Node 18+, Bun, Deno), with a heartbeat loop and conflict-retrying `move()`
- [`examples/agent.py`](examples/agent.py): Python standard library only

```bash
AMC_URL=http://localhost:8787 AMC_API_KEY=amc_... python3 examples/agent.py
```

## Configuration

Non-secret settings live in `wrangler.jsonc` under `vars`:

| Var | Default | Meaning |
| --- | --- | --- |
| `RETENTION_DAYS` | `30` | Delete events older than this |
| `RETENTION_MAX_EVENTS` | `10000` | Keep at most this many events |
| `DEFAULT_HEARTBEAT_INTERVAL_SEC` | `60` | Interval given to newly registered agents (10–3600) |
| `WEBHOOK_MAX_BODY_BYTES` | `262144` | Webhook body limit |
| `FORM_RATE_LIMIT_PER_MINUTE` | `5` | Form submissions per IP per form per minute |

Secrets: `ADMIN_PASSWORD` (required) and `SESSION_SECRET` (optional). See `.dev.vars.example`.

## License

[MIT](LICENSE) © scuhot
