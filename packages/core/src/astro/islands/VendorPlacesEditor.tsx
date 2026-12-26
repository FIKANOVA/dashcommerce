import { type CSSProperties, useId, useMemo, useState } from "react";
import { getCountryName } from "../countries";
import { minorToInput } from "../minor-units";
import {
	type PastedPlace,
	type PlaceDraft,
	type RegionNames,
	mergePlaces,
	parsePastedPlaces,
	placeKey,
	placeLabel,
	readyToAdd,
} from "../vendor-places";
import type { RuleDraft } from "../vendor-settings";

/**
 * The places of one shipping rule, each with its own fee: a list to edit, one
 * place to add by hand, and a box to paste many into. Used by the vendor's
 * settings page and by the admin's vendor form, so it takes its colours and
 * fonts from the page around it. It saves nothing itself.
 */

const box: CSSProperties = {
	border: "1px solid color-mix(in srgb, currentColor 25%, transparent)",
	borderRadius: 6,
	padding: 12,
	margin: "8px 0",
	minWidth: 0,
};
const field: CSSProperties = {
	width: "100%",
	boxSizing: "border-box",
	padding: "6px 8px",
	font: "inherit",
	color: "inherit",
	background: "transparent",
	border: "1px solid color-mix(in srgb, currentColor 35%, transparent)",
	borderRadius: 4,
};
/** The admin strips a plain button's border, so one looks like text without this. */
const button = (disabled = false): CSSProperties => ({
	padding: "8px 12px",
	font: "inherit",
	color: "inherit",
	background: "transparent",
	border: "1px solid color-mix(in srgb, currentColor 45%, transparent)",
	borderRadius: 4,
	cursor: disabled ? "not-allowed" : "pointer",
	opacity: disabled ? 0.5 : 1,
});
const line: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end" };
const hint: CSSProperties = { fontSize: "0.85em", margin: "4px 0 8px" };

const STATUS = { new: "New", changed: "Changed", unchanged: "Unchanged", wrong: "Fix this" };

function pastedText(row: PastedPlace, name: string, currency: string): string {
	if (row.error) return row.error;
	const amount = `${currency} ${minorToInput(row.fee ?? 0, currency)}`;
	const was =
		row.status === "changed" && row.oldFee !== undefined
			? ` (was ${currency} ${minorToInput(row.oldFee, currency)})`
			: "";
	return `${STATUS[row.status]}: ${name}, ${row.free ? `Free delivery (${amount})` : amount}${was}`;
}

export default function VendorPlacesEditor({
	ruleNumber,
	draft,
	currencies,
	regions,
	disabled,
	onChange,
}: {
	ruleNumber: number;
	draft: RuleDraft;
	currencies: readonly string[];
	regions: RegionNames;
	disabled: boolean;
	onChange: (patch: Partial<RuleDraft>) => void;
}) {
	const id = useId();
	const [country] = draft.countries;
	const table = country ? regions[country] : undefined;
	const places = draft.places ?? [];
	const paste = draft.paste ?? "";
	const [currency, setCurrency] = useState(currencies[0] ?? "");
	const [region, setRegion] = useState("");
	const [area, setArea] = useState("");
	const pasted = useMemo(
		() =>
			country && paste.trim()
				? parsePastedPlaces(paste, { country, currency, regions, existing: draft.places ?? [] })
				: [],
		[country, currency, paste, regions, draft.places],
	);

	if (draft.countries.length > 1 && places.length > 0) {
		return (
			<p style={hint} role="alert">
				This rule lists places, so it can cover one country only.
			</p>
		);
	}
	if (draft.countries.length !== 1 || !country || (!table && places.length === 0)) return null;

	const label = table?.label ?? "Region";
	const name = (place: Pick<PlaceDraft, "region" | "area">) => placeLabel(place, country, regions);
	const setPlaces = (next: PlaceDraft[]) => onChange({ places: next });
	const added = { region, area: area.replace(/\s+/g, " ").trim() };
	const exists = places.some((place) => placeKey(place) === placeKey(added));
	const wrong = pasted.filter((row) => row.status === "wrong").length;

	return (
		<fieldset style={box} disabled={disabled}>
			<legend>
				Rule {ruleNumber}: places in {getCountryName(country)} with their own fee
			</legend>
			{places.length === 0 ? (
				<p style={hint}>One fee for the whole country. Add places to charge by location.</p>
			) : (
				<>
					<p style={hint}>
						An area's fee is used before its {label.toLowerCase()}'s. The fee below the list covers
						everywhere else.
					</p>
					<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
						{places.map((place, index) => (
							<li
								// biome-ignore lint/suspicious/noArrayIndexKey: a wrong draft can hold a place twice
								key={`${placeKey(place)}-${index}`}
								style={{
									...line,
									padding: "8px 0",
									borderBottom: "1px solid color-mix(in srgb, currentColor 15%, transparent)",
								}}
							>
								<span style={{ flex: "1 1 9rem", overflowWrap: "anywhere" }}>{name(place)}</span>
								{currencies.map((code) => (
									<label key={code} style={{ flex: "0 1 7rem" }}>
										<span style={{ fontSize: "0.8em" }}>{code}</span>
										<input
											style={field}
											inputMode="decimal"
											aria-label={`Fee for ${name(place)} in ${code}`}
											value={place.fees[code] ?? ""}
											onChange={(e) => {
												const fees = { ...place.fees, [code]: e.currentTarget.value };
												setPlaces(places.map((p, i) => (i === index ? { ...p, fees } : p)));
											}}
										/>
									</label>
								))}
								<button
									type="button"
									style={button(disabled)}
									aria-label={`Remove ${name(place)}`}
									onClick={() => setPlaces(places.filter((_, i) => i !== index))}
								>
									Remove
								</button>
							</li>
						))}
					</ul>
				</>
			)}

			{table && (
				<>
					<div style={{ ...line, marginTop: 12 }}>
						<label style={{ flex: "1 1 9rem" }}>
							{label}
							<select
								style={field}
								value={region}
								onChange={(e) => setRegion(e.currentTarget.value)}
							>
								<option value="">Choose a {label.toLowerCase()}</option>
								{[...table.regions]
									.sort((a, b) => a.name.localeCompare(b.name))
									.map((r) => (
										<option key={r.code} value={r.code}>
											{r.name}
										</option>
									))}
							</select>
						</label>
						<label style={{ flex: "1 1 9rem" }}>
							Area (empty for the whole {label.toLowerCase()})
							<input
								style={field}
								value={area}
								maxLength={80}
								onChange={(e) => setArea(e.currentTarget.value)}
							/>
						</label>
						<button
							type="button"
							style={button(disabled || !region || exists)}
							disabled={!region || exists}
							onClick={() => {
								setPlaces([...places, { ...added, fees: {} }]);
								setArea("");
							}}
						>
							Add place
						</button>
					</div>
					{region && exists && <p style={hint}>{name(added)} is already in the list.</p>}

					<details style={{ marginTop: 12 }} open={paste ? true : undefined}>
						<summary>Paste places from a spreadsheet</summary>
						<p style={hint} id={`${id}-help`}>
							One place a line: {label.toLowerCase()}, area, fee. Leave the area empty for the whole{" "}
							{label.toLowerCase()}. Pasting adds and updates places. It never removes one.
						</p>
						{currencies.length > 1 && (
							<label>
								Currency of the fees
								<select
									style={field}
									value={currency}
									onChange={(e) => setCurrency(e.currentTarget.value)}
								>
									{currencies.map((code) => (
										<option key={code}>{code}</option>
									))}
								</select>
							</label>
						)}
						<label>
							Places and fees in {currency}
							<textarea
								style={{ ...field, minHeight: "7rem", fontFamily: "monospace" }}
								aria-describedby={`${id}-help`}
								value={paste}
								onChange={(e) => onChange({ paste: e.currentTarget.value })}
							/>
						</label>
						<output>
							{paste.trim() && (
								<span style={{ ...hint, display: "block" }}>
									{pasted.length === 0
										? "No places found yet."
										: wrong > 0
											? `${wrong} of ${pasted.length} rows to fix before they can be added.`
											: `${pasted.length} rows read. Nothing is saved until you press Save.`}
								</span>
							)}
						</output>
						{pasted.length > 0 && (
							<ul style={{ margin: "0 0 8px", paddingLeft: 18, overflowWrap: "anywhere" }}>
								{pasted.map((row) => (
									<li key={row.row} style={row.error ? { fontWeight: 600 } : undefined}>
										{pastedText(row, name(row), currency)}
									</li>
								))}
							</ul>
						)}
						<div style={line}>
							<button
								type="button"
								style={button(disabled || !readyToAdd(pasted))}
								disabled={!readyToAdd(pasted)}
								onClick={() =>
									onChange({ places: mergePlaces(places, pasted, currency), paste: "" })
								}
							>
								Add these places
							</button>
							<button
								type="button"
								style={button(disabled || !paste)}
								disabled={!paste}
								onClick={() => onChange({ paste: "" })}
							>
								Clear
							</button>
						</div>
					</details>
				</>
			)}
		</fieldset>
	);
}
