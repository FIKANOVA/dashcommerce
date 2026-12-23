/** Read CSV text into rows of cells. */

/** The separator the first line uses. Spreadsheets in many countries save semicolons. */
function separatorOf(text: string): "," | ";" {
	let commas = 0;
	let semicolons = 0;
	let quoted = false;
	for (const char of text) {
		if (char === '"') quoted = !quoted;
		else if (quoted) continue;
		else if (char === ",") commas++;
		else if (char === ";") semicolons++;
		else if (char === "\n" && commas + semicolons > 0) break;
	}
	return semicolons > commas ? ";" : ",";
}

export function readCsv(source: string): string[][] {
	const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const separator = separatorOf(text);
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char !== '"') cell += char;
			else if (text[i + 1] === '"') {
				cell += '"';
				i++;
			} else quoted = false;
		} else if (char === '"' && cell.trim() === "") {
			cell = "";
			quoted = true;
		} else if (char === separator) {
			row.push(cell);
			cell = "";
		} else if (char === "\n") {
			rows.push([...row, cell]);
			row = [];
			cell = "";
		} else cell += char;
	}
	if (cell !== "" || row.length > 0) rows.push([...row, cell]);
	return rows;
}
