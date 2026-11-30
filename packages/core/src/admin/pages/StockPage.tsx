/**
 * Stock: DashCommerce's live stock for every tracked product and variant.
 *
 * Live stock is what sales, refunds and counter sales move. The product's
 * Stock quantity field is the merchant's starting number: publishing a new
 * number resets live stock to it. "Set" here records an adjustment instead.
 */

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Loading, Table, toast, usePluginAPI } from "../kit";

interface StockRow {
	productId: string;
	variantId?: string;
	title: string;
	onHand: number;
	merchantQuantity: number;
	baselineAt: string | null;
	lowStockThreshold: number | null;
}

function rowKey(r: StockRow): string {
	return r.variantId ? `${r.productId}:${r.variantId}` : r.productId;
}

function SetStock({ row, onSaved }: { row: StockRow; onSaved: () => void }) {
	const api = usePluginAPI();
	const [value, setValue] = useState(String(row.onHand));
	const [saving, setSaving] = useState(false);
	const quantity = Number(value);
	const valid = value.trim() !== "" && Number.isInteger(quantity) && quantity >= 0;

	async function save() {
		if (!valid) return;
		setSaving(true);
		try {
			await api.post("admin/stock/set", {
				productId: row.productId,
				...(row.variantId ? { variantId: row.variantId } : {}),
				quantity,
			});
			toast.success(`${row.title}: stock set to ${quantity}`);
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Couldn't set stock");
		} finally {
			setSaving(false);
		}
	}

	return (
		<span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
			<input
				type="number"
				min={0}
				step={1}
				inputMode="numeric"
				aria-label={`New stock for ${row.title}`}
				value={value}
				onChange={(e) => setValue(e.currentTarget.value)}
				style={{ width: 80 }}
			/>
			<Button
				size="sm"
				variant="secondary"
				disabled={!valid || saving || quantity === row.onHand}
				onClick={save}
			>
				{saving ? "Saving…" : "Set"}
			</Button>
		</span>
	);
}

export function StockPage() {
	const api = usePluginAPI();
	const [rows, setRows] = useState<StockRow[] | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(() => {
		api
			.get<{ items: StockRow[] }>("admin/stock")
			.then((r) => setRows(r.items ?? []))
			.catch((err) => setError(err instanceof Error ? err.message : "Couldn't load stock"));
	}, [api]);

	useEffect(load, [load]);

	return (
		<div>
			<h1 style={{ marginTop: 0 }}>Stock</h1>
			<Alert type="info">
				Live stock goes down when an order is paid and back up on a refund or cancellation. A
				product's Stock quantity field is its starting stock: publishing a new number there
				resets live stock to it. Saving a draft doesn't. Use Set to correct a count without
				editing the product.
			</Alert>
			<Card>
				{error ? (
					<Alert type="error">{error}</Alert>
				) : rows === null ? (
					<Loading />
				) : (
					<Table
						data={rows}
						getRowKey={rowKey}
						emptyMessage="No products track stock. Turn on Manage stock on a product to see it here."
						columns={[
							{ key: "title", header: "Product", render: (r) => r.title },
							{
								key: "onHand",
								header: "Live stock",
								render: (r) =>
									r.onHand < 0 ? (
										<strong>{r.onHand} (oversold by {-r.onHand})</strong>
									) : r.lowStockThreshold !== null && r.onHand < r.lowStockThreshold ? (
										<strong>{r.onHand} (low)</strong>
									) : (
										String(r.onHand)
									),
							},
							{
								key: "merchantQuantity",
								header: "Starting stock",
								render: (r) =>
									r.baselineAt
										? `${r.merchantQuantity} (since ${new Date(r.baselineAt).toLocaleDateString()})`
										: String(r.merchantQuantity),
							},
							{
								key: "set",
								header: "Set live stock",
								render: (r) => <SetStock key={`${rowKey(r)}:${r.onHand}`} row={r} onSaved={load} />,
							},
						]}
					/>
				)}
			</Card>
		</div>
	);
}
