import { useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { ToastProvider } from "./components/ui";
import { api, onUnauthorized } from "./lib/api";
import { navigate, usePath } from "./lib/router";
import { StoreProvider } from "./lib/store";
import { AgentsPage } from "./pages/Agents";
import { FeedPage } from "./pages/Feed";
import { IngestionPage } from "./pages/Ingestion";
import { IntegrationsPage } from "./pages/Integrations";
import { KanbanPage } from "./pages/Kanban";
import { LoginPage } from "./pages/Login";
import { OfficePage } from "./pages/Office";
import { PublicFormPage } from "./pages/PublicForm";

type AuthState = "loading" | "in" | "out" | "unconfigured";

export function App() {
	const path = usePath();

	// Public form pages need no session.
	const formMatch = /^\/f\/([^/]+)\/?$/.exec(path);
	if (formMatch) return <PublicFormPage slug={decodeURIComponent(formMatch[1])} />;

	return (
		<ToastProvider>
			<Dashboard path={path} />
		</ToastProvider>
	);
}

function Dashboard({ path }: { path: string }) {
	const [auth, setAuth] = useState<AuthState>("loading");

	useEffect(() => {
		api<{ authenticated: boolean; configured: boolean }>("/api/auth/session")
			.then((s) => setAuth(!s.configured ? "unconfigured" : s.authenticated ? "in" : "out"))
			.catch(() => setAuth("out"));
		return onUnauthorized(() => setAuth("out"));
	}, []);

	useEffect(() => {
		if (auth === "out" && path !== "/login") navigate("/login", true);
		if (auth === "in" && path === "/login") navigate("/", true);
	}, [auth, path]);

	if (auth === "loading") return <div className="flex h-full items-center justify-center text-sm text-ink-400">Loading…</div>;
	if (auth !== "in") return <LoginPage unconfigured={auth === "unconfigured"} onLogin={() => setAuth("in")} />;

	let page;
	if (path.startsWith("/kanban")) page = <KanbanPage />;
	else if (path.startsWith("/feed")) page = <FeedPage />;
	else if (path.startsWith("/agents")) page = <AgentsPage />;
	else if (path.startsWith("/ingestion")) page = <IngestionPage />;
	else if (path.startsWith("/integrations")) page = <IntegrationsPage />;
	else page = <OfficePage />;

	return (
		<StoreProvider>
			<Layout path={path} onLogout={() => setAuth("out")}>
				{page}
			</Layout>
		</StoreProvider>
	);
}
