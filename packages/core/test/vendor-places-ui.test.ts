import { describe, expect, it } from "bun:test";
import {
	type PastedPlace,
	mergePlaces,
	parsePastedPlaces,
	readyToAdd,
} from "../src/astro/vendor-places";
import {
	type RuleDraft,
	type ShippingRule,
	draftsToRules,
	rulesToDrafts,
} from "../src/astro/vendor-settings";
import { REGION_TABLE } from "../src/data/regions";
import { parseShippingRules } from "../src/vendors/shipping";

const currencies = ["KES", "USD"];
const kenya = { country: "KE", currency: "KES", regions: REGION_TABLE };
const paste = (text: string, existing: Parameters<typeof mergePlaces>[0] = []) =>
	parsePastedPlaces(text, { ...kenya, existing });
const errors = (rows: PastedPlace[]) => rows.map((row) => row.error ?? null);

describe("pasted places", () => {
	it("reads columns copied from a spreadsheet, and commas or semicolons", () => {
		const want = [
			{ row: 1, status: "new", region: "30", area: "Westlands", fee: 20000 },
			{ row: 2, status: "new", region: "30", area: "", fee: 35000 },
			{ row: 3, status: "new", region: "28", area: "", fee: 60050 },
		];
		for (const sep of ["\t", ", ", ";"]) {
			const text = [
				["Nairobi City", "Westlands", "200"],
				["Nairobi City", "", "350"],
				["Mombasa", "", "600.50"],
			]
				.map((cells) => cells.join(sep))
				.join("\r\n");
			expect(paste(text)).toMatchObject(want);
		}
	});

	it("accepts the everyday names of a county, and never guesses at another", () => {
		const rows = paste("Nairobi,,1\nnairobi county,Karen,1\nNairoby,,1\nWestlands,,1");
		expect(rows.map((row) => row.region)).toEqual(["30", "30", "", ""]);
		expect(errors(rows)).toEqual([
			null,
			null,
			'Row 3: "Nairoby" is not a county in Kenya.',
			'Row 4: "Westlands" is not a county in Kenya.',
		]);
	});

	it("skips blank lines and a heading row, and keeps the row numbers of the sheet", () => {
		const rows = paste("County\tArea\tFee\n\nMombasa\t\t600\nNowhere\t\t5\n");
		expect(rows).toHaveLength(2);
		expect(rows[1]?.error).toBe('Row 4: "Nowhere" is not a county in Kenya.');
	});

	it("marks new, changed and unchanged places, with the old fee", () => {
		const existing = [
			{ region: "30", area: "Westlands", fees: { KES: "200.00", USD: "" } },
			{ region: "28", area: "", fees: { KES: "600.00", USD: "" } },
		];
		const rows = paste("Nairobi,WESTLANDS,250\nMombasa,,600\nKisumu,,700", existing);
		expect(rows).toMatchObject([
			{ status: "changed", fee: 25000, oldFee: 20000 },
			{ status: "unchanged", fee: 60000 },
			{ status: "new", fee: 70000 },
		]);
	});

	it("flags a fee of 0 as free, and refuses a missing or broken one", () => {
		const rows = paste("Mombasa,,0\nKisumu,,\nNakuru,,abc\nKisii,,-5\nMeru,,1.234\nNyeri");
		expect(rows[0]).toMatchObject({ status: "new", fee: 0, free: true });
		expect(errors(rows).slice(1)).toEqual([
			"Row 2: enter a fee of 0 or more.",
			"Row 3: enter a fee of 0 or more.",
			"Row 4: enter a fee of 0 or more.",
			"Row 5: enter a fee of 0 or more.",
			"Row 6: give a county, an area and a fee. Leave the area empty for the whole county.",
		]);
	});

	it("reads 1,200 from a spreadsheet, and doesn't misread it between commas", () => {
		expect(paste("Mombasa\t\t1,200")[0]).toMatchObject({ fee: 120000, status: "new" });
		expect(paste("Mombasa,,1,200")[0]?.error).toBe(
			"Row 1: too many columns. Write the fee without a comma, like 1200.",
		);
	});

	it("refuses a place listed twice, ignoring case and spaces", () => {
		const rows = paste("Nairobi,Westlands,1\nNairobi City,  westlands ,2");
		expect(errors(rows)).toEqual([
			null,
			"Row 2: westlands, Nairobi City is listed more than once.",
		]);
		expect(readyToAdd(rows)).toBe(false);
	});

	it("refuses an area name the server would", () => {
		const long = "x".repeat(81);
		expect(errors(paste(`Nairobi,${long},1\nNairobi,<b>,1`))).toEqual([
			"Row 1: the area name is too long.",
			"Row 2: the area name must be plain text.",
		]);
	});

	it("adds and updates, but never removes, and leaves other currencies alone", () => {
		const existing = [
			{ region: "30", area: "Westlands", fees: { KES: "200.00", USD: "2.00" } },
			{ region: "28", area: "", fees: { KES: "600.00", USD: "" } },
		];
		const rows = paste("Nairobi,westlands,250\nKisumu,,700", existing);
		expect(readyToAdd(rows)).toBe(true);
		expect(mergePlaces(existing, rows, "KES")).toEqual([
			{ region: "30", area: "Westlands", fees: { KES: "250.00", USD: "2.00" } },
			{ region: "28", area: "", fees: { KES: "600.00", USD: "" } },
			{ region: "17", area: "", fees: { KES: "700.00" } },
		]);
	});

	it("takes 20 rows from a sheet all the way to rules the server accepts", () => {
		const names = REGION_TABLE.KE!.regions.slice(0, 20).map((r) => r.name);
		const rows = paste(names.map((name, i) => `${name}\t\t${100 + i}`).join("\n"));
		expect(rows).toHaveLength(20);
		const draft: RuleDraft = {
			countries: ["KE"],
			fees: { KES: "900", USD: "" },
			places: mergePlaces([], rows, "KES"),
		};
		const built = draftsToRules([draft], currencies, REGION_TABLE);
		if ("error" in built) throw new Error(built.error);
		expect(built.rules[0]?.places).toHaveLength(20);
		expect(parseShippingRules(built.rules, currencies)).toEqual(built);
	});
});

describe("a rule with places and the form", () => {
	const rules: ShippingRule[] = [
		{
			countries: ["KE"],
			fee: {},
			places: [
				{ region: "30", area: "Westlands", fee: { KES: 20000 } },
				{ region: "30", fee: { KES: 35000, USD: 300 } },
			],
		},
		{ countries: ["UG"], fee: { KES: 90000 } },
	];
	const drafts = () => rulesToDrafts(rules, currencies);
	const build = (change: (d: RuleDraft[]) => void) => {
		const d = drafts();
		change(d);
		const out = draftsToRules(d, currencies, REGION_TABLE);
		return "error" in out ? out.error : null;
	};

	it("round-trips unchanged, and the server accepts it", () => {
		expect(draftsToRules(drafts(), currencies, REGION_TABLE)).toEqual({ rules });
		expect(parseShippingRules(rules, currencies)).toEqual({ rules });
	});

	it("says which place is wrong", () => {
		const places = (d: RuleDraft[]) => d[0]!.places!;
		expect(build((d) => d[0]!.countries.push("TZ"))).toBe(
			"Rule 1: a rule with places can cover one country only.",
		);
		expect(build((d) => Object.assign(places(d)[0]!, { fees: { KES: "", USD: "" } }))).toBe(
			"Rule 1: enter a fee for Westlands, Nairobi City.",
		);
		expect(build((d) => Object.assign(places(d)[0]!, { fees: { KES: "x", USD: "" } }))).toBe(
			"Rule 1: the KES fee for Westlands, Nairobi City must be an amount like 5.00, 0 or more.",
		);
		expect(build((d) => places(d).push({ region: "30", area: "", fees: { KES: "1" } }))).toBe(
			"Rule 1: Nairobi City is listed more than once.",
		);
		expect(build((d) => Object.assign(d[0]!, { countries: ["UG"] }))).not.toBeNull();
	});

	it("doesn't save while a pasted list is waiting to be added", () => {
		expect(build((d) => Object.assign(d[0]!, { paste: "Mombasa,,600" }))).toBe(
			"Rule 1: add the pasted places, or clear the box, before saving.",
		);
		expect(build((d) => Object.assign(d[0]!, { paste: "  \n" }))).toBeNull();
	});

	it("counts places over every rule", () => {
		const many = Array.from({ length: 301 }, (_, i) => ({
			region: "30",
			area: `Area ${i}`,
			fees: { KES: "1" },
		}));
		expect(build((d) => Object.assign(d[0]!, { places: many }))).toBe(
			"A vendor can have up to 300 places.",
		);
	});
});
