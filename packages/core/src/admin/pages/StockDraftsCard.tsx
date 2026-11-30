/**
 * Settings → Stock-only drafts (admin only).
 *
 * Before live stock, each sale wrote the product's stock through EmDash's
 * content API, which on a product with revisions saved a draft instead.
 * This finds those drafts. EmDash's plugin API can't discard a draft, so
 * the card lists them and says how to discard each one in the editor.
 */

import { useState } from "react";
import { Alert, Button, Card, Table, toast, usePluginAPI } from "../kit";

interface StockDraft {
	productId: string;
	title: string;
	kind: "stock-only" | "mixed" | "unchecked";
	draftStock?: unknown;
	liveStock?: unknown;
}

interface DraftsResponse {
	drafts: StockDraft[];
	count: number;
	canCheckDrafts: boolean;
}

const KIND_TEXT: Record<StockDraft["kind"], string> = {
	"stock-only": "Only stock changed. Discard the draft.",
	mixed: "Also has your edits. Set Stock quantity back to the live number, then publish.",
	unchecked: "Has a draft DashCommerce couldn't read. Check it.",
};

function editorHref(productId: string): string {
	return `/_emdash/admin/content/products/${encodeURIComponent(productId)}`;
}

export function StockDraftsCard() {
	const api = usePluginAPI();
	const [result, setResult] = useState<DraftsResponse | null>(null);
	const [checking, setChecking] = useState(false);

	async function check() {
		setChecking(true);
		try {
			setResult(await api.get<DraftsResponse>("admin/stock/drafts"));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Couldn't check drafts");
		} finally {
			setChecking(false);
		}
	}

	return (
		<Card title="Stock-only drafts">
			<p style={{ marginTop: 0 }}>
				Older versions of DashCommerce saved each sale's stock as a product draft. Publishing one
				of those drafts would set the product's stock to an old number. Check for them here. This
				only reads; nothing is changed.
			</p>
			<Button variant="secondary" onClick={check} disabled={checking}>
				{checking ? "Checking…" : "Check for stock-only drafts"}
			</Button>
			{result && result.count === 0 && (
				<Alert type="success">No product has a stock draft.</Alert>
			)}
			{result && result.count > 0 && (
				<>
					<Alert type="warning" title={`${result.count} product${result.count === 1 ? "" : "s"} with a stock draft`}>
						Open each product and choose Discard changes (for a stock-only draft). Live stock isn't
						affected either way: DashCommerce keeps it in DashCommerce → Stock.
						{!result.canCheckDrafts &&
							" This EmDash version doesn't let DashCommerce read drafts, so every product with a draft is listed."}
					</Alert>
					<Table
						data={result.drafts}
						getRowKey={(d) => d.productId}
						columns={[
							{
								key: "title",
								header: "Product",
								render: (d) => <a href={editorHref(d.productId)}>{d.title}</a>,
							},
							{
								key: "stock",
								header: "Draft / live stock",
								render: (d) =>
									d.kind === "unchecked" ? "—" : `${String(d.draftStock ?? "—")} / ${String(d.liveStock ?? "—")}`,
							},
							{ key: "kind", header: "What to do", render: (d) => KIND_TEXT[d.kind] },
						]}
					/>
				</>
			)}
		</Card>
	);
}
