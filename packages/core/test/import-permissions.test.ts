/** The import needs two EmDash permissions that EmDash 0.37 does not know. */
import { describe, expect, it } from "bun:test";
import { capabilitiesFor } from "../src/capabilities";
import dashcommerce from "../src/index";
import { createPlugin } from "../src/sandbox-entry";

const ADDED = ["content:revisions:read", "taxonomies:write"];
const added = (capabilities: readonly string[]) =>
	ADDED.filter((name) => capabilities.includes(name));

describe("the import's permissions", () => {
	it("are asked for on EmDash 1.x", () => {
		expect(added(capabilitiesFor("1.1.0"))).toEqual(ADDED);
		expect(added(capabilitiesFor("1.8.0"))).toEqual(ADDED);
	});

	it("are left out on EmDash 0.37, which would refuse the whole plugin", () => {
		expect(added(capabilitiesFor("0.37.0"))).toEqual([]);
	});

	it("are left out when the version is not known", () => {
		expect(added(capabilitiesFor())).toEqual([]);
		expect(added(capabilitiesFor(null, undefined))).toEqual([]);
	});

	it("are left out when either the configured or the installed version lacks them", () => {
		expect(added(capabilitiesFor("1.8.0", "0.37.0"))).toEqual([]);
		expect(added(capabilitiesFor("0.37.0", "1.8.0"))).toEqual([]);
		expect(added(capabilitiesFor("1.8.0", null))).toEqual(ADDED);
	});

	it("reach the running plugin, on a version that has them", () => {
		const { version } = require("emdash/package.json") as { version: string };
		const plugin = dashcommerce();
		const options = plugin.options as { capabilities: string[] };
		const running = createPlugin(plugin.options as Parameters<typeof createPlugin>[0]);
		const expected = version.startsWith("0.") ? [] : ADDED;
		expect(added(plugin.capabilities as string[])).toEqual(expected);
		expect(added(options.capabilities)).toEqual(expected);
		expect(added(running.capabilities as string[])).toEqual(expected);
	});
});

describe("the admin menu", () => {
	it("lists the import, in the plugin and in its running form", () => {
		const entry = { path: "/import", label: "Import products", icon: "upload" };
		expect(dashcommerce().adminPages).toContainEqual(entry);
		expect(createPlugin().admin.pages).toContainEqual(entry);
	});
});
