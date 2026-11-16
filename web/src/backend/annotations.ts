// Annotation writes to Annosaurus (port of services/annotation_service.py).
// Edits go through here rather than calling the client directly.

import type { BoundingBoxAssociation, Observation } from "./association";
import type { Annosaurus } from "./m3";
import { pyJsonDumps } from "./pyjson";

/** An association as Annosaurus returns it. */
export interface RawAssociation {
  uuid?: string;
  observation_uuid?: string;
  link_name?: string;
  to_concept?: string | null;
  link_value?: string | null;
  mime_type?: string | null;
}

/** An observation as Annosaurus returns it, with its associations. */
export interface RawObservation {
  uuid?: string;
  /** Bulk-create replies name the observation here instead of in uuid. */
  observation_uuid?: string;
  imaged_moment_uuid?: string;
  concept?: string;
  observer?: string | null;
  group?: string | null;
  activity?: string | null;
  observation_timestamp?: string | null;
  duration_millis?: number | null;
  associations?: RawAssociation[];
  [key: string]: unknown;
}

/** An imaged moment with its observations, images and ancillary data. */
export interface RawMoment {
  uuid?: string;
  video_reference_uuid?: string | null;
  timecode?: string | null;
  elapsed_time_millis?: number | null;
  recorded_timestamp?: string | null;
  observations?: RawObservation[];
  image_references?: Record<string, unknown>[];
  ancillary_data?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/** What a new association needs; to_concept defaults to "self". */
export interface LinkSpec {
  link_name: string;
  to_concept?: string | null;
  link_value?: string | null;
  mime_type?: string | null;
}

export const BOX_LINK_NAME = "bounding box";

export class AnnotationService {
  /**
   * @param observer username recorded on concept edits unless a caller
   *   names another.
   */
  constructor(
    readonly annosaurus: Annosaurus,
    public observer: string,
  ) {}

  /**
   * Save whatever is dirty on *assoc*, clearing each flag once saved. A
   * concept or part change rewrites the box too, as the Python service did.
   *
   * @throws M3Error on any Annosaurus error (unsaved parts stay dirty).
   */
  async pushChanges(assoc: BoundingBoxAssociation, observer: string | null = null): Promise<void> {
    if (assoc.deleted) return;
    const who = observer || this.observer;
    let writeBox = false;
    if (assoc.dirtyConcept) {
      await this.updateObservationConcept(assoc.observation, assoc.concept, who);
      assoc.observation.observer = who;
      assoc.markSaved("concept");
      writeBox = true;
    }
    if (assoc.dirtyPart) {
      await this.annosaurus.updateAssociation(assoc.uuid, { to_concept: assoc.part });
      assoc.markSaved("part");
      writeBox = true;
    }
    if (assoc.dirtyBox) writeBox = true;
    if (writeBox) {
      await this.updateBoxData(assoc.uuid, assoc.data);
      // Only now has the box reached the server.
      assoc.markSaved("box");
    }
  }

  /** Delete one box and mark it deleted. */
  async deleteAssociation(assoc: BoundingBoxAssociation): Promise<void> {
    await this.annosaurus.deleteAssociations([assoc.uuid]);
    assoc.deleted = true;
  }

  /** Delete one observation with all its associations. */
  deleteObservation(observationUuid: string): Promise<void> {
    return this.annosaurus.deleteObservations([observationUuid]);
  }

  deleteAssociations(uuids: string[]): Promise<void> {
    return this.annosaurus.deleteAssociations(uuids);
  }

  deleteObservations(uuids: string[]): Promise<void> {
    return this.annosaurus.deleteObservations(uuids);
  }

  /** Add an association to an observation; Annosaurus assigns the UUID. */
  async createAssociation(observationUuid: string, link: LinkSpec): Promise<RawAssociation> {
    const data: Record<string, string> = {
      observation_uuid: observationUuid,
      link_name: link.link_name,
      to_concept: link.to_concept || "self",
      link_value: link.link_value || "",
    };
    if (link.mime_type) data.mime_type = link.mime_type;
    return (await this.annosaurus.createAssociation(data)) as RawAssociation;
  }

  /** Create annotations in bulk; the reply lists observations on the moments touched. */
  async createAnnotations(annotations: Record<string, unknown>[]): Promise<RawObservation[]> {
    return (await this.annosaurus.createAnnotations(annotations)) as RawObservation[];
  }

  /** Replace a box's link_value JSON. */
  async updateBoxData(associationUuid: string, data: Record<string, unknown>): Promise<void> {
    await this.annosaurus.updateAssociation(associationUuid, { link_value: pyJsonDumps(data) });
  }

  async setAssociationValue(associationUuid: string, linkValue: string): Promise<void> {
    await this.annosaurus.updateAssociation(associationUuid, { link_value: linkValue });
  }

  getImagedMoment(uuid: string): Promise<RawMoment> {
    return this.annosaurus.imagedMoment<RawMoment>(uuid);
  }

  getObservation(uuid: string): Promise<RawObservation> {
    return this.annosaurus.observation<RawObservation>(uuid);
  }

  /** UUIDs (lowercase) of the observation's bounding boxes. */
  async getObservationBoundingBoxAssociationUuids(observationUuid: string): Promise<Set<string>> {
    const observation = await this.getObservation(observationUuid);
    return new Set(
      (observation.associations ?? []).filter((a) => a.link_name === BOX_LINK_NAME).map((a) => String(a.uuid).toLowerCase()),
    );
  }

  private async updateObservationConcept(observation: Observation, concept: string, observer: string): Promise<void> {
    // Annosaurus sets observation_timestamp to now unless it is sent.
    if (observation.observationTimestamp === null) {
      const current = await this.getObservation(observation.uuid);
      observation.observationTimestamp = current.observation_timestamp ?? null;
    }
    const data: Record<string, string> = { concept, observer };
    if (observation.observationTimestamp) data.observation_timestamp = observation.observationTimestamp;
    await this.annosaurus.updateObservation(observation.uuid, data);
  }
}
