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

/** Without a known version, ask only for what every supported EmDash has. */
export function capabilitiesFor(emdashVersion?: string | null): PluginCapability[] {
	const from1 = emdashVersion ? !emdashVersion.startsWith("0.") : false;
	return from1 ? [...ALWAYS, ...FROM_EMDASH_1] : [...ALWAYS];
}
