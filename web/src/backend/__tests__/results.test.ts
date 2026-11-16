// Ports the query, frame-box and skipped-box parts of tests/test_server.py
// and tests/test_curation.py, against the in-memory M3.

import { describe, expect, it } from "vitest";
import {
  boxesOnFrames,
  diveIdentities,
  kbConcepts,
  kbDescendants,
  kbParts,
  observationInfo,
  sourceBoxes,
  users,
  videoSequences,
} from "../endpoints";
import { IDENTITY_LINK, MANY, POPULATION_LINK } from "../links";
import { loadBoxes, runQuery, runVectorQuery, type Keep } from "../results";
import { BackendError, createSession, type Session } from "../session";
import { A, B, C, FakeAnnosaurus, FakeVampireSquid, fakeM3, imageRow, worldRows, type FixtureRow } from "./fakes";

function world(rows: FixtureRow[] = worldRows(), sequences: Record<string, unknown>[] = []): Session & {
  m3: ReturnType<typeof fakeM3>;
} {
  return createSession(fakeM3(new FakeAnnosaurus(rows), new FakeVampireSquid(sequences))) as Session & {
    m3: ReturnType<typeof fakeM3>;
  };
}

const uuids = (locs: { uuid: string }[]) => locs.map((l) => l.uuid);

describe("runQuery", () => {
  it("returns localizations grouped by source", async () => {
    const session = world();
    const page = await runQuery(session, [], 10, 0);

    expect(page.total).toBe(3);
    expect(uuids(page.localizations)).toEqual([A, B, C]);
    const [a, b, c] = page.localizations;
    expect(a.source_id).toBe(b.source_id);
    expect(a.source_id).not.toBe(c.source_id);
    expect(a.source_kind).toBe("image");
    expect(a.box).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(a.ancillary.depth_meters).toBe(812.5);
    expect(a.media_url).toBe("https://images.example/00000000-0000-0000-0000-0000000000d1.png");
    expect(a.recorded_timestamp).toBe("2024-01-01T00:00:05Z");
    expect(a.image_reference_uuid).toBe("00000000-0000-0000-0000-0000000000d1");
    expect(a.extra).toEqual({});
    expect(a.video_sequence_name).toBe("Doc Ricketts 1234");
    expect(a.elapsed_time_millis).toBeNull();
    expect(a.scale).toEqual([1, 1]);
    expect(a.score).toBeNull();
    expect(page.skipped).toBe(0);
    expect(page.covered).toBe(0);
  });

  it("serves a box on a master video from the proxy, scaled", async () => {
    const row = imageRow(A, { box: { x: 400, y: 200, width: 120, height: 100 } });
    Object.assign(row, { image_reference_uuid: "", image_url: "", video_uri: "urn:master:1" });
    row.link_value = '{"x": 400, "y": 200, "width": 120, "height": 100}';
    const sequence = {
      name: "Doc Ricketts 1234",
      videos: [
        {
          start_timestamp: "2024-01-01T00:00:00Z",
          duration_millis: 60_000,
          video_references: [{ container: "video/mp4", uri: "https://videos.example/proxy.mp4", width: 960, height: 540 }],
        },
      ],
    };
    const session = world([row], [sequence]);

    const [loc] = (await runQuery(session, [], 10, 0)).localizations;

    expect(loc.source_kind).toBe("video");
    expect(loc.scale).toEqual([2, 2]);
    expect(loc.media_url).toBe("https://videos.example/proxy.mp4");
    const source = session.registry.source(loc.source_id)!;
    expect([source.url, source.elapsedTimeMillis]).toEqual(["https://videos.example/proxy.mp4", 5000]);
    // The sequence is cached for the next query.
    await runQuery(session, [], 10, 0);
    expect(session.m3.vampireSquid.requested).toEqual(["Doc Ricketts 1234"]);
  });

  it("backs up by boxes that left the results when paging forward", async () => {
    const rows = [1, 2, 3, 4, 5, 6].map((i) => imageRow(`00000000-0000-0000-0000-${i.toString(16).padStart(12, "0")}`));
    const session = world(rows);
    await runQuery(session, [], 3, 0); // rows 1-3; total 6
    session.m3.annosaurus.remove(String(rows[0].association_uuid), String(rows[1].association_uuid));

    const page = await runQuery(session, [], 3, 3, { previousTotal: 6 });

    expect(page.offset).toBe(1);
    expect(page.localizations.map((l) => l.uuid.slice(-1))).toEqual(["4", "5", "6"]);
  });

  it("keeps only recent queries in the registry", async () => {
    const session = world();
    for (let i = 0; i < 5; i++) await runQuery(session, [], 10, 0);
    expect(session.registry.size).toBe(3);
  });

  it("applies the constraints", async () => {
    const session = world();
    const page = await runQuery(session, [{ column: "observation_uuid", in: [`b5e${C.slice(3)}`] }], 10, 0);
    expect(uuids(page.localizations)).toEqual([C]);
    expect(page.total).toBe(1);
  });

  it("lists skipped boxes with reasons and safe fixes", async () => {
    const bad = "00000000-0000-0000-0000-0000000000e1";
    const broken = "00000000-0000-0000-0000-0000000000e2";
    const rows = [imageRow(A), imageRow(A)]; // one box, two rows: not a skip
    rows.push(imageRow(bad, { box: { x: -4, y: 2.5, width: 20, height: 10 } }));
    rows.push({ ...imageRow(broken), link_value: "{oops" });
    const session = world(rows);

    const page = await runQuery(session, [], 10, 0);

    expect(page.skipped).toBe(2);
    const byUuid = Object.fromEntries(page.skipped_boxes.map((s) => [s.association_uuid, s]));
    expect(byUuid[bad].reason).toBe("Bad box data");
    expect(byUuid[bad].stage).toBe("box");
    expect(byUuid[bad].concept).toBe("Aegina");
    expect(byUuid[bad].recorded_timestamp).toBe("2024-01-01T00:00:05Z");
    expect(byUuid[bad].repair).toEqual({ x: 0, y: 2, width: 16, height: 10 });
    expect(byUuid[broken].repair).toBeNull();
    expect(session.registry.repairable(bad)).toEqual({
      observationUuid: `b5e${bad.slice(3)}`,
      linkValue: String(rows[2].link_value),
    });
    expect(session.registry.repairable(broken)).toBeNull();
  });

  it("lists unreadable rows once per box, from the raw columns", async () => {
    const row = { ...imageRow(A), video_width: "wide" };
    const session = world([row, imageRow(B, { moment: "00000000-0000-0000-0000-0000000000c2" })]);
    session.m3.annosaurus.expand = (rows) => rows.flatMap((r) => [r, r]);

    const page = await runQuery(session, [], 10, 0);

    expect(uuids(page.localizations)).toEqual([B]);
    const [s] = page.skipped_boxes;
    expect(page.skipped).toBe(1);
    expect([s.reason, s.stage, s.association_uuid, s.concept, s.repair]).toEqual(["Row could not be read", "row", A, "Aegina", null]);
    expect(s.detail).toMatch(/video_width/);
    expect(s.recorded_timestamp).toBe("2024-01-01T00:00:05Z");
  });

  it("lists boxes without a frame with the reason", async () => {
    const row = { ...imageRow(A, { imageReference: "00000000-0000-0000-0000-0000000000d9" }), image_url: "" };
    const session = world([row]);

    const page = await runQuery(session, [], 10, 0);

    const [s] = page.skipped_boxes;
    expect(s.stage).toBe("frame");
    expect(s.reason).toBe("Image reference could not be loaded");
    expect(s.association_uuid).toBe(A);
    expect(session.m3.annosaurus.imageLookups).toEqual(["00000000-0000-0000-0000-0000000000d9"]);
  });

  it("leaves out what the keep filter drops and counts it as covered", async () => {
    const session = world();
    const keep: Keep = (records) => records.filter((r) => r.association.uuid === C);

    const page = await runQuery(session, [], 10, 0, { keep });

    expect(uuids(page.localizations)).toEqual([C]);
    expect(page.covered).toBe(2);
    expect(session.registry.record(A)).toBeNull();
  });

  it("carries identity and population from one lookup", async () => {
    const session = world();
    const annosaurus = session.m3.annosaurus;
    annosaurus.link(`b5e${A.slice(3)}`, IDENTITY_LINK, " 7 ");
    annosaurus.link(`b5e${A.slice(3)}`, POPULATION_LINK, MANY);
    annosaurus.downloads = [];

    const page = Object.fromEntries((await runQuery(session, [], 10, 0)).localizations.map((l) => [l.uuid, l]));

    expect([page[A].identity, page[A].population]).toEqual(["7", "999"]);
    expect([page[B].identity, page[B].population]).toEqual([null, null]);
    expect(annosaurus.downloads).toHaveLength(2);
  });
});

describe("runVectorQuery", () => {
  it("returns the hits best first, scored", async () => {
    const session = world();
    const scores = new Map([
      [B, 0.5],
      [A.toUpperCase(), 1],
    ]);

    const page = await runVectorQuery(session, [], { scores, limit: 2 });

    expect(uuids(page.localizations)).toEqual([A, B]);
    expect(page.localizations[0].score).toBe(1);
    expect([page.total, page.offset, page.limit]).toEqual([2, 0, 2]);
  });

  it("applies the constraints and the minimum score", async () => {
    const session = world();
    const scores = new Map([
      [A, 0.9],
      [B, 0.2],
      [C, 0.95],
    ]);

    const onFirstImage = { column: "image_reference_uuid", equals: "00000000-0000-0000-0000-0000000000d1" };
    const page = await runVectorQuery(session, [onFirstImage], {
      scores,
      limit: 5,
      minScore: 0.3,
    });

    expect(uuids(page.localizations)).toEqual([A]);
  });

  it("keeps boxes that span several rows", async () => {
    const session = world();
    session.m3.annosaurus.expand = (rows) => rows.flatMap((r) => [r, r]);

    const page = await runVectorQuery(session, [], { scores: new Map([[A, 1], [B, 0.9]]), limit: 2 });

    expect(new Set(uuids(page.localizations))).toEqual(new Set([A, B]));
    const request = session.m3.annosaurus.downloads[0];
    expect(request.limit).toBe(2 * 20);
  });

  it("is an empty page when nothing scores high enough", async () => {
    const session = world();
    const before = session.registry.generation;

    const page = await runVectorQuery(session, [], { scores: new Map([[A, 0.1]]), limit: 7, minScore: 0.5 });

    expect(page).toMatchObject({ total: 0, limit: 7, localizations: [], skipped: 0 });
    expect(session.registry.generation).toBe(before + 1);
  });
});

describe("frame boxes", () => {
  it("lists every box on a frame and registers them", async () => {
    const session = world();
    const [a] = (await runQuery(session, [], 1, 0)).localizations; // only A is on the page
    expect(session.registry.record(B)).toBeNull();

    const boxes = await sourceBoxes(session, a.source_id);

    expect(uuids(boxes).sort()).toEqual([A, B]);
    expect(session.registry.record(B)).not.toBeNull();
  });

  it("refuses an unknown frame", async () => {
    const session = world();
    await expect(sourceBoxes(session, "nope")).rejects.toMatchObject({ status: 404 });
    await expect(sourceBoxes(session, "nope")).rejects.toBeInstanceOf(BackendError);
  });

  it("serves several frames in one request, leaving out unknown ones", async () => {
    const session = world();
    const [a] = (await runQuery(session, [], 1, 0)).localizations;

    const frames = await boxesOnFrames(session, [a.source_id, "unknown"]);

    expect(Object.keys(frames)).toEqual([a.source_id]);
    expect(uuids(frames[a.source_id]).sort()).toEqual([A, B]);
  });

  it("loads boxes by UUID", async () => {
    const session = world();
    const boxes = await loadBoxes(session, [C, C, A]);
    expect(uuids(boxes).sort()).toEqual([A, C]);
    expect(session.registry.record(C)).not.toBeNull();
  });
});

describe("read-only endpoints", () => {
  it("serves the reference lists sorted", async () => {
    const session = world();
    expect(await kbConcepts(session)).toEqual(["Aegina", "Bathochordaeus", "Nanomia"]);
    expect(await kbParts(session)).toEqual(["self", "tentacle"]);
    expect(await users(session)).toEqual(["alice", "brian"]);
    expect(await kbDescendants(session, "Aegina")).toEqual(["Aegina", "Aegina sp. A"]);
    expect(await kbDescendants(session, "Unknown")).toEqual([]);
    expect(await videoSequences(session)).toEqual(["Doc Ricketts 1234"]);
    expect(await session.kb.getConceptName("Aegina")).toBe("Aegina");
    expect(await session.kb.getConceptName("Nope")).toBeNull();
  });

  it("describes a loaded box's observation without its boxes", async () => {
    const session = world();
    await runQuery(session, [], 10, 0);
    session.m3.annosaurus.link(`b5e${C.slice(3)}`, IDENTITY_LINK, "1");

    const info = await observationInfo(session, C);

    expect(info.uuid).toBe(`b5e${C.slice(3)}`);
    expect(info.concept).toBe("Aegina");
    expect(info.boxes).toBe(1);
    expect(info.associations.map((a) => [a.link_name, a.link_value, a.to_concept])).toEqual([[IDENTITY_LINK, "1", "self"]]);
    expect(Object.keys(info.associations[0]).sort()).toEqual(["link_name", "link_value", "mime_type", "to_concept", "uuid"]);
    await expect(observationInfo(session, "00000000-0000-0000-0000-000000000999")).rejects.toMatchObject({ status: 404 });
  });

  it("lists the identity numbers used in a dive", async () => {
    const other = imageRow("00000000-0000-0000-0000-0000000000f1", { moment: "00000000-0000-0000-0000-0000000000c3" });
    other.video_sequence_name = "Ventana 9999";
    const session = world([...worldRows(), other]);
    const annosaurus = session.m3.annosaurus;
    annosaurus.link(`b5e${A.slice(3)}`, IDENTITY_LINK, "1");
    annosaurus.link(`b5e${B.slice(3)}`, IDENTITY_LINK, "1");
    annosaurus.link(`b5e${C.slice(3)}`, IDENTITY_LINK, "10");
    annosaurus.link(`b5e${A.slice(3)}`, IDENTITY_LINK, "2"); // a second one on A is ignored
    annosaurus.link(`b5e${other.association_uuid!.toString().slice(3)}`, IDENTITY_LINK, "50");

    const dive = await diveIdentities(session, "Doc Ricketts 1234");

    expect(dive.sequence).toBe("Doc Ricketts 1234");
    expect(dive.numbers).toEqual([
      { value: "1", concepts: { Aegina: 2 } },
      { value: "10", concepts: { Aegina: 1 } },
    ]);
    expect(dive.next).toBe(11);
    expect(dive.by_observation).toEqual({ [`b5e${A.slice(3)}`]: "1", [`b5e${B.slice(3)}`]: "1", [`b5e${C.slice(3)}`]: "10" });
  });
});
