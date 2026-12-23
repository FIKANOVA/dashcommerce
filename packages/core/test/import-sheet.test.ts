/** Reading the products out of an uploaded Excel or CSV sheet. */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { MAX_SHEET_BYTES } from "../src/import/columns";
import { SheetError, readSheet } from "../src/import/sheet";
import { type Cell, workbook } from "./helpers/workbook";

const fixture = (name: string) =>
	new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/import", name)));

function refusal(bytes: Uint8Array): { message: string; status: number } {
	try {
		readSheet(bytes);
	} catch (error) {
		if (error instanceof SheetError) return { message: error.message, status: error.status };
		throw error;
	}
	throw new Error("the sheet was accepted");
}

const WRONG_TYPE = "Use an Excel (.xlsx) or CSV file.";
const TOO_BIG = "This file is too big. Use up to 200 products and 2 MB.";

const products: Cell[][] = [
	["SKU", "Name", "Vendor List Price", "Supplier notes"],
	["CARD-100", "Cards, 100 pack", 800, "ask about foil"],
	["BAG-1", "Bag & strap <large>", 1250.5, null],
];
const expected = {
	rows: [
		{ line: 2, cells: { sku: "CARD-100", name: "Cards, 100 pack", vendor_list_price: "800" } },
		{ line: 3, cells: { sku: "BAG-1", name: "Bag & strap <large>", vendor_list_price: "1250.5" } },
	],
	ignoredColumns: ["Supplier notes"],
};

describe("readSheet: CSV", () => {
	it("reads commas or semicolons, quotes and line breaks inside a cell", () => {
		const comma = 'sku,name,description\nA-1,"Cards, ""thick""","One\n\nTwo"\n';
		const semicolon = 'sku;name;description\r\nA-1;"Cards, ""thick""";"One\r\n\r\nTwo"\r\n';
		const cells = { sku: "A-1", name: 'Cards, "thick"', description: "One\n\nTwo" };
		expect(readSheet(strToU8(comma)).rows).toEqual([{ line: 2, cells }]);
		expect(readSheet(strToU8(semicolon)).rows).toEqual([{ line: 2, cells }]);
	});

	it("reads files with a byte order mark, and old Windows files", () => {
		expect(readSheet(strToU8("\uFEFFsku,name\nA,Café\n")).rows[0]?.cells.name).toBe("Café");
		const windows = new Uint8Array([...strToU8("sku,name\nA,Caf"), 0xe9, 0x20, 0x96, 0x20, 0x31]);
		expect(readSheet(windows).rows[0]?.cells.name).toBe("Café – 1");
	});

	it("counts blank rows, so line numbers match the sheet", () => {
		const sheet = readSheet(strToU8("sku,name\n\nA,One\n,,\nB,Two\n"));
		expect(sheet.rows.map((row) => row.line)).toEqual([3, 5]);
	});
});

describe("readSheet: Excel", () => {
	it("reads the same rows from shared strings, inline strings and prefixed names", () => {
		expect(readSheet(workbook(products))).toEqual(expected);
		expect(readSheet(workbook(products, { strings: "inline" }))).toEqual(expected);
		expect(readSheet(workbook(products, { strings: "inline", prefix: "x" }))).toEqual(expected);
	});

	it("reads a file saved by LibreOffice the same as its CSV", () => {
		const fromExcel = readSheet(fixture("libreoffice.xlsx"));
		expect(fromExcel.rows).toHaveLength(2);
		expect(fromExcel.rows[0]?.cells.description).toBe("Thick card.\n\nReady in two days.");
		const fromCsv = readSheet(fixture("products.csv"));
		// A CSV keeps the comma people type; the price reader takes both.
		const plain = (sheet: typeof fromCsv) =>
			JSON.parse(JSON.stringify(sheet).replace('"1,250"', '"1250"'));
		expect(plain(fromExcel)).toEqual(plain(fromCsv));
	});

	it("reads the first sheet only, and what a formula worked out", () => {
		const bytes = workbook(
			[
				["sku", "vendor_list_price"],
				["A", { formula: "400*3", value: 1200 }],
			],
			{ second: [["sku"], ["SECOND"]] },
		);
		expect(readSheet(bytes).rows).toEqual([
			{ line: 2, cells: { sku: "A", vendor_list_price: "1200" } },
		]);
	});

	it("drops the stray digits Excel stores after a decimal", () => {
		const bytes = workbook([["sku", "shop_price"], ["A", 19.990000000000002]]);
		expect(readSheet(bytes).rows[0]?.cells.shop_price).toBe("19.99");
	});
});

describe("readSheet: columns", () => {
	it("ignores case, spaces and underscores in column names", () => {
		const sheet = readSheet(strToU8(" Weight Grams ,SKU,vendorlistprice\n5,A,10\n"));
		expect(sheet.rows[0]?.cells).toEqual({ weight_grams: "5", sku: "A", vendor_list_price: "10" });
	});

	it("needs a sku column", () => {
		expect(refusal(strToU8("name,price\nA,1\n"))).toEqual({
			message: 'The sheet has no "sku" column.',
			status: 400,
		});
	});

	it("refuses the same column twice", () => {
		expect(refusal(strToU8("sku,Name,name\nA,1,2\n")).message).toBe(
			'The sheet has two "name" columns.',
		);
	});

	it("reads a sheet with headings and no products as empty", () => {
		expect(readSheet(strToU8("sku,name\n")).rows).toEqual([]);
	});
});

describe("readSheet: files it refuses", () => {
	it("refuses other kinds of file", () => {
		const pdf = strToU8("%PDF-1.7\n1 0 obj");
		const oldExcel = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
		const word = zipSync({ "word/document.xml": strToU8("<x/>") });
		const brokenZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
		const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
		for (const bytes of [pdf, oldExcel, word, brokenZip, picture, new Uint8Array()]) {
			expect(refusal(bytes)).toEqual({ message: WRONG_TYPE, status: 400 });
		}
	});

	it("refuses more than 2 MB or 200 products", () => {
		expect(refusal(new Uint8Array(MAX_SHEET_BYTES + 1))).toEqual({ message: TOO_BIG, status: 413 });
		const rows = (count: number) =>
			strToU8(`sku\n${Array.from({ length: count }, (_, i) => `S${i}`).join("\n")}\n`);
		expect(readSheet(rows(200)).rows).toHaveLength(200);
		expect(refusal(rows(201))).toEqual({ message: TOO_BIG, status: 413 });
	});

	it("refuses a zip that says it unpacks to more than 10 MB, wherever the bulk is", () => {
		const bulk = new Uint8Array(10 * 1024 * 1024 + 1);
		const bytes = workbook([["sku"], ["A"]], { extra: { "xl/media/photo.bin": bulk } });
		expect(bytes.byteLength).toBeLessThan(MAX_SHEET_BYTES);
		expect(refusal(bytes)).toEqual({ message: TOO_BIG, status: 413 });
	});

	it("is not fooled by a zip that lies about its unpacked size", () => {
		const bytes = zipSync({
			"xl/workbook.xml": strToU8('<workbook><sheet r:id="a"/></workbook>'),
			"xl/_rels/workbook.xml.rels": strToU8('<R><Relationship Id="a" Target="s.xml"/></R>'),
			"xl/s.xml": new Uint8Array(30 * 1024 * 1024).fill(0x20),
		});
		// Rewrite the big entry's declared size to 100 bytes, in both of its headers.
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let i = 0; i < bytes.byteLength - 4; i++) {
			const signature = view.getUint32(i, true);
			const at = signature === 0x04034b50 ? i + 22 : signature === 0x02014b50 ? i + 24 : -1;
			if (at > 0 && view.getUint32(at, true) === 30 * 1024 * 1024) view.setUint32(at, 100, true);
		}
		// Unpacking stops at the declared 100 bytes, which hold no headings.
		expect(refusal(bytes).status).toBe(400);
	});
});
