import { motion } from "framer-motion";
import { CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { FormField } from "../../shared/types";
import { Button } from "../components/ui";

interface PublicForm {
	slug: string;
	title: string;
	description: string;
	fields: FormField[];
}

/** Public, unauthenticated form page at /f/:slug. */
export function PublicFormPage({ slug }: { slug: string }) {
	const [form, setForm] = useState<PublicForm | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "missing" | "sending" | "sent">("loading");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		fetch(`/api/public/forms/${encodeURIComponent(slug)}`)
			.then(async (r) => {
				if (!r.ok) throw new Error();
				const data = (await r.json()) as { form: PublicForm };
				setForm(data.form);
				document.title = data.form.title;
				setState("ready");
			})
			.catch(() => setState("missing"));
	}, [slug]);

	const submit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setError(null);
		setState("sending");
		const fd = new FormData(e.currentTarget);
		const body: Record<string, unknown> = {};
		for (const f of form!.fields) body[f.name] = f.type === "checkbox" ? fd.get(f.name) === "on" : (fd.get(f.name) ?? "");
		body._gotcha = fd.get("_gotcha") ?? "";
		try {
			const r = await fetch(`/api/public/forms/${encodeURIComponent(slug)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const data = (await r.json().catch(() => ({}))) as { message?: string };
			if (!r.ok) throw new Error(data.message ?? "Something went wrong");
			setState("sent");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong");
			setState("ready");
		}
	};

	return (
		<div className="relative flex min-h-full items-start justify-center overflow-hidden px-4 py-12 sm:py-20">
			<div className="floor-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_top,black,transparent_65%)]" />
			<motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="panel relative w-full max-w-lg p-7">
				{state === "loading" && <Loader2 className="mx-auto animate-spin text-ink-400" />}
				{state === "missing" && (
					<div className="text-center">
						<h1 className="text-lg font-semibold text-white">Form not found</h1>
						<p className="mt-1 text-sm text-ink-400">This form does not exist or is no longer accepting responses.</p>
					</div>
				)}
				{state === "sent" && (
					<motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="py-6 text-center">
						<CheckCircle2 className="mx-auto mb-3 text-emerald-400" size={40} />
						<h1 className="text-lg font-semibold text-white">Thanks! Your response was sent.</h1>
					</motion.div>
				)}
				{form && (state === "ready" || state === "sending") && (
					<form onSubmit={submit} className="space-y-4">
						<div className="mb-2">
							<h1 className="text-xl font-semibold text-white">{form.title}</h1>
							{form.description && <p className="mt-1 text-sm text-ink-300">{form.description}</p>}
						</div>
						{form.fields.map((f) => (
							<div key={f.name}>
								{f.type === "checkbox" ? (
									<label className="flex items-center gap-2 text-sm text-ink-200">
										<input type="checkbox" name={f.name} required={f.required} className="h-4 w-4 accent-cyan-400" />
										{f.label}
										{f.required && <span className="text-rose-300">*</span>}
									</label>
								) : (
									<>
										<label className="label" htmlFor={`f-${f.name}`}>
											{f.label}
											{f.required && <span className="text-rose-300"> *</span>}
										</label>
										{f.type === "textarea" ? (
											<textarea id={`f-${f.name}`} name={f.name} required={f.required} placeholder={f.placeholder} className="input min-h-28" maxLength={5000} />
										) : f.type === "select" ? (
											<select id={`f-${f.name}`} name={f.name} required={f.required} className="input" defaultValue="">
												<option value="" disabled>
													Choose…
												</option>
												{f.options?.map((o) => (
													<option key={o}>{o}</option>
												))}
											</select>
										) : (
											<input id={`f-${f.name}`} name={f.name} type={f.type} required={f.required} placeholder={f.placeholder} className="input" maxLength={500} />
										)}
									</>
								)}
							</div>
						))}
						{/* Honeypot: hidden from people, irresistible to bots. */}
						<div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
							<label>
								Leave this empty
								<input type="text" name="_gotcha" tabIndex={-1} autoComplete="off" />
							</label>
						</div>
						{error && <p className="text-sm text-rose-300">{error}</p>}
						<Button type="submit" variant="primary" className="w-full" disabled={state === "sending"}>
							{state === "sending" && <Loader2 size={15} className="animate-spin" />} Submit
						</Button>
					</form>
				)}
				<p className="mt-6 text-center text-[11px] text-ink-500">Powered by Agent Mission Control</p>
			</motion.div>
		</div>
	);
}
