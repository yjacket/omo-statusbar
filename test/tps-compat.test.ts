import { expect, test } from "bun:test";
import { join } from "node:path";

test("compat: the installed senpi's native TPS notice gets the display-only run time", async () => {
	const proc = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "tps-compat.ts")], {
		env: process.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	expect(stderr).toBe("");
	expect(code).toBe(0);
	const { notices, errors } = JSON.parse(stdout.trim().split("\n").at(-1) as string);
	const tps = "TPS 100.0 tok/s. Cache hit 75.0%, 1.0s";
	expect(errors).toEqual([]);
	expect(notices).toEqual([tps, `${tps}\n⏱ 09:00:01 (1s)`]);
}, 60_000);
