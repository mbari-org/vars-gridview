// Writes of observation links (link | self | value): identity references
// and population quantities. Port of set_links in
// services/observation_links.py and set_identities in services/identity.py.

import type { AnnotationService } from "./annotations";
import { IDENTITY_LINK } from "./links";
import { errorText } from "./operations";
import { settleLimit } from "./pool";

/** Outcome of setting links: [before, after] per observation, or an error. */
export interface LinkResult {
  changed: Map<string, [string | null, string | null]>;
  failures: Map<string, string>;
}

/**
 * Give observations these values for *link* (null removes it). Reads each
 * observation first, so an existing association is updated in place rather
 * than duplicated, and extra copies are removed.
 */
export async function setLinks(
  annotations: AnnotationService,
  link: string,
  values: Map<string, string | null>,
  maxWorkers = 8,
): Promise<LinkResult> {
  const one = async (observationUuid: string): Promise<[string | null, string | null]> => {
    const value = values.get(observationUuid) ?? null;
    const current = await annotations.getObservation(observationUuid);
    const refs = (current.associations ?? []).filter((a) => a.link_name === link);
    const before = refs.length ? refs[0].link_value || null : null;
    const extras = value !== null ? refs.slice(1).map((a) => String(a.uuid)) : [];
    if (value === null) {
      if (refs.length) await annotations.deleteAssociations(refs.map((a) => String(a.uuid)));
    } else if (refs.length) {
      if (before !== value) await annotations.setAssociationValue(String(refs[0].uuid), value);
    } else {
      await annotations.createAssociation(observationUuid, { link_name: link, to_concept: "self", link_value: value });
    }
    if (extras.length) await annotations.deleteAssociations(extras);
    return [before, value];
  };

  const result: LinkResult = { changed: new Map(), failures: new Map() };
  const uuids = [...values.keys()];
  const settled = await settleLimit(uuids, maxWorkers, one);
  uuids.forEach((uuid, i) => {
    const s = settled[i];
    if (s.status === "fulfilled") result.changed.set(uuid, s.value);
    else result.failures.set(uuid, errorText(s.reason));
  });
  return result;
}

/** Give observations these identity references (null removes them). */
export function setIdentities(annotations: AnnotationService, values: Map<string, string | null>, maxWorkers = 8): Promise<LinkResult> {
  return setLinks(annotations, IDENTITY_LINK, values, maxWorkers);
}
