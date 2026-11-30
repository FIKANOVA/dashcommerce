/**
 * Set-up mistakes the Shipping page warns about, worked out from the zones
 * and methods it already loads.
 */

import type { ShippingMethod, ShippingZone } from "../types";

/**
 * Countries that appear only in zones limited by region, area or postcode:
 * shoppers elsewhere in those countries see no shipping options. None when
 * a country-wide zone or an "everywhere" zone (one with no locations)
 * covers them.
 */
export function partlyCoveredCountries(zones: ShippingZone[]): string[] {
	if (zones.some((z) => z.locations.length === 0)) return [];
	const limited = new Set<string>();
	const whole = new Set<string>();
	for (const zone of zones) {
		for (const l of zone.locations) {
			const narrowed =
				(l.regions?.length ?? 0) > 0 || (l.postcodes?.length ?? 0) > 0 || (l.areas?.length ?? 0) > 0;
			(narrowed ? limited : whole).add(l.country);
		}
	}
	return [...limited].filter((c) => !whole.has(c)).sort();
}

/**
 * Names shared by two or more of a zone's methods (ignoring case and
 * surrounding spaces), as the first one is written. Disabled methods
 * aren't offered, so they don't count.
 */
export function duplicateMethodNames(methods: ShippingMethod[]): string[] {
	const seen = new Map<string, { name: string; count: number }>();
	for (const m of methods) {
		if (!m.enabled) continue;
		const name = m.title.trim();
		const key = name.toLowerCase();
		const entry = seen.get(key);
		if (entry) entry.count++;
		else seen.set(key, { name, count: 1 });
	}
	return [...seen.values()].filter((e) => e.count > 1).map((e) => e.name);
}
