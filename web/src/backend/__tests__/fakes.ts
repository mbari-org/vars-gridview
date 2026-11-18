// In-memory M3 for backend tests: an Annosaurus that answers queries with
// TSV built from fixture rows, and stand-ins for the other services.

import {
  Annosaurus,
  Beholder,
  KnowledgeBase,
  M3Error,
  Skimmer,
  Users,
  VampireSquid,
  type M3,
  type QueryRequest,
} from "../m3";
import { BoundingBoxAssociation, Observation } from "../association";
import { QUERY_SELECT_COLUMNS } from "../rows";

export type FixtureRow = Record<string, string | number | null | undefined>;

const OBSERVATION_COLUMNS = new Set(["observation_uuid", "observer", "concept", "observation_group"]);
const ASSOCIATION_COLUMNS = new Set(["association_uuid", "link_name", "to_concept", "link_value"]);
const SELECTABLE = new Set<string>(QUERY_SELECT_COLUMNS);

interface Obs {
  imaged_moment_uuid: string;
  concept: string;
  observer: string;
  group: string;
  activity: string | null;
  observation_timestamp: string;
}

interface Assoc {
  observation_uuid: string;
  link_name: string;
  to_concept: string;
  link_value: string;
  mime_type: string;
}

type Where = { column: string; equals?: string; in?: string[]; like?: string; notlike?: string; min?: number; max?: number; minmax?: number[] };

const like = (pattern: string) =>
  new RegExp(`^${[...pattern].map((c) => (c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("")}$`, "s");

/** Annosaurus in memory: moments hold observations, observations hold associations. */
export class FakeAnnosaurus extends Annosaurus {
  moments = new Map<string, FixtureRow>();
  observations = new Map<string, Obs>();
  associations = new Map<string, Assoc>();
  /** Requests seen, for assertions. */
  downloads: QueryRequest[] = [];
  imageLookups: string[] = [];
  /** Wraps the matching rows, to imitate one row per image on a moment. */
  expand: (rows: FixtureRow[]) => FixtureRow[] = (rows) => rows;

  constructor(rows: FixtureRow[] = []) {
    super("http://annosaurus.test", null);
    rows.forEach((r) => this.addRow(r));
  }

  addRow(row: FixtureRow): void {
    const moment = String(row.imaged_moment_uuid);
    const observation = String(row.observation_uuid);
    const statics: FixtureRow = {};
    for (const [k, v] of Object.entries(row)) if (!OBSERVATION_COLUMNS.has(k) && !ASSOCIATION_COLUMNS.has(k)) statics[k] = v;
    if (!this.moments.has(moment)) this.moments.set(moment, statics);
    if (!this.observations.has(observation)) {
      this.observations.set(observation, {
        imaged_moment_uuid: moment,
        concept: String(row.concept),
        observer: String(row.observer ?? ""),
        group: String(row.observation_group ?? ""),
        activity: null,
        observation_timestamp: "2024-01-01T00:00:00Z",
      });
    }
    this.associations.set(String(row.association_uuid), {
      observation_uuid: observation,
      link_name: String(row.link_name ?? "bounding box"),
      to_concept: String(row.to_concept ?? "self"),
      link_value: String(row.link_value),
      mime_type: "application/json",
    });
  }

  /** Give an observation a link | self | value association. */
  link(observation: string, linkName: string, value: string): string {
    const uuid = `00000000-0000-0000-0001-${String(this.associations.size).padStart(12, "0")}`;
    this.associations.set(uuid, { observation_uuid: observation, link_name: linkName, to_concept: "self", link_value: value, mime_type: "text/plain" });
    return uuid;
  }

  remove(...uuids: string[]): void {
    uuids.forEach((u) => this.associations.delete(u));
  }

  private rows(): FixtureRow[] {
    return [...this.associations].map(([key, a]) => {
      const o = this.observations.get(a.observation_uuid)!;
      return {
        ...this.moments.get(o.imaged_moment_uuid),
        imaged_moment_uuid: o.imaged_moment_uuid,
        observation_uuid: a.observation_uuid,
        association_uuid: key,
        observer: o.observer,
        concept: o.concept,
        observation_group: o.group,
        link_name: a.link_name,
        to_concept: a.to_concept,
        link_value: a.link_value,
      };
    });
  }

  private matching(request: QueryRequest): FixtureRow[] {
    let rows = this.rows();
    for (const c of (request.where ?? []) as Where[]) {
      const values = c.equals != null ? new Set([c.equals]) : c.in ? new Set(c.in) : null;
      if (values && SELECTABLE.has(c.column)) {
        rows = rows.filter((r) => values.has(String(r[c.column])));
      } else if (c.column === "link_value" && (c.like || c.notlike)) {
        const re = like((c.like ?? c.notlike)!);
        rows = rows.filter((r) => re.test(String(r.link_value)) === Boolean(c.like));
      } else if (c.min != null || c.max != null || c.minmax) {
        const lo = c.minmax ? c.minmax[0] : c.min;
        const hi = c.minmax ? c.minmax[1] : c.max;
        rows = rows.filter((r) => {
          const v = r[c.column];
          return v != null && (lo == null || Number(v) >= lo) && (hi == null || Number(v) <= hi);
        });
      }
    }
    // Stable, unique order, so pages never overlap.
    const sortKey = (r: FixtureRow) => `${r.index_recorded_timestamp ?? ""}\u0000${r.association_uuid}`;
    return this.expand(rows.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0)));
  }

  override async count(request: QueryRequest): Promise<number> {
    return this.matching(request).length;
  }

  override async download(request: QueryRequest): Promise<string> {
    this.downloads.push(request);
    const offset = request.offset ?? 0;
    const page = this.matching(request).slice(offset, offset + (request.limit ?? Infinity));
    const columns = request.select ?? [...QUERY_SELECT_COLUMNS];
    const lines = [columns.join("\t"), ...page.map((r) => columns.map((c) => (r[c] == null ? "" : String(r[c]))).join("\t"))];
    return `${lines.join("\n")}\n`;
  }

  // Writes, as server/memory.py models them. UUIDs in *fail* get a 500.

  /** Every write seen: [kind, uuid, data]. */
  writes: [string, string, unknown][] = [];
  fail = new Set<string>();
  deletedMoments = new Set<string>();
  private nextId = 0;

  private newUuid(): string {
    this.nextId += 1;
    return `00000000-0000-4000-8000-${this.nextId.toString(16).padStart(12, "0")}`;
  }

  private beforeWrite(kind: string, uuid: string, data: unknown = null): void {
    this.writes.push([kind, uuid, data]);
    if (this.fail.has(uuid)) throw new M3Error("Annosaurus", 500, "Annosaurus: 500 Internal Server Error");
  }

  private observationJson(uuid: string): Record<string, unknown> {
    const { activity, ...o } = this.observations.get(uuid)!;
    const associations = [...this.associations]
      .filter(([, a]) => a.observation_uuid === uuid)
      .map(([key, a]) => ({ uuid: key, link_name: a.link_name, to_concept: a.to_concept, link_value: a.link_value, mime_type: a.mime_type }));
    return { uuid, ...o, ...(activity == null ? {} : { activity }), associations };
  }

  override async observation<T>(uuid: string): Promise<T> {
    if (!this.observations.has(uuid)) throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
    return this.observationJson(uuid) as T;
  }

  override async imagedMoment<T>(uuid: string): Promise<T> {
    const statics = this.moments.get(uuid);
    if (!statics || this.deletedMoments.has(uuid)) throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
    const image = statics.image_reference_uuid;
    return {
      uuid,
      video_reference_uuid: statics.video_reference_uuid ?? null,
      recorded_timestamp: statics.index_recorded_timestamp ?? null,
      elapsed_time_millis: statics.index_elapsed_time_millis || null,
      observations: [...this.observations].filter(([, o]) => o.imaged_moment_uuid === uuid).map(([k]) => this.observationJson(k)),
      image_references: image ? [{ uuid: image, url: statics.image_url }] : [],
    } as T;
  }

  override async updateObservation(uuid: string, data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    this.beforeWrite("update_observation", uuid, data);
    const o = this.observations.get(uuid);
    if (!o) throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
    if (data.concept != null) o.concept = data.concept;
    if (data.observer != null) o.observer = data.observer;
    if (data.group != null) o.group = data.group;
    if (data.activity != null) o.activity = data.activity;
    // Annosaurus does this too: no timestamp sent means now.
    o.observation_timestamp = data.observation_timestamp || new Date().toISOString();
    return this.observationJson(uuid);
  }

  override async updateAssociation(uuid: string, data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    this.beforeWrite("update_association", uuid, data);
    const a = this.associations.get(uuid);
    if (!a) throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
    if (data.to_concept != null) a.to_concept = data.to_concept;
    if (data.link_value != null) a.link_value = data.link_value;
    return { uuid, ...a };
  }

  override async createAssociation(data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    const observation = String(data.observation_uuid);
    this.beforeWrite("create_association", observation, data);
    if (!this.observations.has(observation)) throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
    const key = this.newUuid();
    this.associations.set(key, {
      observation_uuid: observation,
      link_name: String(data.link_name),
      to_concept: data.to_concept || "self",
      link_value: data.link_value ?? "",
      mime_type: data.mime_type ?? "",
    });
    return { uuid: key, ...this.associations.get(key) };
  }

  override async deleteAssociations(uuids: string[]): Promise<void> {
    uuids.forEach((u) => this.beforeWrite("delete_association", u));
    uuids.forEach((u) => this.associations.delete(u));
  }

  override async deleteObservations(uuids: string[]): Promise<void> {
    uuids.forEach((u) => this.beforeWrite("delete_observation", u));
    for (const uuid of uuids) {
      const o = this.observations.get(uuid);
      if (!o) continue;
      this.observations.delete(uuid);
      for (const [k, a] of [...this.associations]) if (a.observation_uuid === uuid) this.associations.delete(k);
      const others = [...this.observations.values()].some((x) => x.imaged_moment_uuid === o.imaged_moment_uuid);
      if (!others && !this.moments.get(o.imaged_moment_uuid)?.image_reference_uuid) this.deletedMoments.add(o.imaged_moment_uuid);
    }
  }

  /** Like Annosaurus: UUIDs sent are ignored, and the reply lists every observation on the moments touched. */
  override async createAnnotations(annotations: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
    for (const a of annotations) this.beforeWrite("create_annotation", String(a.observation_uuid ?? ""), a);
    const touched: string[] = [];
    // Like Annosaurus: a bulk create puts a moment's new observations in a
    // set keyed by (uuid, concept, observation timestamp, observer), with
    // no uuid yet, so look-alikes in one request collapse into one.
    const seen = new Set<string>();
    for (const a of annotations) {
      const moment = String(a.imaged_moment_uuid ?? "");
      if (!this.moments.has(moment)) throw new M3Error("Annosaurus", 400, "Annosaurus: 400 Unknown imaged moment");
      const key = [moment, a.concept, a.observation_timestamp, a.observer].join("|");
      if (annotations.length > 1 && seen.has(key)) continue;
      seen.add(key);
      this.deletedMoments.delete(moment);
      const observation = this.newUuid();
      this.observations.set(observation, {
        imaged_moment_uuid: moment,
        concept: String(a.concept),
        observer: String(a.observer ?? ""),
        group: String(a.group ?? ""),
        activity: (a.activity as string | undefined) ?? null,
        observation_timestamp: String(a.observation_timestamp ?? new Date().toISOString()),
      });
      for (const link of (a.associations ?? []) as Record<string, string>[]) {
        this.associations.set(this.newUuid(), {
          observation_uuid: observation,
          link_name: link.link_name,
          to_concept: link.to_concept || "self",
          link_value: link.link_value ?? "",
          mime_type: link.mime_type ?? "",
        });
      }
      if (!touched.includes(moment)) touched.push(moment);
    }
    return touched.flatMap((moment) =>
      [...this.observations]
        .filter(([, o]) => o.imaged_moment_uuid === moment)
        .map(([key]) => {
          const { uuid: _, ...rest } = this.observationJson(key);
          return { observation_uuid: key, ...rest };
        }),
    );
  }

  /** The concept of a box's observation. */
  conceptOf(associationUuid: string): string {
    return this.observations.get(this.associations.get(associationUuid)!.observation_uuid)!.concept;
  }

  /** Parsed link_value of a box. */
  box(associationUuid: string): Record<string, unknown> {
    return JSON.parse(this.associations.get(associationUuid)!.link_value);
  }

  /** Make the server know these locally built associations. */
  track(...associations: BoundingBoxAssociation[]): void {
    for (const a of associations) {
      this.addRow({
        imaged_moment_uuid: a.observation.imagedMomentUuid,
        observation_uuid: a.observation.uuid,
        association_uuid: a.uuid,
        observer: a.observation.observer,
        concept: a.concept,
        observation_group: a.observation.group,
        to_concept: a.part,
        link_value: JSON.stringify(a.data),
        image_reference_uuid: "00000000-0000-0000-0000-0000000000d0",
      });
    }
  }

  override async imageReference<T>(uuid: string): Promise<T> {
    this.imageLookups.push(uuid);
    for (const m of this.moments.values()) {
      if (String(m.image_reference_uuid) === uuid && m.image_url) return { uuid, url: m.image_url } as T;
    }
    throw new M3Error("Annosaurus", 404, "Annosaurus: 404");
  }
}

export class FakeVampireSquid extends VampireSquid {
  requested: string[] = [];

  constructor(readonly sequences: Record<string, unknown>[] = []) {
    super("http://vampire-squid.test");
  }

  override async sequenceNames(): Promise<string[]> {
    return ["Doc Ricketts 1234"];
  }

  override async sequence<T>(name: string): Promise<T> {
    this.requested.push(name);
    const found = this.sequences.find((s) => s.name === name);
    if (!found) throw new M3Error("Vampire Squid", 404, "Vampire Squid: 404");
    return found as T;
  }
}

export class FakeKnowledgeBase extends KnowledgeBase {
  constructor(
    readonly names = ["Aegina", "Bathochordaeus", "Nanomia"],
    readonly aliases: Record<string, string> = {},
  ) {
    super("http://kb.test");
  }

  override async concepts(): Promise<string[]> {
    return [...this.names].reverse();
  }

  override async concept<T>(name: string): Promise<T> {
    const canonical = this.aliases[name] ?? name;
    if (!this.names.includes(canonical)) throw new M3Error("Knowledge base", 404, "404");
    return { name: canonical } as T;
  }

  override async taxa(concept: string): Promise<{ name: string }[]> {
    if (concept === "organism part") return [{ name: "tentacle" }, { name: "self" }];
    if (!this.names.includes(concept)) throw new M3Error("Knowledge base", 404, "404");
    return [{ name: concept }, { name: `${concept} sp. A` }];
  }
}

export class FakeUsers extends Users {
  constructor() {
    super("http://users.test");
  }

  override async all(): Promise<Record<string, unknown>[]> {
    return [{ username: "brian" }, { username: "alice" }, { username: "" }, { username: "alice" }];
  }
}

export function fakeM3(
  annosaurus = new FakeAnnosaurus(),
  vampireSquid = new FakeVampireSquid(),
  kb: KnowledgeBase = new FakeKnowledgeBase(),
): M3 & {
  annosaurus: FakeAnnosaurus;
  vampireSquid: FakeVampireSquid;
} {
  return {
    annosaurus,
    vampireSquid,
    kb,
    users: new FakeUsers(),
    skimmer: new Skimmer("http://skimmer.test"),
    beholder: new Beholder("http://beholder.test", null),
    vectors: null,
  };
}

export const A = "00000000-0000-0000-0000-00000000000a";
export const B = "00000000-0000-0000-0000-00000000000b";
export const C = "00000000-0000-0000-0000-00000000000c";

/** One query row for a box drawn on a still image (tests/fakes.py image_row). */
export function imageRow(
  associationUuid: string,
  options: { moment?: string; imageReference?: string; observation?: string; concept?: string; box?: Record<string, unknown> } = {},
): FixtureRow {
  const moment = options.moment ?? "00000000-0000-0000-0000-0000000000c1";
  const imageReference = options.imageReference ?? "00000000-0000-0000-0000-0000000000d1";
  return {
    video_reference_uuid: "00000000-0000-0000-0000-0000000000e1",
    imaged_moment_uuid: moment,
    observation_uuid: options.observation ?? `b5e${associationUuid.slice(3)}`,
    association_uuid: associationUuid,
    image_reference_uuid: imageReference,
    video_sequence_name: "Doc Ricketts 1234",
    video_start_timestamp: "2024-01-01T00:00:00Z",
    video_uri: "https://videos.example/master.mov",
    video_width: 1920,
    video_height: 1080,
    index_recorded_timestamp: "2024-01-01T00:00:05Z",
    image_url: `https://images.example/${imageReference}.png`,
    observer: "someone",
    concept: options.concept ?? "Aegina",
    observation_group: "ROV",
    link_name: "bounding box",
    to_concept: "self",
    link_value: JSON.stringify({ ...(options.box ?? { x: 10, y: 20, width: 30, height: 40 }), image_reference_uuid: imageReference }),
    depth_meters: 812.5,
  };
}

/** The three-box world of tests/test_server.py: A and B on one image, C on another. */
export function worldRows(): FixtureRow[] {
  return [
    imageRow(A),
    imageRow(B, { box: { x: 5, y: 5, width: 50, height: 60 } }),
    imageRow(C, { moment: "00000000-0000-0000-0000-0000000000c2", imageReference: "00000000-0000-0000-0000-0000000000d2" }),
  ];
}

/** A box built locally, as tests/fakes.py make_association does. */
export function makeAssociation(
  uuid: string,
  options: { observation?: string; concept?: string; box?: Record<string, unknown> } = {},
): BoundingBoxAssociation {
  const observation = new Observation({
    uuid: options.observation ?? "00000000-0000-0000-0000-0000000000b0",
    concept: options.concept ?? "Aegina",
    observer: "someone",
    group: "ROV",
    imagedMomentUuid: "00000000-0000-0000-0000-0000000000c0",
  });
  return new BoundingBoxAssociation(uuid, { ...(options.box ?? { x: 10, y: 20, width: 30, height: 40 }) }, observation, "self");
}
