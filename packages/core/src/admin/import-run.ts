/** What the Import products page does, apart from drawing it. */

import { IMPORT_COLUMNS, MAX_BATCH } from "../import/columns";
import type { ImportResult, ImportRow, ImportSettings } from "../import/types";
import { csvText } from "./csv";
import { AdminApiError } from "./response-error";

const EXAMPLES: string[][] = [
	[
		"EXAMPLE-1",
		"Example notebook",
		"1000",
		"",
		"A5, 200 pages.\n\nA blank line starts a new paragraph.",
		"",
		"25",
		"300",
		"",
	],
	["EXAMPLE-2", "Example mug, blue", "650", "900", "", "", "", "350", ""],
];

/** Starts with a byte order mark, so Excel reads accents correctly. */
export const IMPORT_TEMPLATE = `\uFEFF${csvText([[...IMPORT_COLUMNS], ...EXAMPLES])}`;

/** Rows with problems first, then the rest in the sheet's order. */
export function previewProblemsFirst(rows: ImportRow[]): ImportRow[] {
	return [
		...rows.filter((row) => row.action === "error"),
		...rows.filter((row) => row.action !== "error"),
	];
}

export function toSave(rows: ImportRow[]): ImportRow[] {
	return rows.filter((row) => row.action === "create" || row.action === "update");
}

export type RunFailure =
	| { kind: "network" }
	| { kind: "server" }
	/** The shop said why. */
	| { kind: "refused"; message: string };

export interface ImportRun {
	results: ImportResult[];
	/** Rows not known to be saved. Sending one again is safe. */
	left: ImportRow[];
	failure?: RunFailure;
}

export function readFailure(error: unknown): RunFailure {
	if (!(error instanceof AdminApiError)) return { kind: "network" };
	// EmDash refuses an editor before the import's own route can say why.
	if (error.status === 403) return { kind: "refused", message: "Only admins can import products." };
	return error.status >= 500 && error.status !== 501
		? { kind: "server" }
		: { kind: "refused", message: error.message };
}

export async function saveInBatches(
	send: (body: { settings: ImportSettings; rows: ImportRow[] }) => Promise<{
		results: ImportResult[];
	}>,
	settings: ImportSettings,
	rows: ImportRow[],
	onProgress: (results: ImportResult[]) => void,
): Promise<ImportRun> {
	const results: ImportResult[] = [];
	for (let at = 0; at < rows.length; at += MAX_BATCH) {
		try {
			const answer = await send({ settings, rows: rows.slice(at, at + MAX_BATCH) });
			results.push(...answer.results);
			onProgress([...results]);
		} catch (error) {
			return { results, left: rows.slice(at), failure: readFailure(error) };
		}
	}
	return { results, left: [] };
}

/** The results as CSV cells. A spreadsheet runs a cell that starts with one of these signs. */
export function resultRows(results: ImportResult[]): string[][] {
	const safe = (cell: string) => (/^[=+\-@\t]/.test(cell) ? `'${cell}` : cell);
	return [
		["row", "sku", "saved", "message"],
		...results.map((result) => [
			String(result.line),
			safe(result.sku),
			result.ok ? "yes" : "no",
			safe(result.message),
		]),
	];
}
