const pad = (n: number) => String(n).padStart(2, "0");

export function clockText(ms: number): string {
	const date = new Date(ms);
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function durationText(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${pad(seconds % 60)}s`;
	return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

type Notify = (message: string, level?: "info" | "warning" | "error") => void;
const TPS_NOTICE = /^(?:TPS \d+\.\d tok\/s\. )?Cache hit \d+\.\d%, \d+\.\ds$/;

/**
 * Senpi's extension contexts share a TUI notifier. Observe the builtin TPS and goal notices
 * there rather than importing their modules (private to the bundle) or duplicating their logic.
 * Keep forwarding all notices unchanged. The one combined notice at agent_settled replaces
 * the adjacent TPS line; a goal pause notice takes priority. No session/model writes.
 */
export function trackRunTime(pi: any, options: { enabled: () => boolean; now?: () => number }): void {
	const now = options.now ?? Date.now;
	let startedAt: number | undefined;
	let pending: string | undefined;
	let tpsText: string | undefined;
	let paused = false;
	let providerRetryArmed = false;
	let observer: { ui: { notify: Notify }; notify: Notify; original: Notify } | undefined;

	const unobserve = () => {
		const active = observer;
		observer = undefined;
		if (!active) return;
		try {
			if (active.ui.notify === active.notify) active.ui.notify = active.original;
		} catch {
			// stale or read-only UI
		}
	};

	const observe = (ui: { notify: Notify }) => {
		try {
			if (observer?.ui === ui && observer?.notify === ui.notify) return;
			unobserve();
			const original = ui.notify;
			const notify: Notify = function (this: unknown, message, level) {
				if (observer?.notify === notify && typeof message === "string" && (level === undefined || level === "info")) {
					if (startedAt !== undefined && TPS_NOTICE.test(message)) tpsText = message;
					if ((startedAt !== undefined || pending !== undefined) && message.startsWith("Goal paused until ")) paused = true;
				}
				return original.call(this, message, level);
			};
			ui.notify = notify;
			observer = { ui, notify, original };
		} catch {
			// Still show the time if the UI does not allow observing notices.
		}
	};

	const reset = () => {
		startedAt = pending = tpsText = undefined;
		paused = providerRetryArmed = false;
		unobserve();
	};

	pi.events?.on?.("goal_continuation_timer_state", (data: any) => {
		if (data?.armed === true && data.kind === "providerRetry") providerRetryArmed = true;
	});

	pi.on("agent_start", (_event: unknown, ctx: any) => {
		reset();
		if (!ctx?.hasUI || ctx.mode !== "tui" || !options.enabled()) return;
		startedAt = now();
		observe(ctx.ui);
	});

	pi.on("agent_end", (_event: unknown, ctx: any) => {
		if (startedAt === undefined || !ctx?.hasUI || ctx.mode !== "tui") return;
		const end = now();
		pending = `⏱ ${clockText(end)} (${durationText(end - startedAt)})`;
		// Keep observing until settled: the builtin agent_end handler can run after ours.
	});

	pi.on("agent_settled", (event: any, ctx: any) => {
		const text = [tpsText, pending].filter(Boolean).join("\n");
		const show = pending !== undefined && !paused;
		try {
			// If this UI could not be observed, avoid replacing a possible pause notice.
			const ui = ctx?.ui;
			const observing = observer?.ui === ui && observer?.notify === ui?.notify && observer !== undefined;
			if (show && (observing || !providerRetryArmed || event?.fallbackExhausted !== undefined)) {
				unobserve();
				if (ctx.hasUI && ctx.mode === "tui") ui.notify(text, "info");
			}
		} catch {
			// a stale ctx throws: there is no screen left to show it on
		} finally {
			reset();
		}
	});

	pi.on("session_shutdown", reset);
}
