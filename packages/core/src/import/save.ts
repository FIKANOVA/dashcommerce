/** Save previewed rows, working every one out again first. */

import type { PluginContext } from "emdash";
import { updateKv } from "../util/versioned-kv";
import { CATEGORIES, importHost, loadCatalogue } from "./catalogue";
import { type PlannedRow, planRow, repeatedSkus } from "./plan";
import { rememberImportSettings } from "./settings";
import type { ImportResult, ImportRow, ImportSettings } from "./types";

/** Rows one request may save, so that none runs too long. */
export const MAX_BATCH = 10;

const LOCK_KEY = "import:saving";
/** Longer than a batch takes. A request that was cut off frees its place after this. */
const LOCK_MS = 60_000;

/** Another batch is being saved. */
export class ImportBusyError extends Error {}

type Host = NonNullable<ReturnType<typeof importHost>>;
/** What the preview showed the admin. */
export type PreviewedRow = Pick<
	ImportRow,
	"after" | "productId" | "productUpdatedAt" | "source"
>;

const EDITED = "Someone changed this product after the preview. Preview again.";
const OTHER_PRICE = "The price is not the one in the preview. Preview again.";

function isTaken(error: unknown): boolean {
	const { code, message } = error as { code?: unknown; message?: unknown };
	return code === "CONFLICT" || /unique constraint|duplicate key/i.test(String(message));
}

/** Why a planned row must not be saved, or null. */
function refusal(planned: PlannedRow, previewed: PreviewedRow): string | null {
	const { row } = planned;
	if (
		row.after?.shopPrice !== previewed.after?.shopPrice ||
		row.after?.vendorPrice !== previewed.after?.vendorPrice
	) {
		return OTHER_PRICE;
	}
	if (
		row.productId !== previewed.productId ||
		row.productUpdatedAt !== previewed.productUpdatedAt
	) {
		return EDITED;
	}
	return null;
}

async function saveRow(
	ctx: PluginContext,
	host: Host,
	planned: PlannedRow,
	previewed: PreviewedRow,
): Promise<ImportResult> {
	const { row, fields, categoryId } = planned;
	const result = (ok: boolean, message: string, productId = row.productId): ImportResult => ({
		line: row.line,
		sku: row.sku,
		ok,
		message,
		...(productId ? { productId } : {}),
	});
	if (row.action === "error") return result(false, row.problems.join(" "));
	// Checked before the edit check: these rows may be the ones just saved, sent again.
	if (row.action === "unchanged") return result(true, "Already saved.");
	const refused = refusal(planned, previewed);
	if (refused) return result(false, refused);

	let productId = row.productId;
	try {
		if (!productId) productId = (await host.content.create("products", fields)).id;
		else if (Object.keys(fields).length > 0) {
			await host.content.update("products", productId, fields);
		}
	} catch (error) {
		ctx.log.error("Import could not save a product", { sku: row.sku, error: String(error) });
		return isTaken(error)
			? result(false, `SKU "${row.sku}" is already taken. Look for it in the trash.`)
			: result(false, "The shop could not save this product. Preview the sheet again.");
	}
	if (categoryId) {
		try {
			await host.taxonomies.addEntryTerms("products", productId, CATEGORIES, [categoryId]);
		} catch (error) {
			ctx.log.error("Import could not set a category", { sku: row.sku, error: String(error) });
			return result(
				false,
				"Saved as a draft, but not put in its category. Preview the sheet again.",
				productId,
			);
		}
	}
	const message = row.productId
		? "Saved. The change shows when you publish it."
		: "Saved as a new draft.";
	return result(true, message, productId);
}

/** @throws ImportBusyError */
export async function applyImport(
	ctx: PluginContext,
	host: Host,
	settings: ImportSettings,
	previewed: PreviewedRow[],
): Promise<ImportResult[]> {
	// Two batches at once could each miss the other's new products and make them twice.
	const mine = { id: crypto.randomUUID(), until: Date.now() + LOCK_MS };
	const taken = await updateKv<typeof mine>(ctx, LOCK_KEY, (current) =>
		current && current.until > Date.now() ? null : mine,
	);
	if (!taken) throw new ImportBusyError();
	try {
		await rememberImportSettings(ctx, settings);
		const sources = previewed.map((row) => row.source);
		const catalogue = await loadCatalogue(ctx, host, sources);
		const repeated = repeatedSkus(sources);
		const results: ImportResult[] = [];
		for (const row of previewed) {
			const planned = planRow(row.source, catalogue, settings, repeated.get(row.source.line));
			results.push(await saveRow(ctx, host, planned, row));
		}
		return results;
	} finally {
		const current = await ctx.kv.get<typeof mine>(LOCK_KEY);
		if (current?.id === mine.id) await ctx.kv.delete(LOCK_KEY);
	}
}
