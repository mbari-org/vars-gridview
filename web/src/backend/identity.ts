// Identity references used in a dive. Numbers are scoped to a video
// sequence, as the VARS annotation app does: a new individual gets one more
// than the highest number in the dive, whatever the concept.

import { IDENTITY_LINK } from "./links";
import type { Annosaurus } from "./m3";
import { parseTsv } from "./tsv";
import { asNumber, uuidOrNull } from "./values";

export class DiveIdentities {
  /** Each numbered observation's value. */
  readonly byObservation = new Map<string, string>();
  /** For each value, how many observations of each concept. */
  readonly concepts = new Map<string, Map<string, number>>();

  constructor(readonly sequence: string) {}

  nextNumber(): number {
    const numbers = [...this.concepts.keys()].map(asNumber).filter((n): n is number => n !== null);
    return Math.max(0, ...numbers) + 1;
  }
}

/** Every identity reference in a dive, from one query. */
export async function loadIdentities(annosaurus: Annosaurus, sequence: string): Promise<DiveIdentities> {
  const text = await annosaurus.download({
    select: ["observation_uuid", "concept", "link_value"],
    where: [
      { column: "link_name", equals: IDENTITY_LINK },
      { column: "video_sequence_name", equals: sequence },
    ],
    limit: 200_000,
    offset: 0,
  });
  const { header, rows } = parseTsv(text);
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`Annosaurus left out ${name}`);
    return i;
  };
  const [obs, concept, value] = ["observation_uuid", "concept", "link_value"].map(col);
  const dive = new DiveIdentities(sequence);
  for (const row of rows) {
    const observation = uuidOrNull(row[obs]);
    const v = (row[value] ?? "").trim();
    if (!observation || !v || dive.byObservation.has(observation)) continue;
    dive.byObservation.set(observation, v);
    if (!dive.concepts.has(v)) dive.concepts.set(v, new Map());
    const counts = dive.concepts.get(v)!;
    const c = row[concept] ?? "";
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return dive;
}
