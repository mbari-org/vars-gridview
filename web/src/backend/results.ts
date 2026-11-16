// Run a localization query and turn it into Localizations: count, download,
// parse, resolve proxy videos, then one record per box. Ports results.py.

import type { Box, Constraint, Localization, QueryPage, SkippedBox } from "@/api/types";
import { FrameSource } from "./frameSource";
import { IDENTITY_LINK, loadLinkSets, POPULATION_LINK } from "./links";
import { createWidgetSpecs, fetchVideoSequenceData, mapProxyData } from "./loader";
import { LocalizationStore } from "./localizationStore";
import type { QueryRequest } from "./m3";
import { buildRequest } from "./query";
import { LocalizationRecord } from "./records";
import { parseRow, type Row } from "./rows";
import type { Session } from "./session";
import { repairBox, skip, type Skip } from "./skips";
import { formatIso } from "./time";
import { parseTsv } from "./tsv";
import { uuidOrNull } from "./values";

/** Narrows the boxes a query found, after VARS (the sign-off filter). */
export type Keep = (records: LocalizationRecord[]) => LocalizationRecord[];

/** Rows a box may span in a query result (one per image on its moment). */
export const ROWS_PER_BOX = 20;
/** Enough for any one frame; real frames hold a few dozen boxes at most. */
export const FRAME_BOX_LIMIT = 5000;
/** Keeps each query's IN list (and its URL-encoded form) a sane size. */
export const MOMENTS_PER_REQUEST = 200;

export interface QueryOptions {
  /** Total when the current page loaded; set when paging forward. */
  previousTotal?: number | null;
  keep?: Keep | null;
  signal?: AbortSignal;
}

/**
 * One page of localizations, registered in the session.
 *
 * When paging forward, boxes that left the result set since the current
 * page loaded (relabeled or deleted there) would shift later rows down;
 * *previousTotal* moves the offset back by that many so none are skipped.
 *
 * @throws M3Error if Annosaurus rejects the query.
 */
export async function runQuery(
  session: Session,
  constraints: Constraint[],
  limit: number,
  offset: number,
  options: QueryOptions = {},
): Promise<QueryPage> {
  const { previousTotal = null, keep = null, signal } = options;
  const total = await session.m3.annosaurus.count(buildRequest(constraints, limit, offset), signal);
  if (previousTotal != null && offset > 0 && total < previousTotal) {
    offset = Math.max(offset - Math.min(previousTotal - total, limit), 0);
  }
  const request = buildRequest(constraints, limit, offset);
  const { records: found, skips, rows } = await fetchRecords(session, request, session.registry.beginQuery(), signal);
  const records = keep ? keep(found) : found;
  for (const record of records) session.registry.add(record);
  const skipped = describeSkips(session, skips, rows);
  return {
    total,
    offset,
    limit,
    localizations: records.map((r) => r.toLocalization()),
    skipped: skipped.length,
    skipped_boxes: skipped,
    covered: found.length - records.length,
  };
}

export interface VectorHits {
  /** Association UUID to similarity, from the vector search. */
  scores: Map<string, number>;
  /** The page size asked for (the search's limit). */
  limit: number;
  /** Hits scoring below this are left out. */
  minScore?: number | null;
}

/**
 * Boxes from a vector search, best match first. The search applied what
 * constraints it could; the VARS query applies them all, so the page holds
 * at most *hits.limit* boxes, scored.
 *
 * @throws M3Error if Annosaurus rejects the query.
 */
export async function runVectorQuery(
  session: Session,
  constraints: Constraint[],
  hits: VectorHits,
  options: Omit<QueryOptions, "previousTotal"> = {},
): Promise<QueryPage> {
  const { keep = null, signal } = options;
  const scores = new Map<string, number>();
  for (const [uuid, score] of hits.scores) {
    if (hits.minScore == null || score >= hits.minScore) scores.set(uuid.toLowerCase(), score);
  }
  const generation = session.registry.beginQuery();
  if (!scores.size) {
    return { total: 0, offset: 0, limit: hits.limit, localizations: [], skipped: 0, skipped_boxes: [], covered: 0 };
  }
  const narrowed: Constraint[] = [...constraints, { column: "association_uuid", in: [...scores.keys()] }];
  // A box comes back once per image on its moment, so allow many rows per
  // box; the UUID list bounds the result anyway.
  const request = buildRequest(narrowed, scores.size * ROWS_PER_BOX, 0);
  const { records: found, skips, rows } = await fetchRecords(session, request, generation, signal);
  const records = keep ? keep(found) : found;
  const localizations = records.map((record) => {
    session.registry.add(record);
    const loc = record.toLocalization();
    loc.score = scores.get(loc.uuid) ?? null;
    return loc;
  });
  localizations.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const skipped = describeSkips(session, skips, rows);
  return {
    total: localizations.length,
    offset: 0,
    limit: Math.max(localizations.length, 1),
    localizations,
    skipped: skipped.length,
    skipped_boxes: skipped,
    covered: found.length - records.length,
  };
}

/**
 * Every box on a frame from VARS, not only those on the page, registered
 * with the newest result set so they can be edited. Null if the frame is
 * not loaded.
 */
export async function frameBoxes(session: Session, sourceId: string): Promise<Localization[] | null> {
  return (await framesBoxes(session, [sourceId])).get(sourceId) ?? null;
}

/** Every box on each loaded frame, one VARS query per batch of moments; unknown frames are left out. */
export async function framesBoxes(session: Session, sourceIds: string[]): Promise<Map<string, Localization[]>> {
  const out = new Map<string, Localization[]>();
  const moments = new Set<string>();
  for (const id of new Set(sourceIds)) {
    const known = session.registry.onSource(id);
    if (!known.length) continue;
    out.set(id, []);
    for (const r of known) moments.add(r.association.observation.imagedMomentUuid);
  }
  const sorted = [...moments].sort();
  for (let start = 0; start < sorted.length; start += MOMENTS_PER_REQUEST) {
    const records = await recordsWhere(session, "imaged_moment_uuid", sorted.slice(start, start + MOMENTS_PER_REQUEST));
    for (const record of records) {
      const boxes = out.get(record.source.id);
      if (!boxes) continue;
      session.registry.add(record);
      boxes.push(record.toLocalization());
    }
  }
  return out;
}

/** Boxes by association UUID, registered so they can be edited. */
export async function loadBoxes(session: Session, uuids: string[]): Promise<Localization[]> {
  const out: Localization[] = [];
  const unique = [...new Set(uuids)];
  for (let start = 0; start < unique.length; start += MOMENTS_PER_REQUEST) {
    for (const record of await recordsWhere(session, "association_uuid", unique.slice(start, start + MOMENTS_PER_REQUEST))) {
      session.registry.add(record);
      out.push(record.toLocalization());
    }
  }
  return out;
}

async function recordsWhere(session: Session, column: string, values: string[]): Promise<LocalizationRecord[]> {
  // Rows, not boxes: a box spans one row per image on its moment.
  const limit = Math.max(FRAME_BOX_LIMIT, values.length * 250);
  const request = buildRequest([{ column, in: values }], limit, 0);
  return (await fetchRecords(session, request, session.registry.generation)).records;
}

export interface Fetched {
  records: LocalizationRecord[];
  skips: Skip[];
  rows: Row[];
}

/**
 * Download one query and build a record per showable box. Records are not
 * registered; callers decide.
 *
 * @throws M3Error if Annosaurus rejects the query.
 */
export async function fetchRecords(
  session: Session,
  request: QueryRequest,
  generation: number,
  signal?: AbortSignal,
): Promise<Fetched> {
  const { m3 } = session;
  const { header, rows: raw } = parseTsv(await m3.annosaurus.download(request, signal));

  const rows: Row[] = [];
  const skips: Skip[] = [];
  const seenBad = new Set<string>();
  for (const cells of raw) {
    try {
      rows.push(parseRow(header, cells));
    } catch (error) {
      console.warn(`Skipping unparseable row: ${(error as Error).message}`);
      const values: Record<string, string> = {};
      header.forEach((h, i) => {
        if (i < cells.length) values[h] = cells[i];
      });
      // One box can span several rows (one per image on its moment).
      const key = values.association_uuid || cells.join("\t");
      if (!seenBad.has(key)) {
        seenBad.add(key);
        skips.push(skip("Row could not be read", "row", null, (error as Error).message, values));
      }
    }
  }

  const store = new LocalizationStore();
  store.videoSequencesByName = session.videoSequences;
  store.mapMetadata(rows);
  store.extractAssociations(rows);

  await fetchVideoSequenceData({
    vampireSquid: m3.vampireSquid,
    momentVideoData: store.momentVideoData,
    videoSequencesByName: store.videoSequencesByName,
    signal,
  });
  mapProxyData({
    rows,
    momentProxyData: store.momentProxyData,
    momentTimestamps: store.momentTimestamps,
    videoSequencesByName: store.videoSequencesByName,
    signal,
  });
  const specs = await createWidgetSpecs({
    annosaurus: m3.annosaurus,
    associationGroups: store.associationGroups,
    momentVideoData: store.momentVideoData,
    momentProxyData: store.momentProxyData,
    momentTimestamps: store.momentTimestamps,
    imageReferenceUrls: store.imageReferenceUrls,
    momentAncillaryData: store.momentAncillaryData,
    signal,
  });

  skips.push(...store.skips, ...specs.skips);
  const records = specs.widgetSpecs.map((spec) => {
    const association = spec.association;
    const source = spec.isImage
      ? new FrameSource(spec.sourceUrl, null)
      : new FrameSource(spec.sourceUrl, spec.elapsedTimeMillis, spec.scaleX, spec.scaleY);
    return new LocalizationRecord({
      association,
      source,
      isImage: spec.isImage,
      recordedTimestamp: store.momentTimestamps.get(association.observation.imagedMomentUuid) ?? null,
      video: {
        video_sequence_name: spec.videoData.video_sequence_name ?? null,
        video_reference_uuid: spec.videoData.video_reference_uuid ?? null,
        elapsed_time_millis: spec.videoData.index_elapsed_time_millis ?? null,
      },
      ancillary: spec.ancillaryData,
      generation,
    });
  });
  if (records.length) {
    // Identity and group on the page's own observations, so the page never
    // has to load whole dives for them.
    const links = await loadLinkSets(
      m3.annosaurus,
      [IDENTITY_LINK, POPULATION_LINK],
      records.map((r) => r.association.observation.uuid),
    );
    for (const record of records) {
      const obs = record.association.observation.uuid.toLowerCase();
      record.identity = links.get(IDENTITY_LINK)!.get(obs) ?? null;
      record.population = links.get(POPULATION_LINK)!.get(obs) ?? null;
    }
  }
  return { records, skips, rows };
}

/** Fill in what is known about each skipped box; note which are safe to fix. */
export function describeSkips(session: Session, skips: Skip[], rows: Row[]): SkippedBox[] {
  const byUuid = new Map(rows.map((r) => [r.association_uuid, r]));
  return skips.map((s) => {
    const row = s.associationUuid ? byUuid.get(s.associationUuid) : undefined;
    let info: Omit<SkippedBox, "reason" | "stage" | "detail" | "repair">;
    if (row) {
      info = {
        association_uuid: row.association_uuid,
        observation_uuid: row.observation_uuid,
        imaged_moment_uuid: row.imaged_moment_uuid,
        concept: row.concept,
        observer: row.observer,
        video_sequence_name: row.video_sequence_name,
        recorded_timestamp: row.index_recorded_timestamp == null ? null : formatIso(row.index_recorded_timestamp),
        image_url: row.image_url,
        video_uri: row.video_uri,
        link_value: row.link_value,
      };
    } else {
      const raw = s.raw;
      info = {
        association_uuid: uuidOrNull(raw.association_uuid),
        observation_uuid: uuidOrNull(raw.observation_uuid),
        imaged_moment_uuid: uuidOrNull(raw.imaged_moment_uuid),
        concept: raw.concept || null,
        observer: raw.observer || null,
        video_sequence_name: raw.video_sequence_name || null,
        recorded_timestamp: raw.index_recorded_timestamp || null,
        image_url: raw.image_url || null,
        video_uri: raw.video_uri || null,
        link_value: raw.link_value || null,
      };
    }
    let repair: Box | null = null;
    if (s.stage === "box" && info.observation_uuid && info.association_uuid) {
      const fixed = repairBox(info.link_value);
      if (fixed) {
        repair = { x: fixed.x as number, y: fixed.y as number, width: fixed.width as number, height: fixed.height as number };
        session.registry.allowRepair(info.association_uuid, info.observation_uuid, info.link_value ?? "");
      }
    }
    return { reason: s.reason, stage: s.stage, detail: s.detail, ...info, repair };
  });
}
