// A loaded box with where it is drawn, and its API form (Localization).

import type { Localization } from "@/api/types";
import type { BoundingBoxAssociation } from "./association";
import type { FrameSource } from "./frameSource";
import type { Ancillary } from "./localizationStore";
import { formatIso, type Micros } from "./time";

/** Box JSON keys Localization has fields for; the rest go in *extra*. */
const KNOWN_DATA_KEYS = new Set([
  "x",
  "y",
  "width",
  "height",
  "verifier",
  "tags",
  "confidence",
  "generator",
  "image_reference_uuid",
]);

export interface RecordVideo {
  video_sequence_name?: string | null;
  video_reference_uuid?: string | null;
  elapsed_time_millis?: number | null;
}

export class LocalizationRecord {
  association: BoundingBoxAssociation;
  source: FrameSource;
  isImage: boolean;
  recordedTimestamp: Micros | null;
  video: RecordVideo;
  ancillary: Ancillary;
  /** The result set it was loaded with (see ResultRegistry). */
  generation: number;
  /** identity-reference on the observation. */
  identity: string | null;
  /** population-quantity on the observation. */
  population: string | null;

  constructor(fields: {
    association: BoundingBoxAssociation;
    source: FrameSource;
    isImage: boolean;
    recordedTimestamp?: Micros | null;
    video?: RecordVideo;
    ancillary?: Ancillary;
    generation?: number;
    identity?: string | null;
    population?: string | null;
  }) {
    this.association = fields.association;
    this.source = fields.source;
    this.isImage = fields.isImage;
    this.recordedTimestamp = fields.recordedTimestamp ?? null;
    this.video = fields.video ?? {};
    this.ancillary = fields.ancillary ?? {};
    this.generation = fields.generation ?? 0;
    this.identity = fields.identity ?? null;
    this.population = fields.population ?? null;
  }

  /** A copy with some fields replaced (same association object unless given). */
  with(fields: Partial<Omit<LocalizationRecord, "with" | "toLocalization">>): LocalizationRecord {
    return new LocalizationRecord({ ...this, ...fields });
  }

  toLocalization(): Localization {
    const assoc = this.association;
    const data = assoc.data;
    const imageReference = data.image_reference_uuid;
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (!KNOWN_DATA_KEYS.has(k)) extra[k] = v;
    const videoReference = this.video.video_reference_uuid;
    return {
      uuid: assoc.uuid,
      observation_uuid: assoc.observation.uuid,
      imaged_moment_uuid: assoc.observation.imagedMomentUuid,
      image_reference_uuid: imageReference ? String(imageReference) : null,
      concept: assoc.concept,
      part: assoc.part,
      observer: assoc.observation.observer,
      group: assoc.observation.group,
      box: { x: assoc.x, y: assoc.y, width: assoc.width, height: assoc.height },
      verifier: assoc.verifier,
      training: assoc.isTraining,
      confidence: assoc.confidence,
      generator: assoc.generator,
      extra,
      source_id: this.source.id,
      source_kind: this.isImage ? "image" : "video",
      scale: [this.source.scaleX, this.source.scaleY],
      recorded_timestamp: this.recordedTimestamp == null ? null : formatIso(this.recordedTimestamp),
      video_sequence_name: this.video.video_sequence_name ?? null,
      video_reference_uuid: videoReference == null ? null : String(videoReference),
      elapsed_time_millis: this.video.elapsed_time_millis ?? null,
      ancillary: { ...this.ancillary },
      media_url: this.source.url || null,
      identity: this.identity,
      population: this.population,
      score: null,
    };
  }
}
