/** Small `.xlsx` files for the import tests, shaped the way the common apps write them. */
import { strToU8, zipSync } from "fflate";

export type Cell = string | number | null | { formula: string; value: string | number };

const escapeXml = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function columnName(index: number): string {
	let name = "";
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
		name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
	}
	return name;
}

export interface WorkbookOptions {
	/** Excel and Google Sheets share strings; some exporters write them in the cell. */
	strings?: "shared" | "inline";
	/** Another sheet, listed after the first. */
	second?: Cell[][];
	/** Prefix every element name, as some .NET exporters do. */
	prefix?: string;
	/** Extra zip entries. */
	extra?: Record<string, Uint8Array>;
}

function sheetXml(rows: Cell[][], shared: string[], options: WorkbookOptions): string {
	const p = options.prefix ? `${options.prefix}:` : "";
	const body = rows.map((cells, rowIndex) => {
		const line = rowIndex + 1;
		const xml = cells.map((cell, columnIndex) => {
			if (cell === null || cell === "") return "";
			const ref = `${columnName(columnIndex)}${line}`;
			if (typeof cell === "number") return `<${p}c r="${ref}" s="1"><${p}v>${cell}</${p}v></${p}c>`;
			if (typeof cell === "object") {
				const type = typeof cell.value === "string" ? ' t="str"' : "";
				return `<${p}c r="${ref}"${type}><${p}f>${escapeXml(cell.formula)}</${p}f><${p}v>${escapeXml(String(cell.value))}</${p}v></${p}c>`;
			}
			if (options.strings === "inline") {
				return `<${p}c r="${ref}" t="inlineStr"><${p}is><${p}t xml:space="preserve">${escapeXml(cell)}</${p}t></${p}is></${p}c>`;
			}
			shared.push(cell);
			return `<${p}c r="${ref}" t="s"><${p}v>${shared.length - 1}</${p}v></${p}c>`;
		});
		return `<${p}row r="${line}">${xml.join("")}</${p}row>`;
	});
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${p}worksheet><${p}sheetData>${body.join("")}</${p}sheetData></${p}worksheet>`;
}

export function workbook(rows: Cell[][], options: WorkbookOptions = {}): Uint8Array {
	const shared: string[] = [];
	const first = sheetXml(rows, shared, options);
	const second = options.second ? sheetXml(options.second, shared, options) : null;
	const strings = shared
		.map((text) => `<si><r><rPr><b/></rPr><t xml:space="preserve">${escapeXml(text)}</t></r></si>`)
		.join("");
	// The first sheet is deliberately not sheet1.xml: only workbook.xml knows the order.
	const files: Record<string, Uint8Array> = {
		"[Content_Types].xml": strToU8("<Types/>"),
		"xl/workbook.xml": strToU8(
			`<workbook><sheets><sheet name="Products" sheetId="7" r:id="rId9"/>${second ? '<sheet name="Other" sheetId="1" r:id="rId1"/>' : ""}</sheets></workbook>`,
		),
		"xl/_rels/workbook.xml.rels": strToU8(
			`<Relationships><Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="http://x/worksheet" Target="/xl/worksheets/sheet7.xml"/><Relationship Id="rId3" Type="http://x/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
		),
		"xl/worksheets/sheet7.xml": strToU8(first),
		"xl/sharedStrings.xml": strToU8(`<sst>${strings}</sst>`),
		...(second ? { "xl/worksheets/sheet1.xml": strToU8(second) } : {}),
		...options.extra,
	};
	return zipSync(files);
}
