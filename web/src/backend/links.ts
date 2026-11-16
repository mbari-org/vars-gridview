// Associations that describe a whole observation (link | self | value):
// identity references and population quantities, one per observation.

import type { Annosaurus } from "./m3";
import { parseTsv } from "./tsv";

/** Which individual an observation is; numbers are scoped to a dive. */
export const IDENTITY_LINK = "identity-reference";
/** A box around a group of animals: population-quantity | self | N. */
export const POPULATION_LINK = "population-quantity";
/** What annotators enter for "many, not counted". */
export const MANY = "999";

/** Observation UUIDs per lookup query. */
const BATCH = 500;

/** Each observation's value for *link*, for those that have one (keys lowercase). */
export async function loadLinks(annosaurus: Annosaurus, link: string, observations: Iterable<string>): Promise<Map<string, string>> {
  return (await loadLinkSets(annosaurus, [link], observations)).get(link)!;
}

/** Per link, each observation's value, in one query per batch of observations. */
export async function loadLinkSets(
  annosaurus: Annosaurus,
  links: string[],
  observations: Iterable<string>,
): Promise<Map<string, Map<string, string>>> {
  const unique = [...new Set([...observations].map(String))].sort();
  const out = new Map(links.map((link) => [link, new Map<string, string>()]));
  for (let start = 0; start < unique.length; start += BATCH) {
    const batch = unique.slice(start, start + BATCH);
    const text = await annosaurus.download({
      select: ["observation_uuid", "link_name", "link_value"],
      where: [
        { column: "link_name", in: [...links] },
        { column: "observation_uuid", in: batch },
      ],
      limit: batch.length * 4 * links.length,
      offset: 0,
    });
    const { header, rows } = parseTsv(text);
    if (!rows.length) continue;
    const obs = header.indexOf("observation_uuid");
    const name = header.indexOf("link_name");
    const value = header.indexOf("link_value");
    if (obs < 0 || name < 0 || value < 0) throw new Error("Annosaurus left out a requested column");
    const last = Math.max(obs, name, value);
    for (const row of rows) {
      const values = out.get(row[name]);
      const v = row.length > last ? row[value].trim() : "";
      const o = row[obs]?.toLowerCase();
      if (v && values && !values.has(o)) values.set(o, v);
    }
  }
  return out;
}
