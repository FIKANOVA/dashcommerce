/** Build a CSV file in the browser and hand it to the user. */

function escapeCsv(cell: string): string {
	if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
	return cell;
}

export function csvText(rows: string[][]): string {
	return rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n");
}

export function downloadText(filename: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8;" }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(filename: string, rows: string[][]): void {
	downloadText(filename, csvText(rows));
}
