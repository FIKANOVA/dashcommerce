/**
 * Product import from an Excel or CSV sheet. Admins only.
 *
 *   POST admin/import/preview?vendorId=&currency=&markupPercent=&minMarkup=&feePercent=
 *        the file as the body → every row checked, nothing saved
 *   POST admin/import/apply     { settings, rows } → up to 10 previewed rows saved
 *   GET  admin/import/settings?vendorId= → the last settings used for that vendor
 */

import type { PluginContext, RouteContext } from "emdash";
import { importHost, loadCatalogue } from "../import/catalogue";
import { IMPORT_COLUMNS, MAX_BATCH, MAX_SHEET_BYTES } from "../import/columns";
import { planRow, repeatedSkus } from "../import/plan";
import { ImportBusyError, type PreviewedRow, applyImport } from "../import/save";
import {
	ImportSettingsError,
	lastImportSettings,
	parseImportSettings,
} from "../import/settings";
import { SheetError, readSheet } from "../import/sheet";

/** EmDash's `Role.ADMIN`. */
const EMDASH_ADMIN_ROLE = 50;

type Host = NonNullable<ReturnType<typeof importHost>>;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function readRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Refuse non-admins, and turn the import's own errors into answers. */
function adminRoute(handler: (routeCtx: RouteContext, ctx: PluginContext) => Promise<Response>) {
	return async (routeCtx: RouteContext, _c?: PluginContext): Promise<Response> => {
		const role = routeCtx.user?.role;
		if (typeof role !== "number" || role < EMDASH_ADMIN_ROLE) {
			return json(
				{ error: { code: "ADMIN_ONLY", message: "Only admins can import products." } },
				403,
			);
		}
		try {
			return await handler(routeCtx, _c ?? (routeCtx as unknown as PluginContext));
		} catch (error) {
			if (error instanceof SheetError) return json({ error: error.message }, error.status);
			if (error instanceof ImportSettingsError) return json({ error: error.message }, 400);
			if (error instanceof ImportBusyError) {
				return json(
					{ error: "Another import is being saved. Wait a minute, then try again." },
					409,
				);
			}
			throw error;
		}
	};
}

function requireHost(ctx: PluginContext): Host | Response {
	return (
		importHost(ctx) ?? json({ error: "Importing products needs EmDash 1.1 or later." }, 501)
	);
}

async function readBytes(routeCtx: RouteContext): Promise<Uint8Array> {
	if (routeCtx.input instanceof Uint8Array) return routeCtx.input;
	// EmDash without declared request bodies: read the raw body ourselves.
	return new Uint8Array(await routeCtx.request.clone().arrayBuffer());
}

/** A row sent back from the preview, or null when it is not one. */
function readPreviewedRow(value: unknown): PreviewedRow | null {
	const row = readRecord(value);
	const source = readRecord(row?.source);
	const cells = readRecord(source?.cells);
	if (!row || !source || !cells || !Number.isSafeInteger(source.line)) return null;
	const known = IMPORT_COLUMNS.filter((column) => cells[column] !== undefined);
	if (known.some((column) => typeof cells[column] !== "string")) return null;
	const after = readRecord(row.after);
	const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : undefined);
	const price = (key: string) =>
		typeof after?.[key] === "number" ? (after[key] as number) : undefined;
	return {
		source: {
			line: source.line as number,
			cells: Object.fromEntries(known.map((column) => [column, cells[column] as string])),
		},
		after: { shopPrice: price("shopPrice"), vendorPrice: price("vendorPrice") },
		productId: text("productId"),
		productUpdatedAt: text("productUpdatedAt"),
	};
}

export const importRoutes = {
	"admin/import/preview": {
		methods: ["POST"],
		// A little over the limit, so that a file just over it gets our own message.
		request: { body: "bytes", maxBytes: MAX_SHEET_BYTES + 64 * 1024 },
		handler: adminRoute(async (routeCtx, ctx) => {
			const host = requireHost(ctx);
			if (host instanceof Response) return host;
			const query = new URL(routeCtx.request.url).searchParams;
			const settings = await parseImportSettings(ctx, Object.fromEntries(query));
			const { rows, ignoredColumns } = readSheet(await readBytes(routeCtx));
			const catalogue = await loadCatalogue(ctx, host, rows);
			const repeated = repeatedSkus(rows);
			return json({
				rows: rows.map(
					(row) => planRow(row, catalogue, settings, repeated.get(row.line)).row,
				),
				ignoredColumns,
			});
		}),
	},

	"admin/import/apply": {
		methods: ["POST"],
		handler: adminRoute(async (routeCtx, ctx) => {
			const host = requireHost(ctx);
			if (host instanceof Response) return host;
			const input = readRecord(routeCtx.input);
			const rows = Array.isArray(input?.rows) ? input.rows.map(readPreviewedRow) : [];
			if (rows.length === 0 || rows.length > MAX_BATCH || rows.includes(null)) {
				return json({ error: `Send 1 to ${MAX_BATCH} rows from a preview.` }, 400);
			}
			const settings = await parseImportSettings(ctx, readRecord(input?.settings) ?? {});
			return json({
				results: await applyImport(ctx, host, settings, rows as PreviewedRow[]),
			});
		}),
	},

	"admin/import/settings": {
		methods: ["GET"],
		handler: adminRoute(async (routeCtx, ctx) => {
			const vendorId = new URL(routeCtx.request.url).searchParams.get("vendorId");
			return json(await lastImportSettings(ctx, vendorId || null));
		}),
	},
};
