/** Read the products out of an uploaded Excel or CSV sheet. Checks nothing about them. */

import { readCsv } from "./csv";
import { UnzippedTooBigError, readXlsx } from "./xlsx";

export const MAX_SHEET_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 200;

export const IMPORT_COLUMNS = [
	"sku",
	"name",
	"vendor_list_price",
	"shop_price",
	"description",
	"category",
	"stock",
	"weight_grams",
	"picture",
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** One product as the sheet has it. Blank cells are left out. */
export interface SourceRow {
	/** Row number in the sheet, counting the headings. */
	line: number;
	cells: Partial<Record<ImportColumn, string>>;
}

export interface Sheet {
	rows: SourceRow[];
	/** Headings that mean nothing to the import, as typed. */
	ignoredColumns: string[];
}

/** Why a file cannot be used, in words for whoever uploaded it. */
export class SheetError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 413,
	) {
		super(message);
		this.name = "SheetError";
	}
}

export const WRONG_FILE_TYPE = "Use an Excel (.xlsx) or CSV file.";
export const FILE_TOO_BIG = `This file is too big. Use up to ${MAX_ROWS} products and 2 MB.`;

const startsWith = (bytes: Uint8Array, start: number[]) =>
	start.every((byte, index) => bytes[index] === byte);

function decodeText(bytes: Uint8Array): string {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		// Excel's plain "CSV" format on Windows.
		return new TextDecoder("windows-1252").decode(bytes);
	}
}

/** The sheet's rows by number, each with its cells by column. */
function readCells(bytes: Uint8Array): Map<number, Map<number, string>> {
	const isZip = startsWith(bytes, [0x50, 0x4b]);
	const isPdf = startsWith(bytes, [0x25, 0x50, 0x44, 0x46]);
	if (isZip) {
		let rows: ReturnType<typeof readXlsx>;
		try {
			rows = readXlsx(bytes);
		} catch (error) {
			if (error instanceof UnzippedTooBigError) throw new SheetError(FILE_TOO_BIG, 413);
			throw error;
		}
		if (!rows) throw new SheetError(WRONG_FILE_TYPE, 400);
		return rows;
	}
	// Text has no zero bytes; pictures and old .xls files do.
	if (bytes.byteLength === 0 || isPdf || bytes.includes(0)) {
		throw new SheetError(WRONG_FILE_TYPE, 400);
	}
	return new Map(
		readCsv(decodeText(bytes)).map((cells, index) => [index + 1, new Map(cells.entries())]),
	);
}

const plainName = (heading: string) => heading.toLowerCase().replace(/[\s_-]+/g, "");
const COLUMN_BY_PLAIN_NAME = new Map(IMPORT_COLUMNS.map((column) => [plainName(column), column]));

export function readSheet(bytes: Uint8Array): Sheet {
	if (bytes.byteLength > MAX_SHEET_BYTES) throw new SheetError(FILE_TOO_BIG, 413);
	const columns = new Map<number, ImportColumn>();
	const ignoredColumns: string[] = [];
	const rows: SourceRow[] = [];
	let headed = false;
	for (const [line, raw] of [...readCells(bytes)].sort(([a], [b]) => a - b)) {
		const cells = [...raw]
			.map(([index, value]) => [index, value.replace(/\r\n?/g, "\n").trim()] as const)
			.filter(([, value]) => value !== "");
		if (cells.length === 0) continue;
		if (!headed) {
			headed = true;
			for (const [index, heading] of cells) {
				const column = COLUMN_BY_PLAIN_NAME.get(plainName(heading));
				if (!column) ignoredColumns.push(heading);
				else if ([...columns.values()].includes(column)) {
					throw new SheetError(`The sheet has two "${column}" columns.`, 400);
				} else columns.set(index, column);
			}
			continue;
		}
		const known = cells.flatMap(([index, value]) => {
			const column = columns.get(index);
			return column ? [[column, value] as const] : [];
		});
		if (known.length === 0) continue;
		rows.push({ line, cells: Object.fromEntries(known) });
	}
	if (![...columns.values()].includes("sku")) {
		throw new SheetError('The sheet has no "sku" column.', 400);
	}
	if (rows.length > MAX_ROWS) throw new SheetError(FILE_TOO_BIG, 413);
	return { rows, ignoredColumns };
}
