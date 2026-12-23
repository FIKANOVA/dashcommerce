/** Work out what one row of a sheet would do to the shop. Saves nothing. */

import { vendorPriceProblem } from "../products/vendor-price-map";
import { type Catalogue, type CatalogueProduct, type Picture, plainSku } from "./catalogue";
import { portableTextToPlain, plainToPortableText } from "./description";
import { readPrice, workOutPrices } from "./prices";
import type { SourceRow } from "./columns";
import type { ImportPrices, ImportRow, ImportSettings } from "./types";

const MAX_NAME = 200;

/** A row's preview, and what saving it would write. */
export interface PlannedRow {
	row: ImportRow;
	/** Product fields to write. Empty when only the category changes, or nothing does. */
	fields: Record<string, unknown>;
	/** Category to add. */
	categoryId?: string;
}

/**
 * The image field's value for a new product. EmDash fills in where the file is
 * kept when it creates an entry. It does not when a plugin updates one, and a
 * plugin cannot look it up, so the picture would not show in the shop.
 */
function pictureValue(picture: Picture, alt: string): Record<string, unknown> {
	return {
		provider: "local",
		id: picture.id,
		alt: picture.alt || alt,
		...(picture.width ? { width: picture.width } : {}),
		...(picture.height ? { height: picture.height } : {}),
		mimeType: picture.mimeType,
		filename: picture.filename,
	};
}

/** Rows whose SKU appears more than once, with the other row's number. */
export function repeatedSkus(rows: SourceRow[]): Map<number, number> {
	const lines = new Map<string, number[]>();
	for (const row of rows) {
		const sku = plainSku(row.cells.sku ?? "");
		if (sku) lines.set(sku, [...(lines.get(sku) ?? []), row.line]);
	}
	const repeated = new Map<number, number>();
	for (const found of lines.values()) {
		for (const line of found) {
			const other = found.find((candidate) => candidate !== line);
			if (other !== undefined) repeated.set(line, other);
		}
	}
	return repeated;
}

function planPrices(
	source: SourceRow,
	settings: ImportSettings,
	product: CatalogueProduct | undefined,
	problems: string[],
): ImportPrices | undefined {
	const read = (cell: string | undefined): number | undefined => {
		if (cell === undefined) return undefined;
		const price = readPrice(cell, settings.currency);
		if (price === null) {
			problems.push(`"${cell}" is not a price. Use numbers only, such as 1200.`);
		}
		return price ?? undefined;
	};
	const { cells } = source;
	const listPrice = read(cells.vendor_list_price);
	const shopPrice = read(cells.shop_price);
	if (problems.length > 0) return undefined;

	if (!settings.vendorId) {
		if (listPrice !== undefined) {
			problems.push("Choose a vendor to use vendor_list_price, or leave it empty.");
		} else if (shopPrice !== undefined) return { shopPrice };
		else if (!product) problems.push("A new product needs a shop_price.");
		return undefined;
	}
	if (listPrice === undefined) {
		if (shopPrice !== undefined || !product) {
			problems.push("Fill in vendor_list_price, so the vendor's pay can be worked out.");
		}
		return undefined;
	}
	const worked = workOutPrices({ listPrice, shopPrice }, settings);
	const vendorPrice = worked.vendorPrice ?? 0;
	if (vendorPrice <= 0) problems.push("The vendor would be paid nothing. Check the list price.");
	else if (vendorPrice > worked.shopPrice) {
		problems.push("The vendor would be paid more than the shop price.");
	}
	return problems.length > 0 ? undefined : { shopPrice: worked.shopPrice, vendorPrice };
}

export function planRow(
	source: SourceRow,
	catalogue: Catalogue,
	settings: ImportSettings,
	alsoOnLine?: number,
): PlannedRow {
	const { cells } = source;
	const sku = cells.sku ?? "";
	const matches = sku ? (catalogue.products.get(plainSku(sku)) ?? []) : [];
	const product = matches.length === 1 ? matches[0] : undefined;
	const row: ImportRow = {
		line: source.line,
		sku,
		action: product ? "update" : "create",
		name: cells.name ?? product?.fields.title ?? "",
		changes: [],
		problems: [],
		source,
	};
	const fields: Record<string, unknown> = {};
	const refuse = (...problems: string[]): PlannedRow => {
		row.problems.push(...problems);
		row.action = "error";
		return { row, fields: {} };
	};
	if (product) {
		row.productId = product.id;
		row.productUpdatedAt = product.updatedAt;
		row.before = {
			shopPrice: product.fields.prices[settings.currency]?.amount,
			vendorPrice: product.fields.vendorPrices?.[settings.currency]?.amount,
		};
	}

	// The wrong product, or none: nothing else about the row is worth saying.
	if (!sku) return refuse("This row has no SKU.");
	if (alsoOnLine !== undefined) return refuse(`SKU "${sku}" is also on row ${alsoOnLine}.`);
	if (matches.length > 1) {
		return refuse(`Two products in the shop use SKU "${sku}". Fix that first.`);
	}
	if (!product && catalogue.optionSkus.has(plainSku(sku))) {
		return refuse(`SKU "${sku}" belongs to an option of another product.`);
	}
	if (product?.fields.vendorId && product.fields.vendorId !== settings.vendorId) {
		return refuse("This product belongs to another vendor.");
	}
	if (product?.hasOptions) {
		return refuse("This product has options. Change its prices by hand.");
	}

	const problems: string[] = [];
	const change = (column: ImportRow["changes"][number], values: Record<string, unknown>) => {
		row.changes.push(column);
		Object.assign(fields, values);
	};
	const name = cells.name;
	if (!product && !name) problems.push("A new product needs a name.");
	if (name && name.length > MAX_NAME) {
		problems.push(`The name is longer than ${MAX_NAME} characters.`);
	}
	if (name && name !== product?.fields.title) change("name", { title: name });

	const priceProblems: string[] = [];
	const after = planPrices(source, settings, product, priceProblems);
	problems.push(...priceProblems);
	if (after) {
		row.after = after;
		const { currency } = settings;
		const oldPrices = product?.fields.prices ?? {};
		const oldVendorPrices = product?.fields.vendorPrices ?? {};
		const prices = {
			...oldPrices,
			[currency]: { ...oldPrices[currency], amount: after.shopPrice as number },
		};
		if (after.shopPrice !== row.before?.shopPrice) change("shop_price", { prices });
		if (after.vendorPrice !== undefined) {
			const vendorPrices = { ...oldVendorPrices, [currency]: { amount: after.vendorPrice } };
			const unpaid = Object.keys(prices).find((code) => !vendorPrices[code]);
			const other = unpaid ? null : vendorPriceProblem(vendorPrices, prices);
			if (unpaid) {
				problems.push(
					`This product also sells in ${unpaid} with no vendor price. Remove that price first.`,
				);
			} else if (other) problems.push(other);
			if (after.vendorPrice !== row.before?.vendorPrice) {
				change("vendor_list_price", { vendor_prices: vendorPrices });
			}
		}
	}
	if (settings.vendorId && product?.fields.vendorId !== settings.vendorId) {
		change("vendor_id", { vendor_id: settings.vendorId });
	}

	if (cells.description && cells.description !== portableTextToPlain(product?.data.description)) {
		change("description", { description: plainToPortableText(cells.description) });
	}

	let categoryId: string | undefined;
	if (cells.category) {
		const found = catalogue.categories(cells.category);
		const [category] = found;
		if (!category) problems.push(`No category called "${cells.category}".`);
		else if (found.length > 1) {
			problems.push(`More than one category is called "${cells.category}". Use its slug.`);
		} else if (!product?.categoryIds.has(category.id)) {
			// EmDash keeps categories outside its drafts.
			if (product?.published) {
				problems.push(
					"This product is published, so a new category would show at once. Leave category empty and change it by hand.",
				);
			}
			categoryId = category.id;
			change("category", {});
		}
	}

	const wholeNumber = (column: "stock" | "weight_grams"): number | undefined => {
		const cell = cells[column];
		if (cell === undefined) return undefined;
		const plain = cell.replace(/^(\d{1,3})((?:,\d{3})+)$/, (whole) => whole.replaceAll(",", ""));
		if (/^\d{1,9}$/.test(plain)) return Number(plain);
		problems.push(`"${cell}" is not a whole number. Check ${column}.`);
		return undefined;
	};
	const stock = wholeNumber("stock");
	if (stock !== undefined) {
		if (!product?.fields.manageStock || product.fields.stockQuantity !== stock) {
			change("stock", { manage_stock: true, stock_quantity: stock });
		}
	}
	const weight = wholeNumber("weight_grams");
	if (weight !== undefined && weight !== product?.fields.weightGrams) {
		change("weight_grams", { weight_grams: weight });
	}

	if (cells.picture) {
		const found = catalogue.pictures.get(cells.picture.toLowerCase()) ?? [];
		const [picture] = found;
		if (!picture) problems.push(`No picture called "${cells.picture}" in the media library.`);
		else if (found.length > 1) {
			problems.push(`More than one picture is called "${cells.picture}" in the media library.`);
		} else if ((product?.data.featured_image as { id?: string } | null)?.id !== picture.id) {
			if (product) {
				problems.push(
					"This product is already in the shop. Leave picture empty and change it by hand.",
				);
			}
			change("picture", { featured_image: pictureValue(picture, row.name) });
		}
	}

	if (problems.length > 0) return refuse(...problems);
	if (!product) {
		Object.assign(fields, {
			type: "simple",
			sku,
			stock_status: "instock",
			manage_stock: stock !== undefined,
		});
	} else if (row.changes.length === 0) row.action = "unchanged";
	return { row, fields, ...(categoryId ? { categoryId } : {}) };
}
