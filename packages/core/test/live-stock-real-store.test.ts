/**
 * Runs the real-store live stock suite (live-stock-real-store.suite.ts)
 * against EmDash's own content store. The draft-staging behaviour it proves
 * against, and the plugin content API it drives, arrived in EmDash 1.6, so
 * on older EmDash versions (CI's compatibility matrix) the suite is skipped
 * rather than failing to import.
 */

import { describe, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

function installedEmDashVersion(): string | null {
	try {
		const require = createRequire(import.meta.url);
		const pkgPath = require.resolve("emdash/package.json");
		return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version ?? null;
	} catch {
		return null;
	}
}

function atLeast(version: string | null, major: number, minor: number): boolean {
	const m = version?.match(/^(\d+)\.(\d+)/);
	if (!m) return false;
	const [maj, min] = [Number(m[1]), Number(m[2])];
	return maj > major || (maj === major && min >= minor);
}

const version = installedEmDashVersion();
if (atLeast(version, 1, 6)) {
	await import("./live-stock-real-store.suite");
} else {
	describe("live stock against EmDash's real content store", () => {
		it.skip(`needs EmDash 1.6 or later (installed: ${version ?? "unknown"})`, () => {});
	});
}
