/** The pricing settings sent with a sheet, and the last ones used for each vendor. */

import type { PluginContext } from "emdash";
import { getVendor } from "../vendors/onboarding";
import { storeCurrencies } from "../vendors/shipping";
import type { ImportSettings } from "./types";

/** Settings the import cannot use, in words for the admin. */
export class ImportSettingsError extends Error {}

const settingsKey = (vendorId: string | null) => `import:settings:${vendorId ?? "shop"}`;

function readNumber(value: unknown, max: number, whole: boolean, message: string): number {
	const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	const usable =
		typeof number === "number" &&
		number >= 0 &&
		number <= max &&
		(whole ? Number.isSafeInteger(number) : true);
	if (!usable) throw new ImportSettingsError(message);
	return number;
}

/** @throws ImportSettingsError */
export async function parseImportSettings(
	ctx: PluginContext,
	input: Record<string, unknown>,
): Promise<ImportSettings> {
	const vendorId = typeof input.vendorId === "string" && input.vendorId ? input.vendorId : null;
	if (vendorId && !(await getVendor(ctx, vendorId))) {
		throw new ImportSettingsError("That vendor no longer exists. Choose another.");
	}
	const currency = String(input.currency ?? "").toUpperCase();
	if (!(await storeCurrencies(ctx)).some((code) => code.toUpperCase() === currency)) {
		throw new ImportSettingsError("Choose one of the shop's currencies.");
	}
	return {
		vendorId,
		currency,
		markupPercent: readNumber(
			input.markupPercent,
			1000,
			false,
			"Markup must be from 0 to 1000%.",
		),
		minMarkup: readNumber(input.minMarkup, 1e12, true, "Smallest markup must be 0 or more."),
		feePercent: readNumber(input.feePercent, 20, false, "Payment fee must be from 0 to 20%."),
	};
}

export async function lastImportSettings(
	ctx: PluginContext,
	vendorId: string | null,
): Promise<ImportSettings> {
	const saved = await ctx.kv.get<ImportSettings>(settingsKey(vendorId));
	const currency = (await ctx.kv.get<string>("settings:defaultCurrency")) ?? "USD";
	const fresh = { vendorId, currency, markupPercent: 0, minMarkup: 0, feePercent: 0 };
	if (!saved) return fresh;
	// A currency the shop has since dropped would be refused.
	return (await storeCurrencies(ctx)).includes(saved.currency) ? saved : fresh;
}

export async function rememberImportSettings(
	ctx: PluginContext,
	settings: ImportSettings,
): Promise<void> {
	await ctx.kv.set(settingsKey(settings.vendorId), settings);
}
