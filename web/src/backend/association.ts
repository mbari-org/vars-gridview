// Bounding-box associations and their observations, with local edit
// tracking (dirty flags) so edits know what to save to Annosaurus.

import { parseUuid } from "./values";

/** A box's link_value JSON: x, y, width, height and optional metadata. */
export type BoxData = { x: number; y: number; width: number; height: number } & Record<string, unknown>;

export const BOX_KEYS = ["x", "y", "width", "height"] as const;

/** A VARS observation: what was seen, by whom, on which imaged moment. */
export class Observation {
  readonly uuid: string;
  concept: string;
  observer: string;
  group: string;
  readonly imagedMomentUuid: string;
  /** When it was made (ISO 8601), once loaded; updates must send it back. */
  observationTimestamp: string | null;

  /** @throws Error if a field is missing or a UUID is invalid. */
  constructor(fields: {
    uuid: string;
    concept: string | null;
    observer: string | null;
    group: string | null;
    imagedMomentUuid: string;
    observationTimestamp?: string | null;
  }) {
    for (const key of ["concept", "observer", "group"] as const) {
      if (typeof fields[key] !== "string") throw new Error(`${key}: Input should be a valid string`);
    }
    this.uuid = parseUuid(fields.uuid);
    this.concept = fields.concept as string;
    this.observer = fields.observer as string;
    this.group = fields.group as string;
    this.imagedMomentUuid = parseUuid(fields.imagedMomentUuid);
    this.observationTimestamp = fields.observationTimestamp ?? null;
  }
}

/** Bad box data: a key is missing or a value is out of range. */
export class BoxDataError extends Error {}

/** What snapshot() captures, so unsaved edits can be rolled back. */
export interface AssociationSnapshot {
  concept: string;
  toConcept: string;
  data: BoxData;
  dirtyConcept: boolean;
  dirtyPart: boolean;
  dirtyBox: boolean;
}

const clone = <T>(value: T): T => structuredClone(value);

/** Deep equality of JSON values (key order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  const rb = b as Record<string, unknown>;
  return ka.length === kb.length && ka.every((k) => k in rb && jsonEqual((a as Record<string, unknown>)[k], rb[k]));
}

/** A "bounding box" association: its box JSON, observation and part. */
export class BoundingBoxAssociation {
  readonly uuid: string;
  readonly observation: Observation;
  private _data: BoxData;
  private _toConcept: string;
  private _dirtyConcept = false;
  private _dirtyPart = false;
  private _dirtyBox = false;
  /** Deleted in VARS (here or by someone else). */
  deleted = false;

  /**
   * @param data parsed link_value; needs integer x, y >= 0 and width, height > 0.
   * @param toConcept the part ("self" for the whole animal).
   * @throws BoxDataError if *data* is not a valid box.
   */
  constructor(uuid: string, data: unknown, observation: Observation, toConcept: string) {
    BoundingBoxAssociation.validateData(data);
    this.uuid = parseUuid(uuid);
    this._data = clone(data);
    this.observation = observation;
    this._toConcept = toConcept;
  }

  /** Parse a link_value string into an association. */
  static fromLinkValue(uuid: string, linkValue: string, observation: Observation, toConcept: string) {
    return new BoundingBoxAssociation(uuid, JSON.parse(linkValue), observation, toConcept);
  }

  /** @throws BoxDataError unless *data* is an object with a valid box. */
  static validateData(data: unknown): asserts data is BoxData {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new BoxDataError("Bounding box data must be a JSON object.");
    }
    const d = data as Record<string, unknown>;
    const missing = BOX_KEYS.filter((k) => !(k in d));
    if (missing.length) {
      throw new BoxDataError(`Bounding box data is missing required key(s): ${missing.join(", ")}`);
    }
    if (!BOX_KEYS.every((k) => Number.isInteger(d[k]))) {
      throw new BoxDataError("Bounding box data must contain integer values for x, y, width, and height.");
    }
    if ((d.width as number) <= 0 || (d.height as number) <= 0) {
      throw new BoxDataError("Bounding box width and height must be positive integers.");
    }
    if ((d.x as number) < 0 || (d.y as number) < 0) {
      throw new BoxDataError("Bounding box x and y coordinates must be non-negative integers.");
    }
  }

  /** A copy of the box data. */
  get data(): BoxData {
    return clone(this._data);
  }

  /** The box data as link_value JSON. */
  linkValue(): string {
    return JSON.stringify(this._data);
  }

  /** Merge *data* into the box data; marks the box dirty if a value changed. */
  updateData(data: Record<string, unknown>): void {
    const changed = Object.entries(data).some(([k, v]) => k in this._data && !jsonEqual(this._data[k], v));
    Object.assign(this._data, clone(data));
    if (changed) this._dirtyBox = true;
  }

  get x(): number {
    return this._data.x;
  }

  get y(): number {
    return this._data.y;
  }

  get width(): number {
    return this._data.width;
  }

  get height(): number {
    return this._data.height;
  }

  get xf(): number {
    return this.x + this.width;
  }

  get yf(): number {
    return this.y + this.height;
  }

  /** Corners as [x, y, xf, yf]. */
  get box(): [number, number, number, number] {
    return [this.x, this.y, this.xf, this.yf];
  }

  get verifier(): string | null {
    return (this._data.verifier as string | undefined) ?? null;
  }

  get verified(): boolean {
    return this.verifier !== null;
  }

  get tags(): unknown[] {
    return Array.isArray(this._data.tags) ? [...this._data.tags] : [];
  }

  get isTraining(): boolean {
    return this.tags.includes("training");
  }

  /** Model confidence, when a model made the box. */
  get confidence(): number | null {
    const c = this._data.confidence;
    return typeof c === "number" ? c : null;
  }

  /** What made the box (a model name), when recorded. */
  get generator(): string | null {
    const g = this._data.generator;
    return g == null ? null : typeof g === "string" ? g : JSON.stringify(g);
  }

  /** The image the box is drawn on, from the box JSON. */
  get imageReferenceUuid(): string | null {
    const value = this._data.image_reference_uuid;
    if (!value) return null;
    try {
      return parseUuid(String(value));
    } catch {
      return null;
    }
  }

  /** The observation's concept. */
  get concept(): string {
    return this.observation.concept;
  }

  /** The association's to_concept ("self" for the whole animal). */
  get part(): string {
    return this._toConcept;
  }

  get textLabel(): string {
    return this.part === "self" ? this.concept : `${this.concept} ${this.part}`;
  }

  get dirtyConcept(): boolean {
    return this._dirtyConcept;
  }

  get dirtyPart(): boolean {
    return this._dirtyPart;
  }

  get dirtyBox(): boolean {
    return this._dirtyBox;
  }

  get dirty(): boolean {
    return this._dirtyConcept || this._dirtyPart || this._dirtyBox;
  }

  /** Mark one part saved (once Annosaurus has it). */
  markSaved(what: "concept" | "part" | "box"): void {
    if (what === "concept") this._dirtyConcept = false;
    else if (what === "part") this._dirtyPart = false;
    else this._dirtyBox = false;
  }

  /** Set concept and part; null leaves one as it is. */
  setConcept(concept: string | null, part: string | null): void {
    if (concept !== null && concept !== this.concept) {
      this.observation.concept = concept;
      this._dirtyConcept = true;
    }
    if (part !== null && part !== this.part) {
      this._toConcept = part;
      this._dirtyPart = true;
    }
  }

  setVerifiedConcept(concept: string | null, part: string | null, verifier: string): void {
    this.setConcept(concept, part);
    this.verify(verifier);
  }

  verify(verifier: string): void {
    if ((this._data.verifier ?? null) !== verifier) {
      this._data.verifier = verifier;
      this._dirtyBox = true;
    }
  }

  unverify(): void {
    if (this.verified) {
      delete this._data.verifier;
      this._dirtyBox = true;
    }
  }

  markForTraining(): void {
    const tags = Array.isArray(this._data.tags) ? (this._data.tags as unknown[]) : [];
    this._data.tags = tags;
    if (!tags.includes("training")) {
      tags.push("training");
      this._dirtyBox = true;
    }
  }

  unmarkForTraining(): void {
    const tags = this._data.tags;
    if (Array.isArray(tags) && tags.includes("training")) {
      tags.splice(tags.indexOf("training"), 1);
      this._dirtyBox = true;
    }
  }

  /** Local state, so edits not yet saved can be rolled back. */
  snapshot(): AssociationSnapshot {
    return {
      concept: this.observation.concept,
      toConcept: this._toConcept,
      data: clone(this._data),
      dirtyConcept: this._dirtyConcept,
      dirtyPart: this._dirtyPart,
      dirtyBox: this._dirtyBox,
    };
  }

  /**
   * Roll back whatever is still dirty to *snapshot*. A save clears each flag
   * once that part reaches Annosaurus, so a part still dirty was not saved.
   */
  revertUnpushed(snapshot: AssociationSnapshot): void {
    if (this._dirtyConcept) {
      this.observation.concept = snapshot.concept;
      this._dirtyConcept = snapshot.dirtyConcept;
    }
    if (this._dirtyPart) {
      this._toConcept = snapshot.toConcept;
      this._dirtyPart = snapshot.dirtyPart;
    }
    if (this._dirtyBox) {
      this._data = clone(snapshot.data);
      this._dirtyBox = snapshot.dirtyBox;
    }
  }

  /**
   * Replace local state with what Annosaurus has now; clears dirty flags.
   *
   * @throws BoxDataError if *data* is not a valid box.
   */
  loadRemote(
    concept: string,
    toConcept: string,
    data: unknown,
    observer: string | null = null,
    observationTimestamp: string | null = null,
  ): void {
    BoundingBoxAssociation.validateData(data);
    this.observation.concept = concept;
    if (observer !== null) this.observation.observer = observer;
    if (observationTimestamp !== null) this.observation.observationTimestamp = observationTimestamp;
    this._toConcept = toConcept;
    this._data = clone(data);
    this._dirtyConcept = this._dirtyPart = this._dirtyBox = false;
  }

  /**
   * Set concept, part and box data at once, marking what changed.
   *
   * @throws BoxDataError if *data* is not a valid box.
   */
  applyState(concept: string, toConcept: string, data: unknown): void {
    BoundingBoxAssociation.validateData(data);
    this.setConcept(concept, toConcept);
    if (!jsonEqual(data, this._data)) {
      this._data = clone(data);
      this._dirtyBox = true;
    }
  }
}
