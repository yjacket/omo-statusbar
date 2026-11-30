// Exercise the actual installed engine's TPS extension and shared TUI notifier without a model.
// A separate process keeps the other suites' mock.module stubs out.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { trackRunTime } from "../../extension/statusbar/runtime.ts";

const omoBin = process.env.OMO_BIN;
const candidates = [
	...(omoBin ? [join(dirname(omoBin), "..", "node_modules", "@code-yeongyu", "senpi"), join(dirname(omoBin), "..", "..", "@code-yeongyu", "senpi")] : []),
	join(homedir(), ".bun", "install", "global", "node_modules", "@code-yeongyu", "senpi"),
];
const packageDir = candidates.find((dir) => existsSync(join(dir, "package.json")));
if (!packageDir) throw new Error(`senpi not found in ${candidates.join(", ")}: install omo-ai`);
const manifest = await Bun.file(join(packageDir, "package.json")).json();
const entry = manifest.exports["."].import;
const root = mkdtempSync(join(tmpdir(), "statusbar-compat-"));

try {
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(cwd);
	for (const key of ["OMO_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR"]) process.env[key] = agentDir;
	const { DefaultResourceLoader, ExtensionRunner, SessionManager } = await import(pathToFileURL(join(packageDir, entry)).href);
	const loader = new DefaultResourceLoader({
		cwd, agentDir, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(pi: any) => trackRunTime(pi, { enabled: () => true, now: () => wall })],
	});
	let wall = new Date(2026, 9, 31, 9, 0, 0).getTime();
	await loader.reload();
	const { extensions, runtime } = loader.getExtensions();
	const tps = extensions.find((ext: any) => ext.path === join(agentDir, "extensions", "tps.js"));
	const statusbar = extensions.find((ext: any) => ext.handlers.has("agent_settled") && ext.handlers.has("agent_start") && !ext.path.startsWith("<builtin:"));
	if (!tps || !statusbar) throw new Error(`TPS or statusbar not registered: ${extensions.map((ext: any) => ext.path).join(", ")}`);
	const runner = new ExtensionRunner([statusbar, tps], runtime, cwd, SessionManager.inMemory(cwd), {});
	const notices: string[] = [];
	const errors: unknown[] = [];
	runner.onError((error: unknown) => errors.push(error));
	runner.setUIContext({ notify: (text: string) => notices.push(text) }, "tui");

	let clock = 0;
	performance.now = () => clock;
	const message = {
		role: "assistant",
		content: [{ type: "text", text: "hi" }],
		usage: { input: 100, output: 60, cacheRead: 300, cacheWrite: 0 },
		stopReason: "stop",
	};
	await runner.emit({ type: "agent_start" });
	await runner.emit({ type: "message_start", message });
	clock = 100;
	await runner.emit({ type: "message_update", message, assistantMessageEvent: { type: "text_delta" } });
	clock = 700;
	await runner.emit({ type: "message_update", message, assistantMessageEvent: { type: "text_delta" } });
	clock = 1000;
	await runner.emitMessageEnd({ type: "message_end", message });
	wall += 1000;
	await runner.emit({ type: "agent_end", messages: [message] });
	await runner.emit({ type: "agent_settled" });
	console.log(JSON.stringify({ notices, errors }));
} finally {
	rmSync(root, { recursive: true, force: true });
}
