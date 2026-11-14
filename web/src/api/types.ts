import type { QueryBody } from "@/lib/querydoc";

// Mirrors src/vars_gridview/server/schemas.py; keep the two in sync.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Constraint {
  column: string;
  equals?: string;
  in?: string[];
  like?: string;
  notlike?: string;
  contains?: string;
  min?: number;
  max?: number;
  minmax?: [number, number];
  isnull?: boolean;
}

export interface Localization {
  uuid: string;
  observation_uuid: string;
  imaged_moment_uuid: string;
  image_reference_uuid: string | null;
  concept: string;
  part: string;
  observer: string;
  group: string;
  box: Box;
  verifier: string | null;
  training: boolean;
  confidence: number | null;
  generator: string | null;
  extra: Record<string, unknown>;
  source_id: string;
  source_kind: "image" | "video";
  scale: [number, number];
  recorded_timestamp: string | null;
  video_sequence_name: string | null;
  video_reference_uuid: string | null;
  elapsed_time_millis: number | null;
  ancillary: Record<string, string | number>;
  /** The still image, or the web-playable video the frame comes from. */
  media_url?: string | null;
  /** identity-reference on the observation: which individual it is. */
  identity?: string | null;
  /** population-quantity on the observation: a box around a group ("999" is "a bunch"). */
  population?: string | null;
  /** Match to a description or example search, when the page came from one. */
  score?: number | null;
}

export interface SkippedBox {
  reason: string;
  stage: "row" | "box" | "frame";
  detail: string;
  association_uuid: string | null;
  observation_uuid: string | null;
  imaged_moment_uuid: string | null;
  concept: string | null;
  observer: string | null;
  video_sequence_name: string | null;
  recorded_timestamp: string | null;
  image_url: string | null;
  video_uri: string | null;
  link_value: string | null;
  /** A corrected box GridView can save, when the fault is safe to fix. */
  repair: Box | null;
}

export interface QueryPage {
  total: number;
  offset: number;
  limit: number;
  localizations: Localization[];
  skipped: number;
  skipped_boxes: SkippedBox[];
  /** Boxes left out as on frames already signed off for the query's classes. */
  covered?: number;
}

export interface RepairResult {
  repaired: string[];
  failures: Failure[];
}

export interface Failure {
  uuid: string;
  error: string;
}

export interface Restored {
  previous_uuid: string;
  localization: Localization;
}

export interface MutationResult {
  created: Localization[];
  updated: Localization[];
  deleted: string[];
  restored: Restored[];
  failures: Failure[];
  concept_remapped: { requested: string; canonical: string } | null;
  /** Identity references now on observations, after an identity change. */
  identities?: Record<string, string | null>;
  /** Population quantities now on observations, after a population change. */
  populations?: Record<string, string | null>;
  /** Id to undo or redo this change with; null when nothing changed. */
  change: string | null;
}

export interface VectorQuery {
  model: string;
  text?: string | null;
  uuids?: string[];
  limit: number;
  min_score?: number | null;
}

export interface Vote {
  name: string;
  p: number;
}

export interface RankVote extends Vote {
  rank: string;
}

/** What a box's nearest neighbors across VARS say it is. */
export interface Suggestion {
  concepts: Vote[];
  ranks: RankVote[];
  suggestion: Vote | null;
  suggestion_rank: string | null;
  agreement: number;
  neighbors: number;
  /** The suggestion against the current label, by the concept tree. */
  relation: "same" | "refines" | "contains" | "differs" | "none";
}

export interface ModelInfo {
  key: string;
  label: string;
  blurb: string;
  text: boolean;
}

export interface VectorStatus {
  models: ModelInfo[];
  embeddings: { url: string; ok: boolean; error?: string; ready?: Record<string, boolean> } | null;
  qdrant: {
    url: string;
    ok: boolean;
    error?: string;
    collection?: string;
    points?: number;
    vectors?: string[];
  } | null;
}

export interface AssociationInfo {
  uuid: string | null;
  link_name: string;
  to_concept: string | null;
  link_value: string | null;
  mime_type: string | null;
}

/** An observation as VARS has it now, with its other associations. */
export interface ObservationInfo {
  uuid: string;
  concept: string;
  observer: string | null;
  group: string | null;
  activity: string | null;
  observation_timestamp: string | null;
  duration_millis: number | null;
  associations: AssociationInfo[];
  boxes: number;
}

export interface DiveIdentities {
  sequence: string;
  by_observation: Record<string, string>;
  numbers: { value: string; concepts: Record<string, number> }[];
  next: number;
}

export interface StoredQuery {
  id: string;
  kind: "saved" | "recent";
  name: string;
  description: string;
  body: QueryBody;
  created_at: string;
  updated_at: string;
  last_run_at: string | null;
  run_count: number;
}

export interface QueryLibraryInfo {
  saved: StoredQuery[];
  recent: StoredQuery[];
}

/**
 * Someone checked a frame for one concept: every object of it is boxed, or
 * none is there when *boxes* is empty.
 */
export interface SignOff {
  moments: string[];
  concept: string;
  username: string;
  signed_at: string;
  /** The frame's boxes of the concept when it was signed off. */
  boxes: string[];
}

export interface DuplicatePair {
  a: string;
  b: string;
  score: number;
}

export interface DuplicatesResult {
  pairs: DuplicatePair[];
  /** Copies found outside what was loaded. */
  boxes: Localization[];
}

/** One change someone made, and the boxes it touched. */
export interface ActivityEntry {
  id: number;
  at: string;
  username: string;
  action: string;
  detail: string;
  boxes: string[];
}

export interface ActivityPage {
  entries: ActivityEntry[];
  users: string[];
}

/** Training boxes for one concept, and frames signed off for it. */
export interface ConceptBalance {
  concept: string;
  training: number;
  verified: number;
  exhaustive: number;
  negative: number;
}
