// Ports tests/test_localization_store.py and test_roi_loader.py, plus the
// association model and registry.

import { describe, expect, it } from "vitest";
import { BoundingBoxAssociation, BoxDataError, Observation } from "../association";
import { FrameSource } from "../frameSource";
import { createWidgetSpecs, findMp4VideoData, mapProxyData, type ProxyData, type VideoSequence } from "../loader";
import { LocalizationStore, type AssociationGroup, type MomentVideoData } from "../localizationStore";
import { LocalizationRecord } from "../records";
import { ResultRegistry } from "../registry";
import type { Row } from "../rows";
import { parseIso, type Micros } from "../time";
import { FakeAnnosaurus } from "./fakes";

function makeRow(associationUuid: string, linkName = "bounding box", overrides: Partial<Row> = {}): Row {
  return {
    video_reference_uuid: "11111111-1111-1111-1111-111111111111",
    imaged_moment_uuid: "22222222-2222-2222-2222-222222222222",
    observation_uuid: "33333333-3333-3333-3333-333333333333",
    association_uuid: associationUuid,
    image_reference_uuid: null,
    video_sequence_name: "seq-a",
    chief_scientist: null,
    camera_platform: "Ventana",
    dive_number: "2916",
    video_start_timestamp: parseIso("2024-01-02T03:04:05Z"),
    video_container: "video/mp4",
    video_uri: "https://example/video.mp4",
    video_width: 1920,
    video_height: 1080,
    index_elapsed_time_millis: 1234,
    index_recorded_timestamp: null,
    index_timecode: "00:00:01:00",
    image_url: "https://example/image.jpg",
    image_format: "image/jpeg",
    observer: "observer-a",
    concept: "Some concept",
    observation_group: "group-a",
    link_name: linkName,
    to_concept: "self",
    link_value: '{"x":1,"y":2,"width":3,"height":4}',
    depth_meters: 1000.1,
    latitude: 36.7,
    longitude: -122.0,
    oxygen_ml_per_l: 2.1,
    pressure_dbar: 100.5,
    salinity: 34.2,
    temperature_celsius: 7.8,
    light_transmission: 0.4,
    ...overrides,
  };
}

const uuid = (n: number) => `00000000-0000-0000-0000-${n.toString(16).padStart(12, "0")}`;

function observation(concept = "Aegina"): Observation {
  return new Observation({ uuid: uuid(1), concept, observer: "x", group: "ROV", imagedMomentUuid: uuid(2) });
}

describe("LocalizationStore", () => {
  it("maps metadata and extracts bounding boxes", () => {
    const store = new LocalizationStore();
    const rows = [makeRow("44444444-4444-4444-4444-444444444444"), makeRow("55555555-5555-5555-5555-555555555555", "comment")];
    store.mapMetadata(rows);
    store.extractAssociations(rows);

    expect(store.observations.size).toBe(1);
    expect(store.momentVideoData.size).toBe(1);
    expect(store.momentAncillaryData.size).toBe(1);
    expect(store.associationGroups.size).toBe(1);
    const [group] = store.associationGroups.values();
    expect(group.associations.map((a) => a.uuid)).toEqual(["44444444-4444-4444-4444-444444444444"]);
    expect(store.momentAncillaryData.get(rows[0].imaged_moment_uuid)).not.toHaveProperty("chief_scientist");
  });

  it("finds an image box's URL by the image reference in its JSON", () => {
    const ref = "00000000-0000-0000-0000-0000000000D1";
    const box = { x: 0, y: 0, width: 1, height: 1, image_reference_uuid: ref };
    const association = new BoundingBoxAssociation(uuid(3), box, observation(), "self");
    expect(association.imageReferenceUuid).toBe(ref.toLowerCase());
  });

  it("records why boxes were left out", () => {
    const store = new LocalizationStore();
    const rows = [
      makeRow(uuid(1), "bounding box", { video_start_timestamp: null }),
      makeRow(uuid(2), "bounding box", { video_sequence_name: null }),
      makeRow(uuid(3), "bounding box", { link_value: "{oops" }),
      makeRow(uuid(4), "bounding box", { link_value: '{"x": 1, "y": 1, "width": 0, "height": 2}' }),
      makeRow(uuid(5), "bounding box", { link_value: "[1, 2]" }),
      makeRow(uuid(6), "bounding box", { observation_uuid: uuid(60), observer: null }),
    ];
    store.mapMetadata(rows);
    store.extractAssociations(rows);
    expect(store.skips.map((s) => [s.associationUuid, s.reason, s.stage])).toEqual([
      [uuid(1), "Video has no start time", "frame"],
      [uuid(2), "No video sequence", "frame"],
      [uuid(3), "Bad box data", "box"],
      [uuid(4), "Bad box data", "box"],
      [uuid(5), "Box could not be read", "box"],
      [uuid(6), "Observation could not be read", "box"],
    ]);
  });
});

describe("RoiLoader", () => {
  const sequences = (): Map<string, VideoSequence | null> =>
    new Map([
      [
        "seq-a",
        {
          name: "seq-a",
          videos: [
            {
              start_timestamp: "2024-01-01T00:00:00Z",
              duration_millis: 60_000,
              video_references: [
                { container: "video/quicktime", uri: "urn:master" },
                { container: "video/mp4", uri: "https://example/proxy.mp4", width: 960, height: 540 },
              ],
            },
          ],
        },
      ],
    ]);

  it("maps moments to their proxy video and timestamp", () => {
    const row = makeRow(uuid(9), "bounding box", {
      imaged_moment_uuid: "11111111-1111-1111-1111-111111111111",
      video_start_timestamp: parseIso("2024-01-01T00:00:00Z"),
      index_elapsed_time_millis: 5000,
      index_timecode: null,
    });
    const proxies = new Map<string, ProxyData | null>();
    const times = new Map<string, Micros | null>();
    mapProxyData({ rows: [row], momentProxyData: proxies, momentTimestamps: times, videoSequencesByName: sequences() });

    expect(times.get(row.imaged_moment_uuid)).toBe(parseIso("2024-01-01T00:00:05Z"));
    expect(proxies.get(row.imaged_moment_uuid)?.video_reference.uri).toBe("https://example/proxy.mp4");
  });

  it("finds no proxy outside the video", () => {
    expect(findMp4VideoData("seq-a", parseIso("2024-01-01T00:01:00.001Z"), sequences())).toBeNull();
    expect(findMp4VideoData("other", parseIso("2024-01-01T00:00:01Z"), sequences())).toBeNull();
  });

  it("stops when canceled", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      mapProxyData({
        rows: [makeRow(uuid(9))],
        momentProxyData: new Map(),
        momentTimestamps: new Map(),
        videoSequencesByName: new Map(),
        signal: controller.signal,
      }),
    ).toThrow("Proxy mapping cancelled");
  });

  const moment = "33333333-3333-3333-3333-333333333333";
  const image = "44444444-4444-4444-4444-444444444444";
  const now = parseIso("2024-06-01T12:00:00Z");
  const assocs = () =>
    [5, 6].map((n) => new BoundingBoxAssociation(uuid(n), { x: 0, y: 0, width: 1, height: 1 }, observation(), "self"));
  const groups = (associations: BoundingBoxAssociation[]): Map<string, AssociationGroup> =>
    new Map([[`${moment}|${image}`, { momentUuid: moment, imageReferenceUuid: image, associations }]]);

  it("builds one spec per box from the known image URL", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = assocs();
    const result = await createWidgetSpecs({
      annosaurus,
      associationGroups: groups([a, b]),
      momentVideoData: new Map([[moment, { video_uri: "https://example/original.mp4", video_start_timestamp: now - 10_000_000 }]]),
      momentProxyData: new Map([[moment, null]]),
      momentTimestamps: new Map([[moment, now]]),
      imageReferenceUrls: new Map([[image, "https://example/image.jpg"]]),
      momentAncillaryData: new Map([[moment, { depth: 1000 }]]),
    });

    expect(result.nImages).toBe(1);
    expect(result.nLocalizations).toBe(2);
    expect(result.widgetSpecs).toHaveLength(2);
    expect(result.failedAssociationUuids).toEqual([]);
    expect(annosaurus.imageLookups).toEqual([]);
    for (const spec of result.widgetSpecs) {
      expect(spec.sourceUrl).toBe("https://example/image.jpg");
      expect(spec.isImage).toBe(true);
      expect(spec.videoUrl).toBe("https://example/original.mp4");
      expect(spec.elapsedTimeMillis).toBe(10_000);
      expect(spec.associationIndex).toBe(1);
      expect(spec.associations).toHaveLength(2);
      expect(spec.associations[1]).toBe(spec.association);
    }
  });

  it("ignores missing proxy dimensions for an image", async () => {
    const [a] = assocs();
    const result = await createWidgetSpecs({
      annosaurus: new FakeAnnosaurus(),
      associationGroups: groups([a]),
      momentVideoData: new Map([[moment, {} as MomentVideoData]]),
      momentProxyData: new Map([[moment, { video: { start_timestamp: "2024-06-01T11:59:55Z" }, video_reference: { uri: "https://example/proxy.mp4" } }]]),
      momentTimestamps: new Map([[moment, now]]),
      imageReferenceUrls: new Map([[image, "https://example/image.jpg"]]),
      momentAncillaryData: new Map([[moment, {}]]),
    });
    expect(result.widgetSpecs).toHaveLength(1);
    const [spec] = result.widgetSpecs;
    expect([spec.sourceUrl, spec.isImage, spec.scaleX, spec.scaleY]).toEqual(["https://example/image.jpg", true, 1, 1]);
  });

  it("keeps an image moment without video data", async () => {
    const [a] = assocs();
    const result = await createWidgetSpecs({
      annosaurus: new FakeAnnosaurus(),
      associationGroups: groups([a]),
      momentVideoData: new Map(),
      momentProxyData: new Map(),
      momentTimestamps: new Map([[moment, now]]),
      imageReferenceUrls: new Map([[image, "https://example/still.jpg"]]),
      momentAncillaryData: new Map(),
    });
    expect(result.widgetSpecs.map((s) => s.sourceUrl)).toEqual(["https://example/still.jpg"]);
  });

  it("skips a video frame with no proxy, with the reason", async () => {
    const box = new BoundingBoxAssociation(uuid(7), { x: 0, y: 0, width: 1, height: 1 }, observation(), "self");
    const result = await createWidgetSpecs({
      annosaurus: new FakeAnnosaurus(),
      associationGroups: new Map([[`${moment}|`, { momentUuid: moment, imageReferenceUuid: null, associations: [box] }]]),
      momentVideoData: new Map([[moment, { video_uri: "urn:master" }]]),
      momentProxyData: new Map([[moment, null]]),
      momentTimestamps: new Map([[moment, now]]),
      imageReferenceUrls: new Map(),
      momentAncillaryData: new Map(),
    });
    expect(result.widgetSpecs).toEqual([]);
    expect(result.skips.map((s) => [s.reason, s.stage, s.associationUuid])).toEqual([
      ["No web video (proxy) for this moment", "frame", uuid(7)],
    ]);
  });
});

describe("BoundingBoxAssociation", () => {
  const make = () => new BoundingBoxAssociation(uuid(3), { x: 1, y: 2, width: 3, height: 4, verifier: "v" }, observation(), "self");

  it("validates box data", () => {
    const obs = observation();
    expect(() => new BoundingBoxAssociation(uuid(3), { x: 1, y: 2, width: 3 }, obs, "self")).toThrow(BoxDataError);
    expect(() => new BoundingBoxAssociation(uuid(3), { x: 1.5, y: 2, width: 3, height: 4 }, obs, "self")).toThrow(BoxDataError);
    expect(() => new BoundingBoxAssociation(uuid(3), { x: -1, y: 2, width: 3, height: 4 }, obs, "self")).toThrow(BoxDataError);
    expect(() => new BoundingBoxAssociation(uuid(3), { x: 1, y: 2, width: 0, height: 4 }, obs, "self")).toThrow(BoxDataError);
  });

  it("tracks edits with dirty flags", () => {
    const a = make();
    expect(a.dirty).toBe(false);
    a.verify("v");
    a.setConcept("Aegina", "self");
    expect(a.dirty).toBe(false);
    a.setConcept("Nanomia", null);
    expect([a.dirtyConcept, a.dirtyPart, a.dirtyBox]).toEqual([true, false, false]);
    a.markForTraining();
    expect(a.isTraining).toBe(true);
    expect(a.dirtyBox).toBe(true);
    expect(a.textLabel).toBe("Nanomia");
    a.setConcept(null, "tentacle");
    expect(a.textLabel).toBe("Nanomia tentacle");
  });

  it("rolls back what was not saved", () => {
    const a = make();
    const before = a.snapshot();
    a.setConcept("Nanomia", "tentacle");
    a.unverify();
    a.markSaved("concept");
    a.revertUnpushed(before);
    expect([a.concept, a.part, a.verifier, a.dirty]).toEqual(["Nanomia", "self", "v", false]);
  });

  it("loads the server's state and applies a target state", () => {
    const a = make();
    a.setConcept("Nanomia", null);
    a.loadRemote("Aegina", "self", { x: 0, y: 0, width: 9, height: 9 }, "kim", "2024-01-01T00:00:00Z");
    expect([a.concept, a.observation.observer, a.width, a.dirty]).toEqual(["Aegina", "kim", 9, false]);
    a.applyState("Aegina", "self", { x: 0, y: 0, width: 9, height: 9 });
    expect(a.dirty).toBe(false);
    a.applyState("Aegina", "self", { x: 1, y: 0, width: 9, height: 9 });
    expect(a.dirtyBox).toBe(true);
    expect(JSON.parse(a.linkValue())).toEqual({ x: 1, y: 0, width: 9, height: 9 });
  });

  it("hands out copies of its data", () => {
    const a = make();
    a.markForTraining();
    (a.data.tags as string[]).push("other");
    expect(a.tags).toEqual(["training"]);
  });
});

describe("ResultRegistry", () => {
  const record = (n: number, generation: number, source = new FrameSource("u", null)) =>
    new LocalizationRecord({
      association: new BoundingBoxAssociation(uuid(n), { x: 0, y: 0, width: 1, height: 1 }, observation(), "self"),
      source,
      isImage: true,
      generation,
    });

  it("keeps only recent result sets and their sources", () => {
    const registry = new ResultRegistry(2);
    const g1 = registry.beginQuery();
    registry.add(record(1, g1, new FrameSource("one", null)));
    const g2 = registry.beginQuery();
    registry.add(record(2, g2));
    expect(registry.size).toBe(2);
    registry.beginQuery();
    expect(registry.size).toBe(1);
    expect(registry.record(uuid(1))).toBeNull();
    expect(registry.source(new FrameSource("one", null).id)).toBeNull();
    expect(registry.source(new FrameSource("u", null).id)).not.toBeNull();
  });

  it("resolves by observation and source, and skips deleted boxes", () => {
    const registry = new ResultRegistry();
    const g = registry.beginQuery();
    const a = record(1, g);
    registry.add(a);
    registry.add(record(2, g));
    expect(registry.onObservation(uuid(1))).toHaveLength(2);
    expect(registry.onSource(a.source.id)).toHaveLength(2);
    a.association.deleted = true;
    const { found, missing } = registry.records([uuid(1), uuid(2), uuid(9), uuid(2).toUpperCase()]);
    expect(found.map((r) => r.association.uuid)).toEqual([uuid(2)]);
    expect(missing).toEqual([uuid(1), uuid(9)]);
    registry.discard(uuid(1));
    registry.discard(uuid(2));
    expect(registry.source(a.source.id)).toBeNull();
  });

  it("remembers repairable boxes for the recent result sets", () => {
    const registry = new ResultRegistry(1);
    registry.beginQuery();
    registry.allowRepair(uuid(1), uuid(2), "{}");
    expect(registry.repairable(uuid(1))).toEqual({ observationUuid: uuid(2), linkValue: "{}" });
    registry.beginQuery();
    expect(registry.repairable(uuid(1))).toBeNull();
  });

  it("gives frames stable distinct ids", () => {
    expect(new FrameSource("u", 5).id).toBe(new FrameSource("u", 5, 2, 2).id);
    expect(new FrameSource("u", 5).id).not.toBe(new FrameSource("u", null).id);
    expect(new FrameSource("u", 5).id).toMatch(/^[0-9a-f]{28}$/);
  });
});
