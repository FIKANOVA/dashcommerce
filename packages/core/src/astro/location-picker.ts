/**
 * Country, region and area pickers for a checkout form, fed by
 * `cart/shipping-regions`: the countries the shop ships to, named in the
 * shopper's language; the regions a shipping zone names in the chosen
 * country (Nairobi City in Kenya, say), with "Elsewhere" for the rest; and
 * the areas zones list there (Westlands), with "Somewhere else".
 *
 * Runs in the browser. Names come from the merchant and go in as option
 * text, never as markup.
 */

type RegionChoices = Record<
	string,
	{ label: string; regions: Array<{ code: string; name: string }> }
>;
type AreaChoices = Record<string, { country: string[]; regions: Record<string, string[]> }>;

const ELSEWHERE = "elsewhere";

export interface LocationPickerElements {
	/** Holds the ISO-2 code. */
	country: HTMLSelectElement;
	/** Shown when the country has regions; hidden otherwise. */
	regionField: HTMLElement;
	regionLabel?: HTMLElement | null;
	region: HTMLSelectElement;
	/**
	 * Free-text region for a country without named regions (shown when the
	 * region picker isn't). Optional.
	 */
	regionTextField?: HTMLElement | null;
	regionText?: HTMLInputElement | null;
	areaField: HTMLElement;
	area: HTMLSelectElement;
	/** Pre-filled from the chosen area unless the shopper typed a town. */
	city?: HTMLInputElement | null;
}

export interface LocationPicker {
	/** ISO-2 code, or "" before a country is chosen. */
	country(): string;
	/** The region code, a free-text region, or "" for elsewhere or none. */
	region(): string;
	/** The chosen area, or "" for somewhere else or none. */
	area(): string;
	/** Every visible picker has a choice. */
	complete(): boolean;
}

/** Fill the pickers, keep them in step, and call `onChange` after each choice. */
export function mountLocationPicker(
	api: string,
	el: LocationPickerElements,
	options: {
		initialCountry?: string;
		/** A saved region code to select once the regions load. */
		initialRegion?: string;
		/** A saved area to select once the areas load. */
		initialArea?: string;
		onChange?: () => void;
	} = {},
): LocationPicker {
	let regionChoices: RegionChoices = {};
	let areaChoices: AreaChoices = {};
	/** A returning shopper's saved choices, applied once their options exist. */
	let pendingRegion = options.initialRegion ?? "";
	let pendingArea = options.initialArea ?? "";

	const country = () => el.country.value.trim().toUpperCase();
	const regionAsked = () => !el.regionField.hidden;
	const chosenRegion = () => {
		if (regionAsked()) return el.region.value === ELSEWHERE ? "" : el.region.value;
		return el.regionText?.value.trim() ?? "";
	};

	function showCountries(codes: string[]) {
		if (codes.length === 0) return;
		let names: Intl.DisplayNames | null = null;
		try {
			names = new Intl.DisplayNames([...navigator.languages, "en"], { type: "region" });
		} catch {
			/* no DisplayNames: show the codes */
		}
		const named = codes
			.map((code) => ({ code, name: names?.of(code) ?? code }))
			.sort((a, b) => a.name.localeCompare(b.name));
		// A returning shopper's last country, else the one the page started on.
		const current = (options.initialCountry ?? "").toUpperCase() || country();
		el.country.replaceChildren();
		if (!codes.includes(current)) {
			const prompt = new Option("Choose your country", "", true, true);
			prompt.disabled = true;
			el.country.add(prompt);
		}
		for (const c of named) el.country.add(new Option(c.name, c.code, false, c.code === current));
	}

	function areasHere(): string[] {
		const choice = areaChoices[country()];
		if (!choice) return [];
		const region = regionAsked() ? chosenRegion() : "";
		const list = [...(region ? (choice.regions[region] ?? []) : []), ...choice.country];
		const seen = new Set<string>();
		return list.filter((a) => {
			const key = a
				.normalize("NFD")
				.replace(/\p{M}/gu, "")
				.toLowerCase()
				.replace(/\s+/g, " ")
				.trim();
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	function showAreas() {
		const areas = areasHere();
		const key = `${country()}|${chosenRegion()}`;
		el.areaField.hidden = areas.length === 0;
		el.area.required = areas.length > 0;
		if (el.area.dataset.key === key) return;
		const previous = el.area.value;
		el.area.dataset.key = key;
		el.area.replaceChildren();
		if (areas.length === 0) return;
		const prompt = new Option("Choose your area", "", true, true);
		prompt.disabled = true;
		el.area.add(prompt);
		const wanted = previous || pendingArea;
		for (const a of areas) el.area.add(new Option(a, a, false, a === wanted));
		el.area.add(new Option("Somewhere else", ELSEWHERE));
		if (areas.includes(pendingArea)) pendingArea = "";
	}

	function showRegions() {
		const choice = regionChoices[country()];
		el.regionField.hidden = !choice;
		el.region.required = Boolean(choice);
		if (el.regionTextField) el.regionTextField.hidden = Boolean(choice);
		if (choice && el.region.dataset.country === country()) {
			showAreas();
			return;
		}
		el.region.replaceChildren();
		if (!choice) {
			delete el.region.dataset.country;
			// No named regions here: a saved region is free text.
			if (pendingRegion && el.regionText && !el.regionText.value) {
				el.regionText.value = pendingRegion;
			}
			showAreas();
			return;
		}
		el.region.dataset.country = country();
		if (el.regionLabel) el.regionLabel.textContent = choice.label;
		const prompt = new Option(`Choose your ${choice.label.toLowerCase()}`, "", true, true);
		prompt.disabled = true;
		el.region.add(prompt);
		for (const r of choice.regions) {
			el.region.add(new Option(r.name, r.code, false, r.code === pendingRegion));
		}
		el.region.add(new Option("Elsewhere", ELSEWHERE));
		if (choice.regions.some((r) => r.code === pendingRegion)) pendingRegion = "";
		showAreas();
	}

	function prefillCity() {
		const city = el.city;
		if (!city) return;
		const area = el.area.value === ELSEWHERE ? "" : el.area.value;
		if (city.value.trim() === "" || city.dataset.fromArea === "1") {
			city.value = area;
			city.dataset.fromArea = area ? "1" : "";
		}
	}

	const changed = () => options.onChange?.();
	el.country.addEventListener("change", () => {
		showRegions();
		changed();
	});
	el.region.addEventListener("change", () => {
		showAreas();
		changed();
	});
	el.regionText?.addEventListener("change", changed);
	el.area.addEventListener("change", () => {
		prefillCity();
		changed();
	});

	el.regionField.hidden = true;
	el.areaField.hidden = true;
	(async () => {
		try {
			const res = await fetch(`${api}/cart/shipping-regions`, { credentials: "include" });
			if (!res.ok) return;
			const body = (await res.json()) as {
				countries?: RegionChoices;
				shipsTo?: string[];
				areas?: AreaChoices;
			};
			regionChoices = body.countries ?? {};
			areaChoices = body.areas ?? {};
			showCountries(body.shipsTo ?? []);
			showRegions();
			if (country()) changed();
		} catch {
			/* network error: the country list stays as rendered */
		}
	})();

	return {
		country,
		region: chosenRegion,
		area: () => (el.areaField.hidden || el.area.value === ELSEWHERE ? "" : el.area.value),
		complete: () =>
			Boolean(country()) &&
			(!regionAsked() || el.region.value !== "") &&
			(el.areaField.hidden || el.area.value !== ""),
	};
}
