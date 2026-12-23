import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EARLY_ADD_SCRIPT, takeEarlyAdd } from "../src/astro/early-add";

function page({ loaded = false, disabled = false, quantity = "1" } = {}) {
	const attrs = new Map<string, string>();
	const buttonAttrs = new Map<string, string>();
	const listeners: Array<(e: unknown) => void> = [];
	const island = {
		getAttribute: (n: string) => attrs.get(n) ?? null,
		setAttribute: (n: string, v: string) => void attrs.set(n, v),
		removeAttribute: (n: string) => void attrs.delete(n),
		querySelector: (s: string): any => (s.endsWith("input") ? { value: quantity } : button),
	};
	const button = {
		disabled,
		setAttribute: (n: string, v: string) => void buttonAttrs.set(n, v),
		removeAttribute: (n: string) => void buttonAttrs.delete(n),
		closest: (s: string): unknown =>
			s === "astro-island[ssr]" ? (loaded ? null : island) : button,
	};
	const window = {};
	const document = {
		addEventListener: (_: string, fn: (e: unknown) => void) => listeners.push(fn),
	};
	const load = () => new Function("window", "document", EARLY_ADD_SCRIPT)(window, document);
	load();
	return {
		island,
		buttonAttrs,
		listeners,
		load,
		click: (target: unknown = button) => {
			for (const fn of listeners) fn({ target });
		},
	};
}

describe("a tap on Add to cart before it has loaded", () => {
	it("is kept with its quantity, and added once", () => {
		const p = page({ quantity: "3" });
		p.click();
		expect(p.buttonAttrs.get("aria-busy")).toBe("true");
		expect(takeEarlyAdd(p.island)).toBe(3);
		expect(p.buttonAttrs.has("aria-busy")).toBe(false);
		expect(takeEarlyAdd(p.island)).toBeNull();
	});

	it("counts repeated taps as one", () => {
		const p = page();
		p.click();
		p.click();
		expect(takeEarlyAdd(p.island)).toBe(1);
		expect(takeEarlyAdd(p.island)).toBeNull();
	});

	it("treats a quantity that isn't a whole number above zero as valid input would be", () => {
		for (const [typed, added] of [
			["", 1],
			["0", 1],
			["-2", 1],
			["abc", 1],
			["2.7", 2],
		] as const) {
			const p = page({ quantity: typed });
			p.click();
			expect(takeEarlyAdd(p.island)).toBe(added);
		}
	});

	it("is left alone once the button works, when it is disabled, and elsewhere on the page", () => {
		for (const p of [page({ loaded: true }), page({ disabled: true })]) {
			p.click();
			expect(takeEarlyAdd(p.island)).toBeNull();
		}
		const p = page();
		p.click({ closest: () => null });
		p.click(null);
		expect(takeEarlyAdd(p.island)).toBeNull();
		expect(takeEarlyAdd(null)).toBeNull();
	});

	it("listens once however many buttons the page has", () => {
		const p = page();
		p.load();
		expect(p.listeners).toHaveLength(1);
	});

	it("is wired before the island in both components", () => {
		for (const name of ["ProductDetails", "AddToCartButton"]) {
			const src = readFileSync(
				fileURLToPath(new URL(`../src/astro/components/${name}.astro`, import.meta.url)),
				"utf8",
			);
			const script = src.indexOf("set:html={EARLY_ADD_SCRIPT}");
			expect(script).toBeGreaterThan(0);
			expect(script).toBeLessThan(src.indexOf("<AddToCartIsland"));
		}
	});
});
