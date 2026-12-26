/**
 * Places with their own delivery fee, as the shipping rule editor holds them:
 * the list pasted from a spreadsheet, and what is wrong with it.
 *
 * Lives in `src/astro` because the vendor's page ships as source. The region
 * names come in as an argument: `data/regions` isn't published with these
 * files. The server's `parseShippingRules` makes the same checks and decides.
 */

import { getCountryName } from "./countries";
import { areaKey } from "./location-picker";
import { inputToMinor, minorToInput } from "./minor-units";

/** `REGION_TABLE` from `data/regions`. */
export type RegionNames = Readonly<
	Record<string, { label: string; regions: ReadonlyArray<{ code: string; name: string }> }>
>;

/** A place as the form holds it: fees are the text of their inputs. */
export interface PlaceDraft {
	region: string;
	/** "" is the whole region. */
	area: string;
	fees: Record<string, string>;
}

/** Most places one vendor may list (`PLACES_MAX` in `vendors/shipping`). */
export const PLACES_MAX = 300;
/** Longest area name (`AREA_MAX_LENGTH` in `shipping/areas`). */
const AREA_MAX_LENGTH = 80;

export const placeKey = (place: Pick<PlaceDraft, "region" | "area">) =>
	`${place.region}|${areaKey(place.area)}`;

/** "Westlands, Nairobi City", or "Nairobi City" for the whole region. */
export function placeLabel(
	place: Pick<PlaceDraft, "region" | "area">,
	country: string,
	regions: RegionNames,
): string {
	const name = regions[country]?.regions.find((r) => r.code === place.region)?.name ?? place.region;
	return place.area ? `${place.area}, ${name}` : name;
}

/** Why an area name is refused, or null. */
export function areaProblem(area: string): string | null {
	if (/[\p{Cc}\p{Cf}<>]/u.test(area)) return "the area name must be plain text";
	return area.length > AREA_MAX_LENGTH ? "the area name is too long" : null;
}

/** Names compare loosely, as `regionCode` does: "Nairobi", "Nairobi County" and "Nairobi City". */
const nameKey = (value: string) =>
	value
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z]/g, "")
		.replace(/(city|county)$/, "");

/** One line of a pasted list, and what adding it would do. */
export interface PastedPlace {
	/** The line's number in the paste, counting blank ones, as in the sheet. */
	row: number;
	status: "new" | "changed" | "unchanged" | "wrong";
	region: string;
	area: string;
	/** Minor units; absent when the row is wrong. */
	fee?: number;
	/** The fee it replaces. */
	oldFee?: number;
	/** The fee is 0. */
	free?: boolean;
	error?: string;
}

/** The fee cell as minor units. A sheet may write thousands as "1,200". */
function readFee(cell: string, currency: string): number | null {
	const plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cell) ? cell.replaceAll(",", "") : cell;
	return inputToMinor(plain, currency);
}

/**
 * Read a pasted list, one place a line: region, area, fee. Columns are split
 * on tabs (as spreadsheets copy them), else on semicolons, else on commas.
 */
export function parsePastedPlaces(
	text: string,
	options: {
		country: string;
		currency: string;
		regions: RegionNames;
		existing: readonly PlaceDraft[];
	},
): PastedPlace[] {
	const { country, currency, regions, existing } = options;
	const table = regions[country];
	const label = (table?.label ?? "Region").toLowerCase();
	const saved = new Map(existing.map((place) => [placeKey(place), place]));
	const seen = new Set<string>();
	const rows: PastedPlace[] = [];
	for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
		if (!line.trim()) continue;
		const row = index + 1;
		const separator = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
		const cells = line.split(separator).map((cell) => cell.trim());
		// A sheet's empty last columns are copied too.
		while (cells.length > 3 && cells.at(-1) === "") cells.pop();
		const [name = "", rawArea = "", rawFee = ""] = cells;
		if (rows.length === 0 && [label, "region"].includes(name.toLowerCase())) continue;

		const area = rawArea.replace(/ +/g, " ");
		const key = nameKey(name);
		const region = (key && table?.regions.find((r) => nameKey(r.name) === key)?.code) || "";
		const wrong = (problem: string) =>
			rows.push({ row, status: "wrong", region, area, error: `Row ${row}: ${problem}.` });

		if (cells.length < 3) {
			wrong(`give a ${label}, an area and a fee. Leave the area empty for the whole ${label}`);
			continue;
		}
		if (cells.length > 3) {
			wrong("too many columns. Write the fee without a comma, like 1200");
			continue;
		}
		if (!region) {
			wrong(`"${name.slice(0, 40)}" is not a ${label} in ${getCountryName(country)}`);
			continue;
		}
		const problem = areaProblem(area);
		if (problem) {
			wrong(problem);
			continue;
		}
		const id = placeKey({ region, area });
		if (seen.has(id)) {
			wrong(`${placeLabel({ region, area }, country, regions)} is listed more than once`);
			continue;
		}
		seen.add(id);
		const fee = readFee(rawFee, currency);
		if (fee === null) {
			wrong("enter a fee of 0 or more");
			continue;
		}
		const before = saved.get(id);
		const oldFee = before ? inputToMinor(before.fees[currency] ?? "", currency) : null;
		rows.push({
			row,
			status: !before ? "new" : oldFee === fee ? "unchanged" : "changed",
			region,
			area,
			fee,
			...(oldFee !== null ? { oldFee } : {}),
			...(fee === 0 ? { free: true } : {}),
		});
	}
	return rows;
}

/** Whether a pasted list has rows and none of them is wrong. */
export function readyToAdd(rows: readonly PastedPlace[]): boolean {
	return rows.length > 0 && rows.every((row) => row.status !== "wrong");
}

/** `existing` with the pasted fees in `currency` added or updated. Nothing is removed. */
export function mergePlaces(
	existing: readonly PlaceDraft[],
	rows: readonly PastedPlace[],
	currency: string,
): PlaceDraft[] {
	const out = existing.map((place) => ({ ...place, fees: { ...place.fees } }));
	const at = new Map(out.map((place) => [placeKey(place), place]));
	for (const { region, area, fee } of rows) {
		if (fee === undefined) continue;
		const text = minorToInput(fee, currency);
		const place = at.get(placeKey({ region, area }));
		if (place) place.fees[currency] = text;
		else out.push({ region, area, fees: { [currency]: text } });
	}
	return out;
}
