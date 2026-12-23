/** The EmDash permissions the plugin asks for. Side-effect-free: the build config imports it. */

import type { PluginCapability } from "emdash";

const ALWAYS: PluginCapability[] = [
	"content:read",
	"content:write",
	"media:read",
	"users:read",
	"network:request",
	"email:send",
];

/**
 * For importing products: compare a sheet with changes that wait to be
 * published, and put a product in a category. EmDash 0.37 has neither and
 * refuses a plugin that asks for a permission it does not know, so its types
 * lack them too.
 */
const FROM_EMDASH_1 = [
	"content:revisions:read",
	"taxonomies:write",
] as string[] as PluginCapability[];

/**
 * Give every version you know: the one in the settings and the one installed.
 * If either lacks the two, or none is known, ask only for what every supported
 * EmDash has. A wrong version in the settings must not stop the plugin loading.
 */
export function capabilitiesFor(...versions: (string | null | undefined)[]): PluginCapability[] {
	const known = versions.filter((version) => !!version);
	const from1 = known.length > 0 && known.every((version) => !version?.startsWith("0."));
	return from1 ? [...ALWAYS, ...FROM_EMDASH_1] : [...ALWAYS];
}
