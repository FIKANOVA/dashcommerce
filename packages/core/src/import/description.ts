/** Plain text from a sheet to EmDash's rich text, and back to compare them. */

interface Block {
	_type?: string;
	children?: Array<{ text?: string }>;
}

/** A blank line starts a new paragraph. A single line break stays in its paragraph. */
export function plainToPortableText(text: string): Array<Record<string, unknown>> {
	return text
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean)
		.map((paragraph, index) => ({
			_type: "block",
			_key: `p${index}`,
			style: "normal",
			markDefs: [],
			children: [{ _type: "span", _key: `p${index}s`, marks: [], text: paragraph }],
		}));
}

/** The words alone, so a description someone has since formatted still counts as the same. */
export function portableTextToPlain(value: unknown): string {
	let blocks = value;
	if (typeof blocks === "string") {
		try {
			blocks = JSON.parse(blocks);
		} catch {
			return "";
		}
	}
	if (!Array.isArray(blocks)) return "";
	return (blocks as Block[])
		.map((block) => (block.children ?? []).map((child) => child.text ?? "").join(""))
		.join("\n\n");
}
