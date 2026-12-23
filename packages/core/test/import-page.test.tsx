/** The Import products page: its template, its batches, and what each state shows. */
import { describe, expect, it } from "bun:test";
import { strToU8 } from "fflate";
import { renderToStaticMarkup } from "react-dom/server";
import {
	IMPORT_TEMPLATE,
	previewProblemsFirst,
	readFailure,
	resultRows,
	saveInBatches,
	toSave,
} from "../src/admin/import-run";
import { pages } from "../src/admin/entry";
import { AdminApiError } from "../src/admin/kit";
import { ImportFailure, LoadFailure, PreviewList, ResultList } from "../src/admin/pages/ImportPage";
import { readSheet } from "../src/import/sheet";
import type { ImportResult, ImportRow, ImportSettings } from "../src/import/types";

const settings: ImportSettings = {
	vendorId: "v1",
	currency: "KES",
	markupPercent: 20,
	minMarkup: 0,
	feePercent: 2.5,
};
const row = (line: number, change: Partial<ImportRow> = {}): ImportRow => ({
	line,
	sku: `S${line}`,
	action: "create",
	name: `Product ${line}`,
	after: { shopPrice: 240_000, vendorPrice: 194_000 },
	changes: ["name"],
	problems: [],
	source: { line, cells: { sku: `S${line}` } },
	...change,
});
const rows = (count: number) => Array.from({ length: count }, (_, index) => row(index + 2));
const saved = (from: ImportRow[]): ImportResult[] =>
	from.map(({ line, sku }) => ({ line, sku, ok: true, message: "Saved as a new draft." }));
const text = (html: string) =>
	html
		.replace(/<[^>]+>/g, "|")
		.replace(/&#x27;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/\u00a0/g, " ");

describe("the template", () => {
	it("is a sheet the import reads, with two examples and every column", () => {
		const sheet = readSheet(strToU8(IMPORT_TEMPLATE));
		expect(sheet.ignoredColumns).toEqual([]);
		expect(sheet.rows).toHaveLength(2);
		expect(IMPORT_TEMPLATE.split("\r\n")[0]).toBe(
			"\uFEFFsku,name,vendor_list_price,shop_price,description,category,stock,weight_grams,picture",
		);
	});
});

describe("saving in batches", () => {
	it("sends 10 rows at a time and reports how many are done", async () => {
		const sent: number[] = [];
		const progress: number[] = [];
		const run = await saveInBatches(
			async (body) => {
				expect(body.settings).toEqual(settings);
				sent.push(body.rows.length);
				return { results: saved(body.rows) };
			},
			settings,
			rows(25),
			(results) => progress.push(results.length),
		);
		expect(sent).toEqual([10, 10, 5]);
		expect(progress).toEqual([10, 20, 25]);
		expect(run.left).toEqual([]);
		expect(run.failure).toBeUndefined();
		expect(run.results).toHaveLength(25);
	});

	it("stops when the connection drops, and keeps the rows it is unsure of", async () => {
		let calls = 0;
		const run = await saveInBatches(
			async (body) => {
				if (++calls === 2) throw new TypeError("Failed to fetch");
				return { results: saved(body.rows) };
			},
			settings,
			rows(25),
			() => {},
		);
		expect(calls).toBe(2);
		expect(run.failure).toEqual({ kind: "network" });
		expect(run.results).toHaveLength(10);
		expect(run.left.map((left) => left.line)[0]).toBe(12);
		expect(run.left).toHaveLength(15);
	});

	it("tells a broken shop from a refusal the shop explains", async () => {
		const fail = async (error: Error) =>
			(
				await saveInBatches(
					async () => {
						throw error;
					},
					settings,
					rows(1),
					() => {},
				)
			).failure;
		expect(await fail(new AdminApiError("boom", 500))).toEqual({ kind: "server" });
		expect(await fail(new AdminApiError("Another import is being saved.", 409))).toEqual({
			kind: "refused",
			message: "Another import is being saved.",
		});
	});
});

describe("the preview", () => {
	const mixed = [
		row(2, { action: "unchanged", changes: [] }),
		row(3, {
			action: "update",
			before: { shopPrice: 200_000, vendorPrice: 150_000 },
			changes: ["shop_price", "vendor_list_price"],
		}),
		row(4, { action: "error", after: undefined, problems: ['"x" is not a price.', "Two."] }),
		row(5),
	];

	it("puts problems first, and saves only new and changed rows", () => {
		expect(previewProblemsFirst(mixed).map((item) => item.line)).toEqual([4, 2, 3, 5]);
		expect(toSave(mixed).map((item) => item.line)).toEqual([3, 5]);
	});

	it("shows old and new prices side by side, what changes, and what is wrong", () => {
		const shown = text(renderToStaticMarkup(<PreviewList rows={mixed} currency="KES" />));
		for (const part of [
			"Row 3", "Changed", "KES 2,000.00", "KES 2,400.00", "KES 1,500.00", "KES 1,940.00",
			"Shop price", "Vendor is paid", "New", "Unchanged", "Has a problem", '"x" is not a price.', "Two.",
		]) {
			expect(shown).toContain(part);
		}
	});

	it("leaves out the vendor's pay for the shop's own products", () => {
		const own = [row(2, { after: { shopPrice: 5000 } })];
		expect(text(renderToStaticMarkup(<PreviewList rows={own} currency="KES" />))).not.toContain(
			"Vendor is paid",
		);
	});
});

describe("results and failures", () => {
	const results: ImportResult[] = [
		{ line: 2, sku: "=cmd()", ok: true, message: "Saved as a new draft.", productId: "p1" },
		{ line: 3, sku: "B", ok: false, message: "Someone changed this product after the preview." },
	];

	it("lists every row, and links each saved product", () => {
		const html = renderToStaticMarkup(<ResultList results={results} />);
		expect(html).toContain('href="/_emdash/admin/content/products/p1"');
		expect(text(html)).toContain("Someone changed this product after the preview.");
	});

	it("exports them without letting a cell run as a formula", () => {
		expect(resultRows(results)).toEqual([
			["row", "sku", "saved", "message"],
			["2", "'=cmd()", "yes", "Saved as a new draft."],
			["3", "B", "no", "Someone changed this product after the preview."],
		]);
	});

	it("says what happened, and what to do next", () => {
		const show = (failure: Parameters<typeof ImportFailure>[0]["failure"]) =>
			text(
				renderToStaticMarkup(
					<ImportFailure
						failure={failure}
						saved={10}
						total={18}
						onRetry={() => {}}
						onPreviewAgain={() => {}}
					/>,
				),
			);
		expect(show({ kind: "network" })).toContain("Connection lost after 10 of 18.");
		expect(show({ kind: "network" })).toContain("Try again");
		expect(show({ kind: "server" })).toContain(
			"The shop could not finish. Saved rows are safe. Preview the sheet again to carry on.",
		);
		expect(show({ kind: "server" })).toContain("Preview again");
		expect(show({ kind: "refused", message: "Busy." })).toContain("Busy.");
	});
});

describe("when the page cannot load", () => {
	const show = (error: unknown) =>
		text(renderToStaticMarkup(<LoadFailure failure={readFailure(error)} onRetry={() => {}} />));

	it("tells an editor who can import, in place of EmDash's own refusal", () => {
		const shown = show(new AdminApiError("Insufficient permissions", 403));
		expect(shown).toContain("Only admins can import products.");
		expect(shown).not.toContain("Insufficient permissions");
		expect(shown).not.toContain("Try again");
	});

	it("offers another try when the connection or the shop failed", () => {
		for (const error of [new TypeError("Failed to fetch"), new AdminApiError("boom", 500)]) {
			const shown = show(error);
			expect(shown).toContain("This page could not load. Check your connection, then try again.");
			expect(shown).toContain("Try again");
		}
	});
});

describe("the page", () => {
	it("is in the admin at /import", () => {
		expect(pages["/import"]).toBeDefined();
	});
});
