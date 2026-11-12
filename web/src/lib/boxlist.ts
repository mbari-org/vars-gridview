// A list of boxes from a CSV/TSV file: association UUIDs in the file's
// order, each with an optional note or suggested label to show on its tile
// (the "Open List" of mbari-ml's review GUI, keyed by VARS UUIDs).

export interface ListedBox {
  uuid: string;
  note?: string;
}

export interface BoxList {
  name: string;
  boxes: ListedBox[];
  /** Lines that named no valid UUID. */
  rejected: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_COLUMNS = ["association_uuid", "uuid", "id", "box", "roi", "localization_uuid"];
const NOTE_COLUMNS = ["note", "notes", "comment"];
const SUGGESTED_COLUMNS = ["suggested", "suggestion", "predicted", "prediction", "label"];

/** Split one CSV line, honoring double quotes. */
function cells(line: string, sep: string): string[] {
  if (sep === "\t" || !line.includes('"')) return line.split(sep).map((c) => c.trim());
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === sep && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseBoxList(text: string, name = "list"): BoxList {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { name, boxes: [], rejected: 0 };
  const sep = lines[0].includes("\t") ? "\t" : ",";
  const head = cells(lines[0], sep).map((c) => c.toLowerCase());
  const hasHeader = !head.some((c) => UUID.test(c));
  const find = (names: string[]) => head.findIndex((c) => names.includes(c));
  let idCol = hasHeader ? find(ID_COLUMNS) : 0;
  if (idCol < 0) idCol = 0;
  const noteCol = hasHeader ? find(NOTE_COLUMNS) : -1;
  const suggestedCol = hasHeader ? find(SUGGESTED_COLUMNS.filter((c) => head[idCol] !== c)) : -1;
  const seen = new Set<string>();
  const boxes: ListedBox[] = [];
  let rejected = 0;
  for (const line of lines.slice(hasHeader ? 1 : 0)) {
    const row = cells(line, sep);
    const uuid = (row[idCol] ?? "").toLowerCase();
    if (!UUID.test(uuid)) {
      rejected++;
      continue;
    }
    if (seen.has(uuid)) continue;
    seen.add(uuid);
    const parts = [suggestedCol >= 0 ? row[suggestedCol] : "", noteCol >= 0 ? row[noteCol] : ""]
      .map((p) => p?.trim())
      .filter(Boolean);
    boxes.push(parts.length ? { uuid, note: parts.join(" · ") } : { uuid });
  }
  return { name, boxes, rejected };
}
