/** The sheet's columns and limits. Imported by the admin page too, so it stays free of the readers. */

export const MAX_SHEET_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 200;
/** Rows one request may save, so that none runs too long. */
export const MAX_BATCH = 10;

export const FILE_TOO_BIG = `This file is too big. Use up to ${MAX_ROWS} products and 2 MB.`;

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
