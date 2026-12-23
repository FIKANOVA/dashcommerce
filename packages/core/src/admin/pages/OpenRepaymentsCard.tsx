/** What vendors still owe the shop after refunds, on the Vendors page. */

import { useEffect, useState } from "react";
import type { OpenRepayment } from "../../vendors/repayments";
import { Alert, Card, Loading, Table, usePluginAPI } from "../kit";
import { T } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { MoneyDisplay } from "../ui/MoneyDisplay";

export function OpenRepaymentsCard() {
	const api = usePluginAPI();
	const [items, setItems] = useState<OpenRepayment[] | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		api
			.get<{ items: OpenRepayment[] }>("admin/vendors/repayments")
			.then((res) => setItems(res.items))
			.catch((err) => setError(err instanceof Error ? err.message : String(err)));
	}, [api]);

	return (
		<Card title="Owed to the shop">
			<p style={{ color: T.textMuted, marginTop: 0 }}>
				Refunded orders where a vendor was paid. Open an order to set what the vendor owes or to
				record a repayment.
			</p>
			{error ? (
				<Alert type="error" title="Could not load">
					{error}
				</Alert>
			) : items ? (
				<OpenRepaymentsTable items={items} />
			) : (
				<Loading />
			)}
		</Card>
	);
}

export function OpenRepaymentsTable({ items }: { items: OpenRepayment[] }) {
	if (items.length === 0) return <EmptyState title="No vendor owes the shop anything" />;
	return (
		<Table<OpenRepayment>
			data={items}
			getRowKey={(r) => `${r.orderId}:${r.vendorId}`}
			columns={[
				{
					key: "order",
					header: "Order",
					render: (r) => (
						<a href={`./orders#/orders/${encodeURIComponent(r.orderId)}`}>{r.orderNumber}</a>
					),
				},
				{ key: "vendor", header: "Vendor", render: (r) => r.vendorName ?? r.vendorId },
				{
					key: "owed",
					header: "Owes",
					render: (r) => (r.owed ? <MoneyDisplay value={r.owed} /> : "Not set"),
				},
				{ key: "repaid", header: "Repaid", render: (r) => <MoneyDisplay value={r.repaid} /> },
				{
					key: "left",
					header: "Still owed",
					render: (r) => (r.outstanding ? <MoneyDisplay value={r.outstanding} /> : "—"),
				},
			]}
		/>
	);
}
