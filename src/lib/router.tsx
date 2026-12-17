// Minimal pathname router (no dependency). Workers Static Assets serves index.html for every SPA path.
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

const listeners = new Set<() => void>();

export function navigate(to: string, replace = false) {
	if (to === location.pathname + location.search) return;
	if (replace) history.replaceState(null, "", to);
	else history.pushState(null, "", to);
	listeners.forEach((fn) => fn());
}

export function usePath(): string {
	const [path, setPath] = useState(location.pathname);
	useEffect(() => {
		const update = () => setPath(location.pathname);
		listeners.add(update);
		window.addEventListener("popstate", update);
		return () => {
			listeners.delete(update);
			window.removeEventListener("popstate", update);
		};
	}, []);
	return path;
}

export function Link({ to, className, children, title }: { to: string; className?: string; children: ReactNode; title?: string }) {
	const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		navigate(to);
	};
	return (
		<a href={to} onClick={onClick} className={className} title={title}>
			{children}
		</a>
	);
}
