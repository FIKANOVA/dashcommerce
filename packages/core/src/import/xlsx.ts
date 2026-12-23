/**
 * Read the first sheet of an Excel file into rows of cells.
 *
 * An `.xlsx` is a zip of XML files. fflate (already used for skins) unzips it,
 * and a small tag reader takes the few elements a list of products needs. It
 * expands no entities beyond XML's own five, so a file cannot make it fetch
 * anything or grow in memory. It runs on Workers and Node alike.
 */

import { unzipSync } from "fflate";

/** Largest an `.xlsx` may be once unpacked. */
export const MAX_UNZIPPED_BYTES = 10 * 1024 * 1024;

/** The file unpacks to more than {@link MAX_UNZIPPED_BYTES}. */
export class UnzippedTooBigError extends Error {}

interface XmlPart {
	kind: "open" | "close" | "text";
	/** Element name without its prefix, or the text. */
	value: string;
	attributes: string;
	selfClosing: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
		if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
		const code = /^#x/i.test(name)
			? Number.parseInt(name.slice(2), 16)
			: Number.parseInt(name.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
	});
}

/** Where the tag opened at `from` ends, skipping any `>` inside quotes. */
function tagEnd(xml: string, from: number): number {
	let quote = "";
	for (let i = from; i < xml.length; i++) {
		const char = xml[i] as string;
		if (quote) {
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'") quote = char;
		else if (char === ">") return i;
	}
	return xml.length;
}

function* readXml(xml: string): Generator<XmlPart> {
	let at = 0;
	while (at < xml.length) {
		const open = xml.indexOf("<", at);
		const textEnd = open === -1 ? xml.length : open;
		if (textEnd > at) {
			const value = decodeXml(xml.slice(at, textEnd));
			yield { kind: "text", value, attributes: "", selfClosing: false };
		}
		if (open === -1) return;
		if (xml.startsWith("<!--", open)) {
			const end = xml.indexOf("-->", open);
			at = end === -1 ? xml.length : end + 3;
			continue;
		}
		if (xml.startsWith("<![CDATA[", open)) {
			const found = xml.indexOf("]]>", open);
			const end = found === -1 ? xml.length : found;
			const value = xml.slice(open + 9, end);
			yield { kind: "text", value, attributes: "", selfClosing: false };
			at = end + 3;
			continue;
		}
		const end = tagEnd(xml, open + 1);
		at = end + 1;
		const tag = xml.slice(open + 1, end);
		if (tag.startsWith("?") || tag.startsWith("!")) continue;
		const closing = tag.startsWith("/");
		const body = closing ? tag.slice(1) : tag;
		const name = /^[^\s/]+/.exec(body)?.[0] ?? "";
		yield {
			kind: closing ? "close" : "open",
			value: name.slice(name.indexOf(":") + 1),
			attributes: body.slice(name.length),
			selfClosing: body.endsWith("/"),
		};
	}
}

/** One attribute's value, whatever prefix it carries (`r:id`, `d3p1:id`). */
function attribute(attributes: string, name: string): string | undefined {
	const match = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*("[^"]*"|'[^']*')`).exec(
		attributes,
	);
	return match?.[1] === undefined ? undefined : decodeXml(match[1].slice(1, -1));
}

/** The text of every `<si>`: its runs joined, without the phonetic guides. */
function readSharedStrings(xml: string): string[] {
	const strings: string[] = [];
	let current = "";
	let inText = false;
	let inPhonetic = false;
	for (const part of readXml(xml)) {
		if (part.kind === "text") {
			if (inText && !inPhonetic) current += part.value;
		} else if (part.value === "t") inText = part.kind === "open" && !part.selfClosing;
		else if (part.value === "rPh") inPhonetic = part.kind === "open" && !part.selfClosing;
		else if (part.value === "si") {
			if (part.kind === "open") current = "";
			if (part.kind === "close" || part.selfClosing) strings.push(current);
		}
	}
	return strings;
}

/** `BC12` → 54, counting from 0. */
function columnIndex(reference: string): number {
	let index = 0;
	for (const char of reference.toUpperCase()) {
		const letter = char.charCodeAt(0) - 64;
		if (letter < 1 || letter > 26) break;
		index = index * 26 + letter;
	}
	return index - 1;
}

/** A stored number as people wrote it: 19.990000000000002 is 19.99. */
function tidyNumber(value: string): string {
	const number = Number(value);
	if (value.trim() === "" || !Number.isFinite(number)) return value;
	return Number(number.toPrecision(15)).toLocaleString("en-US", {
		useGrouping: false,
		maximumFractionDigits: 15,
	});
}

/** Rows by their number in the sheet. Each row's cells are by column, from 0. */
function readRows(xml: string, shared: string[]): Map<number, Map<number, string>> {
	const rows = new Map<number, Map<number, string>>();
	let line = 0;
	let column = -1;
	let type = "";
	let value = "";
	let inValue = false;
	let inPhonetic = false;
	for (const part of readXml(xml)) {
		if (part.kind === "text") {
			if (inValue && !inPhonetic) value += part.value;
			continue;
		}
		const opens = part.kind === "open";
		if (part.value === "row" && opens) {
			line = Number(attribute(part.attributes, "r")) || line + 1;
			column = -1;
		} else if (part.value === "c" && opens) {
			const reference = attribute(part.attributes, "r");
			column = reference ? columnIndex(reference) : column + 1;
			type = attribute(part.attributes, "t") ?? "n";
			value = "";
		} else if (part.value === "v" || part.value === "t") {
			inValue = opens && !part.selfClosing;
		} else if (part.value === "rPh") {
			inPhonetic = opens && !part.selfClosing;
		} else if (part.value === "c" && value !== "") {
			const text =
				type === "s" ? (shared[Number(value)] ?? "") : type === "n" ? tidyNumber(value) : value;
			const row = rows.get(line) ?? new Map<number, string>();
			row.set(column, text);
			rows.set(line, row);
		}
	}
	return rows;
}

const CONTENT = "xl/";

/** A path from `workbook.xml.rels`, as the zip names it. */
function entryName(target: string): string {
	return target.startsWith("/") ? target.slice(1) : CONTENT + target.replace(/^\.\//, "");
}

/**
 * The first sheet's rows, by their number in the sheet. Null when this is not
 * a readable Excel file.
 *
 * @throws UnzippedTooBigError before unpacking anything
 */
export function readXlsx(zip: Uint8Array): Map<number, Map<number, string>> | null {
	let total = 0;
	try {
		// Lists the entries. Nothing is unpacked.
		unzipSync(zip, {
			filter: (file) => {
				total += file.originalSize;
				return false;
			},
		});
	} catch {
		return null;
	}
	if (total > MAX_UNZIPPED_BYTES) throw new UnzippedTooBigError();

	const read = (name: string): string | null => {
		try {
			// fflate unpacks into a buffer of the declared size, so a false size cannot make it grow.
			const bytes = unzipSync(zip, { filter: (file) => file.name === name })[name];
			return bytes ? new TextDecoder().decode(bytes) : null;
		} catch {
			return null;
		}
	};

	const workbook = read("xl/workbook.xml");
	const relations = read("xl/_rels/workbook.xml.rels");
	if (!workbook || !relations) return null;
	let sheetId: string | undefined;
	for (const part of readXml(workbook)) {
		if (part.kind === "open" && part.value === "sheet") {
			sheetId = attribute(part.attributes, "id");
			break;
		}
	}
	let sheetName: string | undefined;
	let stringsName: string | undefined;
	for (const part of readXml(relations)) {
		if (part.kind !== "open" || part.value !== "Relationship") continue;
		const target = attribute(part.attributes, "Target");
		if (!target) continue;
		if (attribute(part.attributes, "Id") === sheetId) sheetName = entryName(target);
		if (attribute(part.attributes, "Type")?.endsWith("/sharedStrings")) {
			stringsName = entryName(target);
		}
	}
	const sheet = sheetId && sheetName ? read(sheetName) : null;
	if (!sheet) return null;
	const strings = stringsName ? read(stringsName) : null;
	return readRows(sheet, strings ? readSharedStrings(strings) : []);
}
