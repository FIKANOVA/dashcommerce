/**
 * What each vendor owes the shop on a refunded order. An admin sets the
 * amount after a part refund and records what has been repaid.
 */

import { useState } from "react";
import { minorUnitsFactor } from "../../money";
import type { VendorDebt } from "../../vendors/repayments";
import { Button, Card, FormField, NumberInput, Table, toast, usePluginAPI } from "../kit";
import { T } from "../theme";
import { MoneyDisplay } from "../ui/MoneyDisplay";

export function VendorRepaymentsCard({
	orderId,
	debts,
	vendorNames,
	canEdit,
	onSaved,
}: {
	orderId: string;
	debts: VendorDebt[];
	vendorNames: Record<string, string>;
	/** False for non-admins, who can only read it. */
	canEdit: boolean;
	onSaved: () => Promise<void> | void;
}) {
	const [editing, setEditing] = useState<string | null>(null);
	if (debts.length === 0) return null;
	const name = (vendorId: string) => vendorNames[vendorId] ?? vendorId;
	const open = debts.find((debt) => debt.vendorId === editing);
	return (
		<Card title="Owed by vendors">
			<p style={{ color: T.textMuted, marginTop: 0 }}>
				The refund came out of the shop's balance and vendors keep what they were paid. Claim it
				back from them yourself and record it here. This moves no money.
			</p>
			<Table<VendorDebt>
				data={debts}
				getRowKey={(d) => d.vendorId}
				columns={[
					{ key: "vendor", header: "Vendor", render: (d) => name(d.vendorId) },
					{ key: "paid", header: "Was paid", render: (d) => <MoneyDisplay value={d.paid} /> },
					{
						key: "owed",
						header: "Owes",
						render: (d) => (d.owed ? <MoneyDisplay value={d.owed} /> : "Say how much"),
					},
					{ key: "repaid", header: "Repaid", render: (d) => <MoneyDisplay value={d.repaid} /> },
					{ key: "left", header: "Still owed", render: (d) => <StillOwed debt={d} /> },
					...(canEdit
						? [
								{
									key: "actions",
									header: "",
									render: (d: VendorDebt) => (
										<Button
											size="sm"
											aria-label={`Update ${name(d.vendorId)}`}
											onClick={() => setEditing(d.vendorId)}
										>
											Update
										</Button>
									),
								},
							]
						: []),
				]}
			/>
			{canEdit && open && (
				<RepaymentForm
					key={open.vendorId}
					orderId={orderId}
					debt={open}
					vendorName={name(open.vendorId)}
					onClose={() => setEditing(null)}
					onSaved={onSaved}
				/>
			)}
		</Card>
	);
}

function StillOwed({ debt }: { debt: VendorDebt }) {
	if (!debt.owed || !debt.outstanding) return <>—</>;
	const over = debt.repaid.amount - debt.owed.amount;
	if (over <= 0) return <MoneyDisplay value={debt.outstanding} />;
	return (
		<>
			Repaid <MoneyDisplay value={{ ...debt.repaid, amount: over }} /> too much
		</>
	);
}

export function RepaymentForm({
	orderId,
	debt,
	vendorName,
	onClose,
	onSaved,
}: {
	orderId: string;
	debt: VendorDebt;
	vendorName: string;
	onClose: () => void;
	onSaved: () => Promise<void> | void;
}) {
	const api = usePluginAPI();
	const { currency } = debt.paid;
	const factor = minorUnitsFactor(currency);
	const [owed, setOwed] = useState<number | undefined>(
		debt.owed ? debt.owed.amount / factor : undefined,
	);
	const [repaid, setRepaid] = useState<number | undefined>(debt.repaid.amount / factor);
	const [pending, setPending] = useState(false);

	async function save(): Promise<void> {
		if (owed === undefined) {
			toast.error("Say how much the vendor owes");
			return;
		}
		const owedMinor = Math.round(owed * factor);
		setPending(true);
		try {
			await api.post(`admin/orders/vendor-repayment?id=${encodeURIComponent(orderId)}`, {
				vendorId: debt.vendorId,
				// Sent only when changed, so an amount the shop worked out stays so.
				...(owedMinor === debt.owed?.amount ? {} : { owed: owedMinor }),
				repaid: Math.round((repaid ?? 0) * factor),
			});
			toast.success("Saved");
			onClose();
			await onSaved();
		} catch (err) {
			toast.error("Not saved", err instanceof Error ? err.message : String(err));
		} finally {
			setPending(false);
		}
	}

	return (
		<div style={{ marginTop: 16 }}>
			<strong>{vendorName}</strong>
			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
					gap: 12,
					margin: "8px 0 12px",
				}}
			>
				<FormField
					label={`Owes (${currency})`}
					description="Their part of the refund, up to what they were paid."
					htmlFor="dc-vendor-owes"
					required
				>
					<NumberInput
						id="dc-vendor-owes"
						value={owed}
						onChange={setOwed}
						min={0}
						max={debt.paid.amount / factor}
						step={1 / factor}
						disabled={pending}
					/>
				</FormField>
				<FormField
					label={`Repaid so far (${currency})`}
					description="The total, not only the latest payment."
					htmlFor="dc-vendor-repaid"
				>
					<NumberInput
						id="dc-vendor-repaid"
						value={repaid}
						onChange={setRepaid}
						min={0}
						step={1 / factor}
						disabled={pending}
					/>
				</FormField>
			</div>
			<div style={{ display: "flex", gap: 8 }}>
				<Button variant="primary" disabled={pending} onClick={save}>
					{pending ? "Saving…" : "Save"}
				</Button>
				<Button variant="secondary" disabled={pending} onClick={onClose}>
					Cancel
				</Button>
			</div>
		</div>
	);
}
