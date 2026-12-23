/** What the import's routes and its admin page exchange. */

import type { CurrencyCode } from "../money";
import type { PriceRule } from "./prices";
import type { ImportColumn, SourceRow } from "./columns";

export interface ImportSettings extends PriceRule {
	/** Null for the shop's own products. */
	vendorId: string | null;
	currency: CurrencyCode;
}

/** Prices in minor units. */
export interface ImportPrices {
	shopPrice?: number;
	vendorPrice?: number;
}

export interface ImportRow {
	/** Row number in the sheet. */
	line: number;
	sku: string;
	action: "create" | "update" | "unchanged" | "error";
	name: string;
	before?: ImportPrices;
	/** Missing when the row leaves the prices alone. */
	after?: ImportPrices;
	/** Sheet columns that differ from the shop. `vendor_id` when a vendor is set. */
	changes: Array<ImportColumn | "vendor_id">;
	/** Why the row cannot be saved. */
	problems: string[];
	productId?: string;
	/** Tells an edit made after the preview. */
	productUpdatedAt?: string;
	/** The row as the sheet has it. Applying works everything out again from this. */
	source: SourceRow;
}

export interface ImportPreview {
	rows: ImportRow[];
	ignoredColumns: string[];
}

export interface ImportResult {
	line: number;
	sku: string;
	ok: boolean;
	message: string;
	productId?: string;
}
