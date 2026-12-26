/**
 * Vendor shipping.
 *
 * A vendor ships their own physical lines for one fee per order, set by the
 * rule that covers the shopper's country. A rule may list places in the
 * country with their own fee: an area wins over its region, and the rule's
 * fee covers everywhere else. The store's zones and methods cover the
 * platform's own lines only.
 */

import type { PluginContext } from "emdash";
import { getCountryName } from "../astro/countries";
import { REGION_TABLE, regionCode, regionLabel, regionName } from "../data/regions";
import { money } from "../money";
import { areaError, areaKey, areaMatches, tidyArea } from "../shipping/areas";
import type {
	Address,
	CartLineItem,
	CartState,
	VendorShippingFee,
	VendorShippingPlace,
	VendorShippingRule,
} from "../types";
import { getVendor } from "./onboarding";
import { isMarketplace } from "./readiness";

/** The currencies a shipping rule may carry a fee in: the store's enabled ones. */
export async function storeCurrencies(ctx: PluginContext): Promise<string[]> {
	const enabled = await ctx.kv.get<string[]>("settings:enabledCurrencies");
	return enabled?.length
		? enabled
		: [(await ctx.kv.get<string>("settings:defaultCurrency")) ?? "USD"];
}

/** Most places one vendor may list, over all their rules. */
export const PLACES_MAX = 300;

/** `raw` as a fee map, or what is wrong with it, for a message starting with `at`. */
function parseFee(
	raw: unknown,
	currencies: readonly string[],
	at: string,
	mayBeEmpty = false,
): { fee: Record<string, number> } | { error: string } {
	const fees = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw) : [];
	if (fees.length === 0 && !mayBeEmpty) return { error: `${at} needs at least one fee` };
	for (const [currency, fee] of fees) {
		if (!currencies.includes(currency)) {
			return {
				error: `${at}: ${currency} is not one of the store's currencies (${currencies.join(", ")})`,
			};
		}
		if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0) {
			return {
				error: `${at}: the ${currency} fee must be a whole number of minor units, 0 or more`,
			};
		}
	}
	return { fee: Object.fromEntries(fees) };
}

/** The region's code when the country's list knows it, else "". */
function knownRegion(country: string, value: unknown): string {
	const code = regionCode(country, typeof value === "string" ? value : "");
	return REGION_TABLE[country]?.regions.some((r) => r.code === code) ? code : "";
}

/** "Westlands, Nairobi City", or "Nairobi City" for a whole region. */
function placeName(country: string, place: Pick<VendorShippingPlace, "region" | "area">): string {
	const region = regionName(country, place.region);
	return place.area ? `${place.area}, ${region}` : region;
}

function parsePlaces(
	input: unknown,
	countries: readonly string[],
	currencies: readonly string[],
	at: string,
): { places: VendorShippingPlace[] } | { error: string } {
	if (input === undefined || input === null) return { places: [] };
	if (!Array.isArray(input)) return { error: `${at}: places must be a list` };
	if (input.length === 0) return { places: [] };
	const [country] = countries;
	if (!country || countries.length > 1) {
		return { error: `${at}: a rule with places can cover one country only` };
	}
	const table = REGION_TABLE[country];
	if (!table) return { error: `${at}: ${country} has no list of regions to choose places from` };
	const seen = new Set<string>();
	const places: VendorShippingPlace[] = [];
	for (const [index, raw] of input.entries()) {
		const here = `${at}, place ${index + 1}`;
		const row = (raw ?? {}) as { region?: unknown; area?: unknown; fee?: unknown };
		const region = knownRegion(country, row.region);
		if (!region) {
			return {
				error: `${here}: ${JSON.stringify(row.region ?? "")} is not a ${table.label.toLowerCase()} in ${getCountryName(country)}`,
			};
		}
		if (row.area !== undefined && row.area !== null && typeof row.area !== "string") {
			return { error: `${here}: area must be text` };
		}
		const problem = areaError(row.area ?? "");
		if (problem) return { error: `${here}: the area ${problem}` };
		const area = tidyArea(row.area ?? "");
		const place = { region, ...(area ? { area } : {}) };
		const key = `${region}|${areaKey(area)}`;
		if (seen.has(key)) {
			return { error: `${here}: ${placeName(country, place)} is listed more than once` };
		}
		seen.add(key);
		const parsed = parseFee(row.fee, currencies, here);
		if ("error" in parsed) return parsed;
		places.push({ ...place, fee: parsed.fee });
	}
	return { places };
}

/**
 * Check rules before they are stored on a vendor. Returns the rules to
 * store, or a message saying which rule is wrong.
 */
export function parseShippingRules(
	input: unknown,
	currencies: readonly string[],
): { rules: VendorShippingRule[] } | { error: string } {
	if (!Array.isArray(input)) return { error: "shippingRules must be a list of rules" };
	const seen = new Set<string>();
	const rules: VendorShippingRule[] = [];
	let placeCount = 0;
	for (const [index, raw] of input.entries()) {
		const at = `Shipping rule ${index + 1}`;
		const rule = (raw ?? {}) as { countries?: unknown; fee?: unknown; places?: unknown };
		if (!Array.isArray(rule.countries) || rule.countries.length === 0) {
			return { error: `${at} needs at least one country` };
		}
		for (const country of rule.countries) {
			if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) {
				return {
					error: `${at}: ${JSON.stringify(country)} is not a two-letter upper-case country code`,
				};
			}
			if (seen.has(country)) return { error: `${at}: ${country} is listed more than once` };
			seen.add(country);
		}
		if (Array.isArray(rule.places)) placeCount += rule.places.length;
		if (placeCount > PLACES_MAX) return { error: `A vendor can have up to ${PLACES_MAX} places` };
		const parsed = parsePlaces(rule.places, rule.countries, currencies, at);
		if ("error" in parsed) return parsed;
		const { places } = parsed;
		// With places listed, no fee means the vendor ships nowhere else.
		const fee = parseFee(rule.fee, currencies, at, places.length > 0);
		if ("error" in fee) return fee;
		rules.push({
			countries: [...rule.countries],
			fee: fee.fee,
			...(places.length > 0 ? { places } : {}),
		});
	}
	return { rules };
}

/**
 * The lines the store's own zones and methods ship: its own, and where there
 * is no marketplace the vendors' too.
 */
export async function platformShippedItems(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<CartLineItem[]> {
	return (await isMarketplace(ctx)) ? items.filter((item) => !item.vendorId) : items;
}

/** Each vendor's physical lines, when vendors ship their own. */
async function vendorPhysicalLines(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<Map<string, CartLineItem[]>> {
	const groups = new Map<string, CartLineItem[]>();
	if (!(await isMarketplace(ctx))) return groups;
	for (const item of items) {
		if (!item.vendorId || item.isDigital) continue;
		groups.set(item.vendorId, [...(groups.get(item.vendorId) ?? []), item]);
	}
	return groups;
}

/** A rule or place with no fee in `currency` does not apply in that currency. */
function feeIn(source: { fee?: Record<string, number> } | undefined, currency: string) {
	const fee = source?.fee?.[currency];
	return typeof fee === "number" && Number.isSafeInteger(fee) && fee >= 0 ? fee : null;
}

/**
 * What `rule` charges to ship to `address`: a fee, with the place it was
 * matched to; "region_needed" when it goes by place and the address has no
 * known region; or null when the vendor does not ship there.
 *
 * The most specific place decides on its own. One without a fee in this
 * currency is not shipped to, rather than charged a wider, cheaper fee.
 */
function quoteRule(
	rule: VendorShippingRule | undefined,
	address: Partial<Address>,
	currency: string,
): { fee: number; place?: string } | "region_needed" | null {
	if (!rule) return null;
	if (!rule.places?.length) {
		const fee = feeIn(rule, currency);
		return fee === null ? null : { fee };
	}
	const country = (address.country ?? "").trim().toUpperCase();
	const region = knownRegion(country, address.region);
	if (!region) return "region_needed";
	const inRegion = rule.places.filter((place) => place.region === region);
	const match =
		inRegion.find((place) => place.area && areaMatches(address.city, [place.area])) ??
		inRegion.find((place) => !place.area);
	const fee = feeIn(match ?? rule, currency);
	if (fee === null) return null;
	return {
		fee,
		place: match ? placeName(country, match) : `${regionName(country, region)} (everywhere else)`,
	};
}

/**
 * Set `vendorShipping`, `unshippableLineIds` and `vendorRegionNeeded` from
 * the vendor records. `recalculate` only adds up what is stored, so this
 * runs whenever the address, the lines or the coupons change and again at
 * checkout.
 *
 * A vendor's own free-shipping coupon takes their fee to zero. The fee stays
 * on the cart as a zero, so the vendor still counts as shipping the lines.
 * Refresh the coupons first: their owners are read from the cart.
 */
export async function refreshVendorShipping(
	ctx: PluginContext,
	cart: CartState,
): Promise<CartState> {
	const next: CartState = { ...cart };
	delete next.vendorShipping;
	delete next.unshippableLineIds;
	delete next.vendorRegionNeeded;
	const groups = await vendorPhysicalLines(ctx, cart.items);
	if (groups.size === 0) return next;
	// A method chosen while the cart still held one of the platform's own
	// physical lines would otherwise keep being charged.
	if (!cart.items.some((item) => !item.vendorId && !item.isDigital)) delete next.shippingMethod;
	const address = cart.shippingAddress;
	const country = (address?.country ?? "").trim().toUpperCase();
	if (!address || !country) return next;

	const free = new Set(
		cart.coupons.filter((coupon) => coupon.freeShipping).map((coupon) => coupon.vendorId),
	);
	const fees: VendorShippingFee[] = [];
	const unshippable: string[] = [];
	for (const [vendorId, lines] of groups) {
		const vendor = await getVendor(ctx, vendorId);
		const quote = quoteRule(
			vendor?.shippingRules?.find((rule) => rule.countries.includes(country)),
			address,
			cart.currency,
		);
		if (quote === "region_needed") {
			next.vendorRegionNeeded = { country, label: regionLabel(country) };
		} else if (!vendor || quote === null) {
			unshippable.push(...lines.map((line) => line.lineId));
		} else {
			fees.push({
				vendorId,
				vendorName: vendor.name,
				amount: money(cart.currency, free.has(vendorId) ? 0 : quote.fee),
				...(quote.place ? { place: quote.place } : {}),
			});
		}
	}
	if (fees.length > 0) next.vendorShipping = fees;
	if (unshippable.length > 0) next.unshippableLineIds = unshippable;
	return next;
}

/**
 * Whether every vendor with physical lines has either a fee or a refusal on
 * the cart. Neither means the ship-to country, or the region a vendor
 * charges by, is missing, and nothing may be charged until it is known.
 */
export async function vendorShippingSettled(ctx: PluginContext, cart: CartState): Promise<boolean> {
	const charged = new Set((cart.vendorShipping ?? []).map((fee) => fee.vendorId));
	const refused = new Set(cart.unshippableLineIds ?? []);
	for (const [vendorId, lines] of await vendorPhysicalLines(ctx, cart.items)) {
		if (!charged.has(vendorId) && !lines.every((line) => refused.has(line.lineId))) return false;
	}
	return true;
}

/** The shipping rules of each vendor with physical lines in `items`. */
async function rulesPerVendor(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<VendorShippingRule[][]> {
	const vendorIds = [...(await vendorPhysicalLines(ctx, items)).keys()];
	return Promise.all(
		vendorIds.map(async (vendorId) => (await getVendor(ctx, vendorId))?.shippingRules ?? []),
	);
}

/** Where every vendor with physical lines in a cart ships to. */
export interface VendorCoverage {
	/** Countries some part of which every vendor ships to. */
	countries: string[];
	/** The regions a vendor lists places in there, by code. */
	regions(country: string): string[];
	/** Whether every vendor ships to the region, or with "" to regions nobody lists. */
	ships(country: string, region: string): boolean;
}

/**
 * Where every vendor with physical lines in `items` ships to in `currency`,
 * or null when no vendor ships any of the lines. A region counts when any
 * part of it is shipped to.
 */
export async function vendorCoverage(
	ctx: PluginContext,
	items: CartLineItem[],
	currency: string,
): Promise<VendorCoverage | null> {
	const vendors = await rulesPerVendor(ctx, items);
	if (vendors.length === 0) return null;
	const ruleFor = (rules: VendorShippingRule[], country: string) =>
		rules.find((rule) => rule.countries.includes(country));
	const ships = (country: string, region: string) =>
		vendors.every((rules) => {
			const rule = ruleFor(rules, country);
			const here = region ? (rule?.places ?? []).filter((place) => place.region === region) : [];
			// The rest of a region goes by its own fee, or by everywhere else's.
			const rest = here.find((place) => !place.area) ?? rule;
			return [rest, ...here].some((source) => feeIn(source, currency) !== null);
		});
	const regions = (country: string) => [
		...new Set(
			vendors.flatMap((rules) =>
				(ruleFor(rules, country)?.places ?? []).map((place) => place.region),
			),
		),
	];
	const named = new Set(vendors.flat().flatMap((rule) => rule.countries));
	return {
		countries: [...named].filter((country) =>
			["", ...regions(country)].some((region) => ships(country, region)),
		),
		regions,
		ships,
	};
}

/**
 * The places vendors with physical lines in `items` list, by country and
 * region code: checkout offers the areas, and asks for the region in every
 * country listed here.
 */
export async function vendorAreas(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<Record<string, Record<string, string[]>>> {
	const out: Record<string, Record<string, string[]>> = {};
	for (const rule of (await rulesPerVendor(ctx, items)).flat()) {
		const [country] = rule.countries;
		if (!country || !rule.places?.length) continue;
		const regions = out[country] ?? {};
		out[country] = regions;
		for (const { region, area } of rule.places) {
			if (area) regions[region] = [...(regions[region] ?? []), area];
		}
	}
	return out;
}
