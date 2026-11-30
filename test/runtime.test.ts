import { describe, expect, mock, test } from "bun:test";
import { clockText, durationText, trackRunTime } from "../extension/statusbar/runtime.ts";

const TPS = "TPS 42.0 tok/s. Cache hit 75.0%, 3.0s";
const PAUSE = "Goal paused until tomorrow: the provider cannot serve before then.";
const TIME = "⏱ 09:00:12 (12s)";
const at = (s: number) => new Date(2026, 9, 31, 9, 0, s).getTime();

function setup({ enabled = true, mode = "tui", frozen = false } = {}) {
	const handlers = new Map<string, (event: unknown, ctx: any) => void>();
	const channels = new Map<string, (data: unknown) => void>();
	const original = mock((_message: string, _level?: "info" | "warning" | "error") => {});
	const ui = { notify: original };
	if (frozen) Object.freeze(ui);
	let time = at(0);
	trackRunTime({
		on: (name: string, handler: any) => handlers.set(name, handler),
		events: { on: (name: string, handler: any) => channels.set(name, handler) },
	}, { enabled: () => enabled, now: () => time });
	// Senpi creates distinct handler contexts with the same ui object.
	const fire = (name: string, event: unknown = {}) => handlers.get(name)?.(event, { ui, mode, hasUI: true });
	const arm = (kind = "providerRetry", armed = true) => channels.get("goal_continuation_timer_state")?.({ armed, kind });
	const end = () => { time = at(12); fire("agent_end"); };
	return { ui, original, fire, arm, end };
}

describe("formats", () => {
	test("local end time as HH:MM:SS", () => {
		expect(clockText(new Date(2026, 9, 31, 9, 5, 7).getTime())).toBe("09:05:07");
		expect(clockText(new Date(2026, 9, 31, 23, 59, 59).getTime())).toBe("23:59:59");
	});

	test("duration in seconds, then minutes and seconds, then hours and minutes", () => {
		for (const [ms, text] of [[0, "0s"], [12_999, "12s"], [59_999, "59s"], [60_000, "1m 00s"],
			[192_000, "3m 12s"], [3_599_999, "59m 59s"], [3_600_000, "1h 00m"], [3_900_000, "1h 05m"], [-5, "0s"]] as const) {
			expect(durationText(ms)).toBe(text);
		}
	});
});

describe("trackRunTime", () => {
	test.each([TPS, "Cache hit 0.0%, 0.1s"])("combines a late native notice %s at settle", (text) => {
		const { ui, original, fire, end } = setup();
		fire("agent_start");
		end();
		expect(original).not.toHaveBeenCalled();
		ui.notify(text, "info");
		expect(original.mock.calls).toEqual([[text, "info"]]);
		fire("agent_settled");
		expect(original.mock.calls).toEqual([[text, "info"], [`${text}\n${TIME}`, "info"]]);
		expect(ui.notify).toBe(original);
	});

	test("preserves a provider pause notice and resets for the next run", () => {
		const { ui, original, fire, arm, end } = setup();
		fire("agent_start");
		end();
		arm();
		ui.notify(PAUSE, "info");
		fire("agent_settled");
		expect(original.mock.calls).toEqual([[PAUSE, "info"]]);
		fire("agent_start");
		end();
		fire("agent_settled");
		expect(original).toHaveBeenLastCalledWith("⏱ 09:00:12 (0s)", "info");
	});

	test.each([
		["bare limit", "providerRetry", true, {}],
		["exhausted fallback", "providerRetry", true, { fallbackExhausted: { resumeAt: 1 } }],
		["disarmed provider retry", "providerRetry", false, {}],
		["other timer", "monitor", true, {}],
	] as const)("%s does not hide the time without a pause notice", (_label, kind, armed, event) => {
		const { original, fire, arm, end } = setup();
		fire("agent_start");
		end();
		arm(kind, armed);
		fire("agent_settled", event);
		expect(original.mock.calls).toEqual([[TIME, "info"]]);
	});

	test("no native TPS still shows time, and unrelated notices are not copied", () => {
		const { ui, original, fire, end } = setup();
		fire("agent_start");
		end();
		ui.notify(TPS, "warning");
		ui.notify("unrelated info", "info");
		fire("agent_settled");
		expect(original.mock.calls).toEqual([[TPS, "warning"], ["unrelated info", "info"], [TIME, "info"]]);
	});

	test("a read-only notifier still gets time, except when a possible provider pause must be preserved", () => {
		for (const [armed, exhausted, expected] of [[false, false, 1], [true, false, 0], [true, true, 1]] as const) {
			const { original, fire, arm, end } = setup({ frozen: true });
			fire("agent_start");
			end();
			arm("providerRetry", armed);
			fire("agent_settled", exhausted ? { fallbackExhausted: {} } : {});
			expect(original).toHaveBeenCalledTimes(expected);
		}
	});

	test("shows nothing when the extension did not see the start", () => {
		const { original, fire, end } = setup();
		end();
		fire("agent_settled");
		expect(original).not.toHaveBeenCalled();
	});

	test("a continuing run discards the earlier line and captured text", () => {
		const { ui, original, fire, end } = setup();
		fire("agent_start");
		ui.notify(TPS, "info");
		end();
		fire("agent_start");
		end();
		fire("agent_settled");
		expect(original.mock.calls).toEqual([[TPS, "info"], ["⏱ 09:00:12 (0s)", "info"]]);
	});

	test.each([{ enabled: false }, { mode: "rpc" }])("does not observe or show time with %o", (options) => {
		const { ui, original, fire, end } = setup(options);
		fire("agent_start");
		expect(ui.notify).toBe(original);
		end();
		fire("agent_settled");
		expect(original).not.toHaveBeenCalled();
	});

	test("shutdown removes the wrapper and pending time", () => {
		const { ui, original, fire, end } = setup();
		fire("agent_start");
		end();
		fire("session_shutdown");
		expect(ui.notify).toBe(original);
		fire("agent_settled");
		expect(original).not.toHaveBeenCalled();
	});

	test("a stale ctx at agent_settled does not throw", () => {
		const { original, fire, end } = setup();
		original.mockImplementation(() => { throw new Error("stale"); });
		fire("agent_start");
		end();
		expect(() => fire("agent_settled")).not.toThrow();
	});
});
