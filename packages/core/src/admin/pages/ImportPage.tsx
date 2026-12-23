/**
 * Import products (`/import`): upload an Excel or CSV sheet, check every price,
 * then save the good rows as drafts. The server reads the sheet and works the
 * prices out; this page shows them and sends the rows back 10 at a time.
 */

import { API_BASE, apiFetch } from "@emdash-cms/admin";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { FILE_TOO_BIG, MAX_ROWS, MAX_SHEET_BYTES } from "../../import/columns";
import type {
	ImportPreview,
	ImportPrices,
	ImportResult,
	ImportRow,
	ImportSettings,
} from "../../import/types";
import { minorUnitsFactor } from "../../money";
import type { Vendor } from "../../types";
import { downloadCsv, downloadText } from "../csv";
import {
	IMPORT_TEMPLATE,
	type RunFailure,
	previewProblemsFirst,
	readFailure,
	resultRows,
	saveInBatches,
	toSave,
} from "../import-run";
import {
	AdminApiError,
	Alert,
	Button,
	Card,
	FormField,
	Loading,
	MoneyMinor,
	NumberInput,
	Select,
	currencyOptions,
	usePluginAPI,
} from "../kit";
import { responseError } from "../response-error";
import { T } from "../theme";

const PREVIEW_URL = `${API_BASE}/plugins/dashcommerce/admin/import/preview`;
const PRODUCTS_URL = "/_emdash/admin/content/products";
/** Long enough for a 2 MB file on a slow phone connection. */
const PREVIEW_TIMEOUT_MS = 120_000;
const SAVE_TIMEOUT_MS = 60_000;

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const listStyle: CSSProperties = { listStyle: "none", margin: 0, padding: 0 };
const itemStyle: CSSProperties = { padding: "10px 0", borderTop: `1px solid ${T.hairline}` };
const fileStyle: CSSProperties = {
	width: "100%",
	boxSizing: "border-box",
	padding: "8px 10px",
	border: `1px solid ${T.border}`,
	borderRadius: 6,
	background: T.inputBg,
	color: T.inputFg,
	cursor: "pointer",
};
const hintStyle: CSSProperties = { margin: "4px 0", color: T.textMuted, fontSize: "0.9em" };

const ACTIONS: Record<ImportRow["action"], { label: string; colour: string }> = {
	create: { label: "New", colour: T.success },
	update: { label: "Changed", colour: T.info },
	unchanged: { label: "Unchanged", colour: T.textMuted },
	error: { label: "Has a problem", colour: T.danger },
};

const CHANGES: Record<ImportRow["changes"][number], string> = {
	sku: "SKU",
	name: "name",
	vendor_list_price: "vendor's pay",
	shop_price: "shop price",
	description: "description",
	category: "category",
	stock: "stock",
	weight_grams: "weight",
	picture: "picture",
	vendor_id: "vendor",
};

function Price({
	label,
	from,
	to,
	currency,
}: { label: string; from?: number; to: number; currency: string }) {
	const changed = from !== undefined && from !== to;
	return (
		<div>
			<dt style={{ color: T.textMuted, fontSize: "0.85em" }}>{label}</dt>
			<dd style={{ margin: 0 }}>
				{changed && (
					<>
						<s style={{ color: T.textMuted }}>
							<MoneyMinor amount={from} currency={currency} />
						</s>
						{" → "}
					</>
				)}
				<strong>
					<MoneyMinor amount={to} currency={currency} />
				</strong>
			</dd>
		</div>
	);
}

function Prices({
	before,
	after,
	currency,
}: { before?: ImportPrices; after: ImportPrices; currency: string }) {
	const { shopPrice, vendorPrice } = after;
	return (
		<dl
			style={{
				display: "grid",
				gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
				gap: "4px 16px",
				margin: "6px 0 0",
			}}
		>
			{shopPrice !== undefined && (
				<Price label="Shop price" from={before?.shopPrice} to={shopPrice} currency={currency} />
			)}
			{vendorPrice !== undefined && (
				<Price
					label="Vendor is paid"
					from={before?.vendorPrice}
					to={vendorPrice}
					currency={currency}
				/>
			)}
			{shopPrice !== undefined && vendorPrice !== undefined && (
				<Price
					label="Left for the shop, before fees"
					to={shopPrice - vendorPrice}
					currency={currency}
				/>
			)}
		</dl>
	);
}

export function PreviewList({ rows, currency }: { rows: ImportRow[]; currency: string }) {
	return (
		<ul style={listStyle}>
			{previewProblemsFirst(rows).map((row) => {
				const action = ACTIONS[row.action];
				return (
					<li key={row.line} style={itemStyle}>
						<div style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
							<span style={{ color: action.colour, fontWeight: 600 }}>{action.label}</span>
							<span style={{ color: T.textMuted }}>Row {row.line}</span>
							<span style={{ overflowWrap: "anywhere" }}>
								<strong>{row.sku}</strong> {row.name}
							</span>
						</div>
						{row.problems.length > 0 && (
							<ul style={{ margin: "4px 0 0", paddingLeft: 18, color: T.danger }}>
								{row.problems.map((problem) => (
									<li key={problem} style={{ overflowWrap: "anywhere" }}>
										{problem}
									</li>
								))}
							</ul>
						)}
						{row.after && row.action !== "error" && (
							<Prices before={row.before} after={row.after} currency={currency} />
						)}
						{row.action === "update" && (
							<p style={hintStyle}>
								Changes: {row.changes.map((change) => CHANGES[change]).join(", ")}
							</p>
						)}
					</li>
				);
			})}
		</ul>
	);
}

export function ResultList({ results }: { results: ImportResult[] }) {
	return (
		<ul style={listStyle}>
			{[...results]
				.sort((a, b) => Number(a.ok) - Number(b.ok))
				.map((result) => (
					<li key={result.line} style={itemStyle}>
						<span style={{ color: result.ok ? T.success : T.danger, fontWeight: 600 }}>
							{result.ok ? "Saved" : "Not saved"}
						</span>{" "}
						<span style={{ color: T.textMuted }}>Row {result.line}</span>{" "}
						{result.productId ? (
							<a
								href={`${PRODUCTS_URL}/${encodeURIComponent(result.productId)}`}
								style={{ color: T.info, overflowWrap: "anywhere" }}
							>
								{result.sku}
							</a>
						) : (
							<strong style={{ overflowWrap: "anywhere" }}>{result.sku}</strong>
						)}
						<p style={hintStyle}>{result.message}</p>
					</li>
				))}
		</ul>
	);
}

export function ImportFailure({
	failure,
	saved,
	total,
	onRetry,
	onPreviewAgain,
}: {
	failure: RunFailure;
	saved: number;
	total: number;
	onRetry: () => void;
	onPreviewAgain: () => void;
}) {
	const server = failure.kind === "server";
	return (
		<Alert type="error">
			<p style={{ margin: "0 0 8px" }}>
				{failure.kind === "network" && `Connection lost after ${saved} of ${total}.`}
				{server &&
					"The shop could not finish. Saved rows are safe. Preview the sheet again to carry on."}
				{failure.kind === "refused" && failure.message}
			</p>
			<Button onClick={server ? onPreviewAgain : onRetry}>
				{server ? "Preview again" : "Try again"}
			</Button>
		</Alert>
	);
}

export function LoadFailure({ failure, onRetry }: { failure: RunFailure; onRetry: () => void }) {
	if (failure.kind === "refused") return <Alert type="error">{failure.message}</Alert>;
	return (
		<Alert type="error">
			<p style={{ margin: "0 0 8px" }}>
				This page could not load. Check your connection, then try again.
			</p>
			<Button onClick={onRetry}>Try again</Button>
		</Alert>
	);
}

/** Warn before leaving while rows are being saved, by a link in the admin or by closing the tab. */
function useLeaveWarning(active: boolean): void {
	useEffect(() => {
		if (!active) return;
		const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		const onClick = (event: MouseEvent) => {
			const link = (event.target as Element | null)?.closest?.("a[href]");
			if (!link || link.getAttribute("target") === "_blank") return;
			if (!window.confirm("Products are still being saved. Leave this page?")) {
				event.preventDefault();
				event.stopPropagation();
			}
		};
		window.addEventListener("beforeunload", onUnload);
		document.addEventListener("click", onClick, true);
		return () => {
			window.removeEventListener("beforeunload", onUnload);
			document.removeEventListener("click", onClick, true);
		};
	}, [active]);
}

interface ShopChoices {
	vendors: Vendor[];
	currencies: string[];
}

interface Shown extends ImportPreview {
	settings: ImportSettings;
}

function Heading({ children }: { children: ReactNode }) {
	return <h2 style={{ margin: 0, fontSize: "1rem", fontWeight: 600 }}>{children}</h2>;
}

export function ImportPage() {
	const api = usePluginAPI();
	const busyNow = useRef(false);
	const [choices, setChoices] = useState<ShopChoices | null>(null);
	const [loadFailure, setLoadFailure] = useState<RunFailure | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [settings, setSettings] = useState<ImportSettings | null>(null);
	const [file, setFile] = useState<File | null>(null);
	const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
	const [fileError, setFileError] = useState<string | null>(null);
	const [preview, setPreview] = useState<Shown | null>(null);
	const [results, setResults] = useState<ImportResult[]>([]);
	const [left, setLeft] = useState<ImportRow[]>([]);
	const [failure, setFailure] = useState<RunFailure | null>(null);
	useLeaveWarning(busy === "saving");

	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` loads the page again
	useEffect(() => {
		let alive = true;
		(async () => {
			// First, because it alone is refused to people who are not admins.
			const last = await api.get<ImportSettings>("admin/import/settings");
			const shop = await api.get<{ enabledCurrencies?: string[] }>("admin/settings");
			// A shop without vendors answers with an error here.
			const vendors = await api
				.get<{ items: Vendor[] }>("admin/vendors", { limit: 200 })
				.catch((error) => {
					if (error instanceof AdminApiError && error.status < 500) return { items: [] };
					throw error;
				});
			if (!alive) return;
			setChoices({
				vendors: vendors.items ?? [],
				currencies: shop.enabledCurrencies?.length ? shop.enabledCurrencies : [last.currency],
			});
			setSettings(last);
		})().catch((error) => {
			if (alive) setLoadFailure(readFailure(error));
		});
		return () => {
			alive = false;
		};
	}, [api, attempt]);

	/** What is on screen no longer matches the file or the settings. */
	function clearPreview() {
		setPreview(null);
		setResults([]);
		setLeft([]);
		setFailure(null);
		setFileError(null);
	}

	function change(next: Partial<ImportSettings>) {
		setSettings((current) => (current ? { ...current, ...next } : current));
		clearPreview();
	}

	async function changeVendor(vendorId: string) {
		change({ vendorId: vendorId || null });
		try {
			const last = await api.get<ImportSettings>("admin/import/settings", { vendorId });
			setSettings((current) => (current?.vendorId === last.vendorId ? last : current));
		} catch (error) {
			setFileError(
				error instanceof AdminApiError
					? error.message
					: "Could not load this vendor's last settings. Check the numbers below.",
			);
		}
	}

	/** Run one job at a time: a second tap on a slow connection does nothing. */
	async function once(job: "reading" | "saving", run: () => Promise<void>) {
		if (busyNow.current) return;
		busyNow.current = true;
		setBusy(job);
		try {
			await run();
		} finally {
			busyNow.current = false;
			setBusy(null);
		}
	}

	const showPreview = () =>
		once("reading", async () => {
			if (!file || !settings) return;
			clearPreview();
			if (file.size > MAX_SHEET_BYTES) return setFileError(FILE_TOO_BIG);
			let bytes: ArrayBuffer;
			try {
				bytes = await file.arrayBuffer();
			} catch {
				setFile(null);
				return setFileError("The file has changed since you chose it. Choose it again.");
			}
			const query = new URLSearchParams({
				vendorId: settings.vendorId ?? "",
				currency: settings.currency,
				markupPercent: String(settings.markupPercent),
				minMarkup: String(settings.minMarkup),
				feePercent: String(settings.feePercent),
			});
			try {
				const response = await apiFetch(`${PREVIEW_URL}?${query}`, {
					method: "POST",
					headers: { "Content-Type": "application/octet-stream" },
					body: bytes,
					signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
				});
				if (!response.ok) throw await responseError(response, "The shop could not read the sheet.");
				const answer = (await response.json()) as ImportPreview | { data: ImportPreview };
				setPreview({ ...("data" in answer ? answer.data : answer), settings });
			} catch (error) {
				const why = readFailure(error);
				if (why.kind === "refused") setFileError(why.message);
				else if (why.kind === "server") setFileError("The shop could not read the sheet. Try again.");
				else setFileError("Connection lost. Nothing was saved. Try again.");
			}
		});

	const save = (rows: ImportRow[], already: ImportResult[]) =>
		once("saving", async () => {
			if (!preview) return;
			setFailure(null);
			setLeft(rows);
			const run = await saveInBatches(
				(body) =>
					api.post("admin/import/apply", body, { signal: AbortSignal.timeout(SAVE_TIMEOUT_MS) }),
				preview.settings,
				rows,
				(done) => setResults([...already, ...done]),
			);
			setResults([...already, ...run.results]);
			setLeft(run.left);
			setFailure(run.failure ?? null);
		});

	if (loadFailure) {
		return (
			<LoadFailure
				failure={loadFailure}
				onRetry={() => {
					setLoadFailure(null);
					setAttempt((count) => count + 1);
				}}
			/>
		);
	}
	if (!choices || !settings) return <Loading />;

	const factor = minorUnitsFactor(settings.currency);
	const saving = busy === "saving";
	const ready = preview ? toSave(preview.rows) : [];
	const count = (action: ImportRow["action"]) =>
		preview?.rows.filter((row) => row.action === action).length ?? 0;
	const started = saving || results.length > 0 || failure !== null;
	const savedCount = results.filter((result) => result.ok).length;
	const finished = started && !saving && !failure;

	return (
		<div
			style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16, color: T.text }}
		>
			<Card title={<Heading>1. Fill in a sheet</Heading>}>
				<p style={{ margin: "0 0 10px" }}>
					Use one row for each product, up to {MAX_ROWS}. A product already in the shop is found by
					its SKU, and an empty cell leaves that detail as it is.
				</p>
				<Button onClick={() => downloadText("products-template.csv", IMPORT_TEMPLATE)}>
					Download the template
				</Button>
				<details style={{ marginTop: 10 }}>
					<summary style={{ cursor: "pointer" }}>What goes in each column?</summary>
					<dl style={{ margin: "8px 0 0" }}>
						{COLUMN_HELP.map(([name, help]) => (
							<div key={name} style={{ marginBottom: 6 }}>
								<dt>
									<code>{name}</code>
								</dt>
								<dd style={{ margin: 0, color: T.textMuted }}>{help}</dd>
							</div>
						))}
					</dl>
				</details>
			</Card>

			<Card title={<Heading>2. Set the prices and choose the file</Heading>}>
				<fieldset disabled={busy !== null} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
					<legend style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
						Pricing and file
					</legend>
					<div
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))",
							gap: "0 16px",
						}}
					>
						{choices.vendors.length > 0 && (
							<FormField label="Vendor" htmlFor="dc-import-vendor">
								<Select
									id="dc-import-vendor"
									value={settings.vendorId ?? ""}
									options={[
										{ value: "", label: "None: the shop's own products" },
										...choices.vendors.map(({ id, name }) => ({ value: id, label: name })),
									]}
									onChange={(event) => void changeVendor(event.currentTarget.value)}
								/>
							</FormField>
						)}
						<FormField label="Currency" htmlFor="dc-import-currency">
							<Select
								id="dc-import-currency"
								value={settings.currency}
								options={currencyOptions(choices.currencies).map(({ value, label }) => ({
									value,
									label,
								}))}
								onChange={(event) => {
									const currency = event.currentTarget.value;
									const minMarkup = Math.round(
										(settings.minMarkup / factor) * minorUnitsFactor(currency),
									);
									change({ currency, minMarkup });
								}}
							/>
						</FormField>
						{settings.vendorId && (
							<>
								<FormField
									label="Markup"
									htmlFor="dc-import-markup"
									description="Added to the vendor's list price to make the shop price."
								>
									<NumberInput
										id="dc-import-markup"
										value={settings.markupPercent}
										min={0}
										max={1000}
										suffix="%"
										onChange={(value) => change({ markupPercent: value ?? 0 })}
									/>
								</FormField>
								<FormField
									label="Smallest markup"
									htmlFor="dc-import-min-markup"
									description="Used when the percentage comes to less than this."
								>
									<NumberInput
										id="dc-import-min-markup"
										value={settings.minMarkup / factor}
										min={0}
										suffix={settings.currency}
										onChange={(value) => change({ minMarkup: Math.round((value ?? 0) * factor) })}
									/>
								</FormField>
								<FormField
									label="Payment fee"
									htmlFor="dc-import-fee"
									description="Share of the shop price taken off the vendor's pay."
								>
									<NumberInput
										id="dc-import-fee"
										value={settings.feePercent}
										min={0}
										max={20}
										suffix="%"
										onChange={(value) => change({ feePercent: value ?? 0 })}
									/>
								</FormField>
							</>
						)}
					</div>
					<FormField label="Sheet (.xlsx or .csv)" htmlFor="dc-import-file">
						<input
							id="dc-import-file"
							type="file"
							accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
							style={fileStyle}
							onChange={(event) => {
								setFile(event.currentTarget.files?.[0] ?? null);
								clearPreview();
							}}
						/>
					</FormField>
				</fieldset>
				{fileError && <Alert type="error">{fileError}</Alert>}
				<div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
					<Button
						variant="primary"
						disabled={!file || busy !== null}
						onClick={() => void showPreview()}
					>
						Preview
					</Button>
					<span role="status" style={{ color: T.textMuted }}>
						{busy === "reading" ? "Reading your sheet…" : "Nothing is saved until you import."}
					</span>
				</div>
			</Card>

			{preview && (
				<Card title={<Heading>3. {started ? "Import" : "Check, then import"}</Heading>}>
					{preview.ignoredColumns.length > 0 && !started && (
						<Alert type="info">Ignored columns: {preview.ignoredColumns.join(", ")}.</Alert>
					)}
					{preview.rows.length === 0 && <p>This sheet has no products in it.</p>}
					{preview.rows.length > 0 && !started && (
						<>
							<p style={{ margin: "0 0 10px" }}>
								{count("create")} new, {count("update")} changed, {count("unchanged")} unchanged,{" "}
								{count("error")} with a problem.
								{count("error") > 0 && " Rows with a problem are left out."}
							</p>
							<Button
								variant="primary"
								disabled={ready.length === 0 || busy !== null}
								onClick={() => void save(ready, [])}
							>
								{ready.length === 0 ? "Nothing to import" : `Import ${plural(ready.length, "product")}`}
							</Button>
							<div style={{ marginTop: 12 }}>
								<PreviewList rows={preview.rows} currency={preview.settings.currency} />
							</div>
						</>
					)}
					{started && (
						<>
							<p role="status" style={{ margin: "0 0 10px" }}>
								{finished ? "Finished. " : ""}
								Saved {savedCount} of {ready.length}.
							</p>
							{saving && (
								<progress
									aria-label="Products saved"
									max={ready.length}
									value={results.length}
									style={{ width: "100%" }}
								/>
							)}
							{failure && !saving && (
								<ImportFailure
									failure={failure}
									saved={savedCount}
									total={ready.length}
									onRetry={() => void save(left, results)}
									onPreviewAgain={() => void showPreview()}
								/>
							)}
							{!saving && results.length > 0 && (
								<div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
									<a href={PRODUCTS_URL} style={{ color: T.info }}>
										Open products to publish them
									</a>
									<Button onClick={() => downloadCsv("import-results.csv", resultRows(results))}>
										Download the results
									</Button>
								</div>
							)}
							<div style={{ marginTop: 12 }}>
								<ResultList results={results} />
							</div>
						</>
					)}
				</Card>
			)}
		</div>
	);
}

const COLUMN_HELP: Array<[string, string]> = [
	["sku", "Needed on every row. Must appear once in the sheet."],
	["name", "Needed for a new product. Up to 200 characters."],
	["vendor_list_price", "What the vendor charges. Needed when you choose a vendor."],
	[
		"shop_price",
		"What shoppers pay. Needed for the shop's own products. With a vendor, it replaces the markup.",
	],
	["description", "Plain text. A blank line starts a new paragraph."],
	["category", "Name or slug of a category that exists. Only for products not yet published."],
	["stock", "Whole number. Empty on a new product means stock is not tracked. A new number replaces what is left when you publish; the same number as last time changes nothing."],
	["weight_grams", "Whole number."],
	["picture", "File name of a picture already in the media library. Only for new products."],
];
