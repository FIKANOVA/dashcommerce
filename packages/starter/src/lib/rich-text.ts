import type { PortableTextBlock } from "emdash";

/**
 * A rich text field's blocks. Depending on how an entry was saved (seeded,
 * edited in the admin, a draft revision), EmDash returns an array, that array
 * as a JSON string, or null; without this the page would look empty.
 */
export function richTextBlocks(raw: unknown): PortableTextBlock[] {
	if (Array.isArray(raw)) return raw as PortableTextBlock[];
	if (typeof raw !== "string" || !raw.trim().startsWith("[")) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? (parsed as PortableTextBlock[]) : [];
	} catch {
		return [];
	}
}
