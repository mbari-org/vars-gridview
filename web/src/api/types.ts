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
}

export interface QueryPage {
  total: number;
  offset: number;
  limit: number;
  localizations: Localization[];
  skipped: number;
}

export interface Failure {
  uuid: string;
  error: string;
}

export interface MutationResult {
  updated: Localization[];
  deleted: string[];
  failures: Failure[];
  concept_remapped: { requested: string; canonical: string } | null;
}
