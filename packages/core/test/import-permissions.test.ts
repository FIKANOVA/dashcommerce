/** The import needs two EmDash permissions that EmDash 0.37 does not know. */
import { describe, expect, it } from "bun:test";
import dashcommerce from "../src/index";
import { createPlugin } from "../src/sandbox-entry";

const ADDED = ["content:revisions:read", "taxonomies:write"];
const asked = (emdashVersion?: string) => {
	const plugin = dashcommerce(emdashVersion ? { emdashVersion } : {});
	const options = plugin.options as { capabilities: string[] };
	expect(options.capabilities).toEqual(plugin.capabilities as string[]);
	return ADDED.filter((name) => options.capabilities.includes(name));
};

describe("the import's permissions", () => {
	it("are asked for on EmDash 1.x", () => {
		expect(asked("1.1.0")).toEqual(ADDED);
		expect(asked("1.8.0")).toEqual(ADDED);
	});

	it("are left out on EmDash 0.37, which would refuse the whole plugin", () => {
		expect(asked("0.37.0")).toEqual([]);
	});

	it("reach the running plugin, on a version that has them", () => {
		const { version } = require("emdash/package.json") as { version: string };
		const plugin = dashcommerce({ emdashVersion: version });
		const running = createPlugin(plugin.options as Parameters<typeof createPlugin>[0]);
		const expected = version.startsWith("0.") ? [] : ADDED;
		expect(ADDED.filter((name) => (running.capabilities as string[]).includes(name))).toEqual(expected);
	});
});

describe("the admin menu", () => {
	it("lists the import, in the plugin and in its running form", () => {
		const entry = { path: "/import", label: "Import products", icon: "upload" };
		expect(dashcommerce().adminPages).toContainEqual(entry);
		expect(createPlugin().admin.pages).toContainEqual(entry);
	});
});
