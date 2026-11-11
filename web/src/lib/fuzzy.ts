// Small ranked matcher for long pick lists (thousands of concepts).

export function rankMatches(
  items: readonly string[],
  query: string,
  limit = 50,
): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, limit);
  const scored: { item: string; score: number }[] = [];
  for (const item of items) {
    const s = score(item.toLowerCase(), q);
    if (s > 0) scored.push({ item, score: s });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.item.length - b.item.length ||
      a.item.localeCompare(b.item),
  );
  return scored.slice(0, limit).map((s) => s.item);
}

function score(text: string, q: string): number {
  if (text === q) return 1000;
  if (text.startsWith(q)) return 800;
  const word = text.indexOf(` ${q}`);
  if (word >= 0) return 600;
  if (text.includes(q)) return 400;
  // Every query character in order, e.g. "bthc" -> "Bathochordaeus".
  let i = 0;
  let gaps = 0;
  for (const ch of text) {
    if (ch === q[i]) i++;
    else if (i > 0) gaps++;
    if (i === q.length) return 200 - Math.min(gaps, 150);
  }
  return 0;
}
