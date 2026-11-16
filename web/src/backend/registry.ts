// What a session's recent queries returned. Edits name boxes by UUID and
// image requests name frames by source id; the registry resolves both, and
// only what a query loaded can be touched.

import type { FrameSource } from "./frameSource";
import type { LocalizationRecord } from "./records";

/** A skipped box this session may fix, while it still has *linkValue*. */
export interface Repairable {
  observationUuid: string;
  linkValue: string;
}

const key = (uuid: string) => uuid.toLowerCase();

/**
 * Localizations and frame sources from the last *keepQueries* result sets,
 * so memory follows what is open (a few tabs), not session length.
 */
export class ResultRegistry {
  private _generation = 0;
  private readonly byUuid = new Map<string, LocalizationRecord>();
  private readonly byObservation = new Map<string, Set<string>>();
  private readonly bySource = new Map<string, Set<string>>();
  private readonly sources = new Map<string, FrameSource>();
  private readonly sourceRefs = new Map<string, number>();
  private readonly fixable = new Map<string, Repairable & { generation: number }>();

  constructor(private readonly keepQueries = 3) {}

  /** Start a new result set and drop ones older than *keepQueries*. */
  beginQuery(): number {
    this._generation += 1;
    const oldest = this._generation - this.keepQueries + 1;
    for (const [uuid, record] of [...this.byUuid]) if (record.generation < oldest) this.remove(uuid);
    for (const [uuid, entry] of [...this.fixable]) if (entry.generation < oldest) this.fixable.delete(uuid);
    return this._generation;
  }

  /** The newest result set; records added now are kept with it. */
  get generation(): number {
    return this._generation;
  }

  get size(): number {
    return this.byUuid.size;
  }

  /** Let this session fix a skipped box, if it still has *linkValue*. */
  allowRepair(uuid: string, observationUuid: string, linkValue: string): void {
    this.fixable.set(key(uuid), { generation: this._generation, observationUuid, linkValue });
  }

  /** The observation and loaded link value of a fixable skipped box. */
  repairable(uuid: string): Repairable | null {
    const entry = this.fixable.get(key(uuid));
    return entry ? { observationUuid: entry.observationUuid, linkValue: entry.linkValue } : null;
  }

  repaired(uuid: string): void {
    this.fixable.delete(key(uuid));
  }

  add(record: LocalizationRecord): void {
    const uuid = key(record.association.uuid);
    this.remove(uuid);
    this.byUuid.set(uuid, record);
    const observation = key(record.association.observation.uuid);
    if (!this.byObservation.has(observation)) this.byObservation.set(observation, new Set());
    this.byObservation.get(observation)!.add(uuid);
    if (!this.bySource.has(record.source.id)) this.bySource.set(record.source.id, new Set());
    this.bySource.get(record.source.id)!.add(uuid);
    this.retain(record.source);
  }

  record(uuid: string): LocalizationRecord | null {
    return this.byUuid.get(key(uuid)) ?? null;
  }

  /** Known records (not deleted), and the UUIDs that are not loaded. */
  records(uuids: string[]): { found: LocalizationRecord[]; missing: string[] } {
    const found: LocalizationRecord[] = [];
    const missing: string[] = [];
    for (const uuid of new Set(uuids.map(key))) {
      const record = this.byUuid.get(uuid);
      if (!record || record.association.deleted) missing.push(uuid);
      else found.push(record);
    }
    return { found, missing };
  }

  /** Loaded boxes of one observation (possibly from other pages). */
  onObservation(observationUuid: string): LocalizationRecord[] {
    return this.lookup(this.byObservation.get(key(observationUuid)));
  }

  /** Loaded boxes drawn on one frame. */
  onSource(sourceId: string): LocalizationRecord[] {
    return this.lookup(this.bySource.get(sourceId));
  }

  discard(uuid: string): void {
    this.remove(key(uuid));
  }

  source(sourceId: string): FrameSource | null {
    return this.sources.get(sourceId) ?? null;
  }

  private lookup(uuids: Set<string> | undefined): LocalizationRecord[] {
    return [...(uuids ?? [])].flatMap((u) => this.byUuid.get(u) ?? []);
  }

  private remove(uuid: string): void {
    const record = this.byUuid.get(uuid);
    if (!record) return;
    this.byUuid.delete(uuid);
    const observation = key(record.association.observation.uuid);
    const siblings = this.byObservation.get(observation);
    if (siblings) {
      siblings.delete(uuid);
      if (!siblings.size) this.byObservation.delete(observation);
    }
    const onFrame = this.bySource.get(record.source.id);
    if (onFrame) {
      onFrame.delete(uuid);
      if (!onFrame.size) this.bySource.delete(record.source.id);
    }
    this.release(record.source);
  }

  private retain(source: FrameSource): void {
    this.sources.set(source.id, source);
    this.sourceRefs.set(source.id, (this.sourceRefs.get(source.id) ?? 0) + 1);
  }

  private release(source: FrameSource): void {
    const refs = (this.sourceRefs.get(source.id) ?? 0) - 1;
    if (refs <= 0) {
      this.sourceRefs.delete(source.id);
      this.sources.delete(source.id);
    } else {
      this.sourceRefs.set(source.id, refs);
    }
  }
}
