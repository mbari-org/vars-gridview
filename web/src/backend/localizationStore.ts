// Lookup tables built from one query's rows: observations, per-moment video
// and ancillary data, and boxes grouped by the frame they are drawn on.

import { BoundingBoxAssociation, BoxDataError, Observation } from "./association";
import type { ProxyData, VideoSequence } from "./loader";
import type { Row } from "./rows";
import { skip, type Skip } from "./skips";
import type { Micros } from "./time";

/** A moment's video columns (missing ones left out). */
export interface MomentVideoData {
  index_elapsed_time_millis?: number;
  index_timecode?: string;
  index_recorded_timestamp?: Micros;
  video_start_timestamp?: Micros;
  video_uri: string;
  video_container?: string;
  video_reference_uuid?: string;
  video_sequence_name?: string;
  video_width?: number;
  video_height?: number;
}

/** A moment's ancillary data (missing values left out). */
export type Ancillary = Record<string, string | number>;

/** Boxes on one frame: an imaged moment, and the image when there is one. */
export interface AssociationGroup {
  momentUuid: string;
  imageReferenceUuid: string | null;
  associations: BoundingBoxAssociation[];
}

const ANCILLARY = [
  "camera_platform",
  "video_sequence_name",
  "depth_meters",
  "latitude",
  "longitude",
  "oxygen_ml_per_l",
  "pressure_dbar",
  "salinity",
  "temperature_celsius",
  "light_transmission",
] as const;

const VIDEO = [
  "index_elapsed_time_millis",
  "index_timecode",
  "index_recorded_timestamp",
  "video_start_timestamp",
  "video_uri",
  "video_container",
  "video_reference_uuid",
  "video_sequence_name",
  "video_width",
  "video_height",
] as const;

const groupKey = (moment: string, image: string | null) => `${moment}|${image ?? ""}`;

export class LocalizationStore {
  imageReferenceUrls = new Map<string | null, string | null>();
  associationGroups = new Map<string, AssociationGroup>();
  observations = new Map<string, Observation>();
  momentVideoData = new Map<string, MomentVideoData>();
  momentProxyData = new Map<string, ProxyData | null>();
  momentTimestamps = new Map<string, Micros | null>();
  /** Video sequences by name; may be shared across queries as a cache. */
  videoSequencesByName = new Map<string, VideoSequence | null>();
  momentAncillaryData = new Map<string, Ancillary>();
  /** Boxes extractAssociations had to leave out, and why. */
  skips: Skip[] = [];

  /** Clear query-derived state before loading a new result set. */
  resetForQuery(): void {
    this.associationGroups.clear();
    this.observations.clear();
    this.momentVideoData.clear();
    this.momentProxyData.clear();
    this.momentTimestamps.clear();
    this.momentAncillaryData.clear();
    this.skips = [];
  }

  /** Fill the lookup tables from parsed rows. */
  mapMetadata(rows: Row[]): void {
    for (const row of rows) {
      const moment = row.imaged_moment_uuid;
      if (!this.imageReferenceUrls.has(row.image_reference_uuid)) {
        this.imageReferenceUrls.set(row.image_reference_uuid, row.image_url);
      }

      if (!this.observations.has(row.observation_uuid)) {
        try {
          this.observations.set(
            row.observation_uuid,
            new Observation({
              uuid: row.observation_uuid,
              concept: row.concept,
              observer: row.observer,
              group: row.observation_group,
              imagedMomentUuid: moment,
            }),
          );
        } catch (error) {
          console.error(`Error creating observation ${row.observation_uuid}: ${(error as Error).message}`);
          continue;
        }
      }

      if (!this.momentAncillaryData.has(moment)) {
        const ancillary: Ancillary = {};
        for (const key of ANCILLARY) {
          const value = row[key];
          if (value != null) ancillary[key] = value;
        }
        this.momentAncillaryData.set(moment, ancillary);
      }

      if (row.video_uri != null && !this.momentVideoData.has(moment)) {
        const video: Record<string, unknown> = {};
        for (const key of VIDEO) {
          const value = row[key];
          if (value != null) video[key] = value;
        }
        this.momentVideoData.set(moment, video as unknown as MomentVideoData);
      }
    }
  }

  /** Group bounding boxes by frame; records a skip for each one that can't be read. */
  extractAssociations(rows: Row[]): void {
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.link_name !== "bounding box") continue;
      const uuid = row.association_uuid;
      if (seen.has(uuid)) continue;
      seen.add(uuid);

      if (row.video_start_timestamp == null) {
        this.skips.push(skip("Video has no start time", "frame", uuid));
        continue;
      }
      if (row.video_sequence_name == null) {
        this.skips.push(skip("No video sequence", "frame", uuid));
        continue;
      }
      const observation = this.observations.get(row.observation_uuid);
      if (!observation) {
        this.skips.push(skip("Observation could not be read", "box", uuid));
        continue;
      }

      let association: BoundingBoxAssociation;
      try {
        if (row.link_value == null) throw new TypeError("The box has no link_value");
        const data: unknown = JSON.parse(row.link_value);
        if (typeof data !== "object" || data === null || Array.isArray(data)) {
          throw new TypeError("The box link_value is not a JSON object");
        }
        association = new BoundingBoxAssociation(uuid, data, observation, row.to_concept ?? "self");
      } catch (error) {
        const bad = error instanceof SyntaxError || error instanceof BoxDataError;
        const detail = (error as Error).message;
        this.skips.push(skip(bad ? "Bad box data" : "Box could not be read", "box", uuid, detail));
        continue;
      }

      const image = association.imageReferenceUuid;
      const key = groupKey(row.imaged_moment_uuid, image);
      let group = this.associationGroups.get(key);
      if (!group) {
        group = { momentUuid: row.imaged_moment_uuid, imageReferenceUuid: image, associations: [] };
        this.associationGroups.set(key, group);
      }
      group.associations.push(association);
    }
  }
}
