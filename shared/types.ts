// API shapes shared by the Worker and the dashboard.

export type AgentStatus = "idle" | "working" | "offline";
export type AgentHealth = "online" | "idle" | "working" | "stale" | "offline";
export type CardColumn = "backlog" | "todo" | "in_progress" | "review" | "done";
export type CardPriority = "low" | "medium" | "high" | "urgent";
export type EventCategory = "task" | "agent" | "heartbeat" | "webhook" | "form" | "auth" | "system";
export type EventLevel = "info" | "success" | "warning" | "error";
export type WebhookPreset = "none" | "stripe" | "github" | "calcom" | "hmac" | "shared_secret";
export type FormFieldType = "text" | "textarea" | "email" | "number" | "url" | "select" | "checkbox";

export interface Agent {
	id: string;
	name: string;
	role: string;
	emoji: string;
	color: string;
	status: AgentStatus;
	health: AgentHealth;
	task: string | null;
	cardId: string | null;
	message: string | null;
	heartbeatIntervalSec: number;
	lastSeen: number | null;
	desk: number;
	createdAt: number;
}

export interface Card {
	id: string;
	title: string;
	description: string;
	column: CardColumn;
	position: number;
	priority: CardPriority;
	assignee: string | null;
	labels: string[];
	source: string;
	version: number;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
	commentCount?: number;
}

export interface Comment {
	id: string;
	cardId: string;
	author: string;
	agentId: string | null;
	body: string;
	createdAt: number;
}

export interface FeedEvent {
	id: string;
	ts: number;
	iso: string;
	category: EventCategory;
	type: string;
	level: EventLevel;
	summary: string;
	agentId: string | null;
	cardId: string | null;
	actor: string | null;
	data: unknown;
}

export interface FormField {
	name: string;
	label: string;
	type: FormFieldType;
	required?: boolean;
	placeholder?: string;
	options?: string[];
}

export interface FormDef {
	id: string;
	slug: string;
	title: string;
	description: string;
	fields: FormField[];
	createCard: boolean;
	enabled: boolean;
	submissions: number;
	createdAt: number;
	updatedAt: number;
}

export interface Webhook {
	id: string;
	name: string;
	preset: WebhookPreset;
	hasSecret: boolean;
	secretPreview: string | null;
	headerName: string | null;
	createCard: boolean;
	enabled: boolean;
	deliveries: number;
	lastDeliveryAt: number | null;
	createdAt: number;
}

export interface ApiKey {
	id: string;
	name: string;
	prefix: string;
	agentId: string | null;
	createdAt: number;
	lastUsedAt: number | null;
	revokedAt: number | null;
}

export interface StateSnapshot {
	serverTime: number;
	agents: Agent[];
	cards: Card[];
	events: FeedEvent[];
}

/** Messages pushed over the dashboard WebSocket. */
export type RealtimeMessage =
	| { type: "hello"; serverTime: number }
	| { type: "event"; event: FeedEvent }
	| { type: "agent"; agent: Agent }
	| { type: "agent_deleted"; id: string }
	| { type: "card"; card: Card }
	| { type: "card_deleted"; id: string };
