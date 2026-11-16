// Tabular text from Annosaurus query downloads.

export interface Tsv {
  header: string[];
  rows: string[][];
}

/** Split TSV into its header and non-empty rows (no quoting, like Annosaurus). */
export function parseTsv(data: string): Tsv {
  const lines = data.split("\n");
  const header = lines[0].split("\t");
  const rows = lines.slice(1).filter((line) => line).map((line) => line.split("\t"));
  return { header, rows };
}
