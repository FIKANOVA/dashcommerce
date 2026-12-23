import { describe, expect, test } from "bun:test";
import { parseFaq, parseLines, parseProductDesign, safeLink } from "../src/lib/product-design";

describe("parseProductDesign", () => {
	test("a product with none of the fields keeps the standard page", () => {
		expect(parseProductDesign({ stock_status: "instock", backorders: "no" })).toEqual({
			layout: "standard",
			tone: "auto",
			specLine: "",
			storySlug: "",
			includes: [],
			steps: [],
			faq: [],
			enquiry: null,
			comingSoon: false,
			isPreorder: false,
			batch: null,
		});
	});

	test("ignores unknown layout and tone values", () => {
		const d = parseProductDesign({ layout: "neon", tone: "sepia" });
		expect([d.layout, d.tone]).toEqual(["standard", "auto"]);
	});

	test("accepts a story slug with or without its path", () => {
		expect(parseProductDesign({ story: "/blog/how-it-is-made/" }).storySlug).toBe("how-it-is-made");
		expect(parseProductDesign({ story: "how-it-is-made" }).storySlug).toBe("how-it-is-made");
	});

	test("shows a batch only on pre-orders, capped at its size", () => {
		const batch = { batch_size: 20, batch_filled: 30 };
		expect(parseProductDesign({ ...batch, stock_status: "instock" }).batch).toBeNull();
		expect(parseProductDesign({ ...batch, stock_status: "onbackorder" }).batch).toEqual({
			size: 20,
			filled: 20,
			percent: 100,
		});
	});

	test("coming soon wins over pre-order", () => {
		const d = parseProductDesign({ coming_soon: true, stock_status: "onbackorder", batch_size: 5 });
		expect([d.comingSoon, d.isPreorder, d.batch]).toEqual([true, false, null]);
	});

	test("an enquiry button needs a label and a safe link", () => {
		expect(parseProductDesign({ enquiry_label: "Book a call" }).enquiry).toBeNull();
		expect(
			parseProductDesign({ enquiry_label: "Book", enquiry_url: "javascript:alert(1)" }).enquiry,
		).toBeNull();
		expect(
			parseProductDesign({ enquiry_label: "Book", enquiry_url: "https://example.com/call" })
				.enquiry,
		).toEqual({ label: "Book", url: "https://example.com/call", external: true });
	});
});

test("parseLines drops blank lines and trims", () => {
	expect(parseLines(" one \r\n\n two")).toEqual(["one", "two"]);
	expect(parseLines(null)).toEqual([]);
});

test("parseFaq joins long answers and skips questions without one", () => {
	expect(parseFaq("Q1?\nLine a\nLine b\n\nQ2?\n\nQ3?\nYes.")).toEqual([
		{ q: "Q1?", a: "Line a Line b" },
		{ q: "Q3?", a: "Yes." },
	]);
});

test("safeLink accepts web, mail and same-site links only", () => {
	expect(safeLink("mailto:hi@example.com")).toBe("mailto:hi@example.com");
	expect(safeLink("/category/bundles")).toBe("/category/bundles");
	for (const bad of ["//evil.example", "/\\evil.example", "data:text/html,x", "example.com"]) {
		expect(safeLink(bad)).toBe("");
	}
});

test("a product on backorder is only a pre-order once it opts in", () => {
	const pre = (d: Record<string, unknown>) => parseProductDesign(d).isPreorder;
	expect(pre({ stock_status: "onbackorder", backorders: "yes" })).toBe(false);
	expect(pre({ stock_status: "onbackorder", layout: "merch" })).toBe(true);
	expect(pre({ stock_status: "onbackorder", batch_size: 5 })).toBe(true);
	expect(pre({ stock_status: "outofstock", backorders: "notify", layout: "merch" })).toBe(false);
});
