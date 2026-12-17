// SQLite schema for the MissionControl Durable Object.
// Each entry runs once, in order; the applied version is stored in `meta`.

export const MIGRATIONS: string[] = [
	// v1
	`
	CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	CREATE TABLE IF NOT EXISTS agents (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		role TEXT NOT NULL DEFAULT '',
		emoji TEXT NOT NULL DEFAULT '🤖',
		color TEXT NOT NULL DEFAULT '#22d3ee',
		status TEXT NOT NULL DEFAULT 'offline',
		task TEXT,
		card_id TEXT,
		message TEXT,
		heartbeat_interval_sec INTEGER NOT NULL DEFAULT 60,
		last_seen INTEGER,
		hb_since_summary INTEGER NOT NULL DEFAULT 0,
		desk INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS cards (
		id TEXT PRIMARY KEY,
		title TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		col TEXT NOT NULL DEFAULT 'backlog',
		position REAL NOT NULL,
		priority TEXT NOT NULL DEFAULT 'medium',
		assignee TEXT,
		labels TEXT NOT NULL DEFAULT '[]',
		source TEXT NOT NULL DEFAULT 'manual',
		version INTEGER NOT NULL DEFAULT 1,
		created_by TEXT NOT NULL DEFAULT 'admin',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS comments (
		id TEXT PRIMARY KEY,
		card_id TEXT NOT NULL,
		author TEXT NOT NULL,
		agent_id TEXT,
		body TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_comments_card ON comments(card_id, created_at);

	CREATE TABLE IF NOT EXISTS events (
		id TEXT PRIMARY KEY,
		ts INTEGER NOT NULL,
		category TEXT NOT NULL,
		type TEXT NOT NULL,
		level TEXT NOT NULL DEFAULT 'info',
		summary TEXT NOT NULL,
		agent_id TEXT,
		card_id TEXT,
		actor TEXT,
		data TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
	CREATE INDEX IF NOT EXISTS idx_events_cat_ts ON events(category, ts);
	CREATE INDEX IF NOT EXISTS idx_events_agent_ts ON events(agent_id, ts);

	CREATE TABLE IF NOT EXISTS forms (
		id TEXT PRIMARY KEY,
		slug TEXT NOT NULL UNIQUE,
		title TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		fields TEXT NOT NULL,
		create_card INTEGER NOT NULL DEFAULT 0,
		enabled INTEGER NOT NULL DEFAULT 1,
		submissions INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS webhooks (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		preset TEXT NOT NULL DEFAULT 'none',
		secret TEXT,
		header_name TEXT,
		create_card INTEGER NOT NULL DEFAULT 0,
		enabled INTEGER NOT NULL DEFAULT 1,
		deliveries INTEGER NOT NULL DEFAULT 0,
		last_delivery_at INTEGER,
		created_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS api_keys (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		prefix TEXT NOT NULL,
		hash TEXT NOT NULL UNIQUE,
		agent_id TEXT,
		created_at INTEGER NOT NULL,
		last_used_at INTEGER,
		revoked_at INTEGER
	);

	CREATE TABLE IF NOT EXISTS auth_throttle (
		key TEXT PRIMARY KEY,
		window_start INTEGER NOT NULL,
		count INTEGER NOT NULL
	);
	`,
];
