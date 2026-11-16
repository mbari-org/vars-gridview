// Ports tests/test_annotation_service.py and tests/test_annotation_operations.py.

import { describe, expect, it } from "vitest";
import { AnnotationService } from "../annotations";
import { BoxDataError } from "../association";
import { KnowledgeBaseService } from "../knowledgeBase";
import { AnnotationOperations, UnknownConceptError } from "../operations";
import { pyJsonDumps } from "../pyjson";
import { A, B, FakeAnnosaurus, FakeKnowledgeBase, FakeVampireSquid, makeAssociation } from "./fakes";

const OBS = "00000000-0000-0000-0000-0000000000f1";

function ops(annosaurus: FakeAnnosaurus, aliases: Record<string, string> = {}) {
  const kb = new KnowledgeBaseService({ kb: new FakeKnowledgeBase(undefined, aliases), vampireSquid: new FakeVampireSquid() });
  return new AnnotationOperations(new AnnotationService(annosaurus, "me"), kb);
}

const kinds = (annosaurus: FakeAnnosaurus) => annosaurus.writes.map((w) => w[0]);

describe("AnnotationService.pushChanges", () => {
  it("updates only what is dirty, keeping the observation time", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    a.setConcept("Nanomia", "tentacle");
    a.updateData({ x: 1 });

    await new AnnotationService(annosaurus, "default").pushChanges(a);

    expect(annosaurus.writes.filter((w) => w[0] === "update_observation")).toEqual([
      [
        "update_observation",
        a.observation.uuid,
        { concept: "Nanomia", observer: "default", observation_timestamp: "2024-01-01T00:00:00Z" },
      ],
    ]);
    expect(kinds(annosaurus).filter((k) => k === "update_association")).toHaveLength(2);
    expect([a.dirtyConcept, a.dirtyPart, a.dirtyBox]).toEqual([false, false, false]);
  });

  it("skips a deleted association", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    a.updateData({ x: 1 });
    a.deleted = true;

    await new AnnotationService(annosaurus, "default").pushChanges(a);

    expect(annosaurus.writes).toEqual([]);
  });

  it("records the observer override", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    a.setConcept("Nanomia", null);

    await new AnnotationService(annosaurus, "default").pushChanges(a, "override-user");

    const [, , data] = annosaurus.writes.find((w) => w[0] === "update_observation")!;
    expect(data).toMatchObject({ observer: "override-user" });
    expect(a.observation.observer).toBe("override-user");
  });

  it("writes only the link value for a box change, as Python JSON", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    a.updateData({ x: 1 });

    await new AnnotationService(annosaurus, "default").pushChanges(a);

    expect(annosaurus.writes).toEqual([["update_association", A, { link_value: pyJsonDumps(a.data) }]]);
    expect(pyJsonDumps(a.data)).toBe('{"x": 1, "y": 20, "width": 30, "height": 40}');
  });

  it("keeps a box dirty when its update fails", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    annosaurus.fail.add(A);
    a.updateData({ x: 1 });

    await expect(new AnnotationService(annosaurus, "default").pushChanges(a)).rejects.toThrow();

    expect(a.dirtyBox).toBe(true);
  });

  it("sends the known observation time without fetching it", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    a.observation.observationTimestamp = "2019-01-01T00:00:00Z";
    a.setConcept("Nanomia", null);

    await new AnnotationService(annosaurus, "default").pushChanges(a);

    const [, , data] = annosaurus.writes[0];
    expect(data).toMatchObject({ observation_timestamp: "2019-01-01T00:00:00Z" });
    expect(a.observation.observer).toBe("default");
  });

  it("lists an observation's bounding boxes only", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    annosaurus.link(a.observation.uuid, "comment", "hello");

    const uuids = await new AnnotationService(annosaurus, "default").getObservationBoundingBoxAssociationUuids(a.observation.uuid);

    expect(uuids).toEqual(new Set([A]));
  });
});

describe("AnnotationOperations", () => {
  it("labels, verifies and pushes each box", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A), makeAssociation(B)];
    annosaurus.track(a, b);

    const result = await ops(annosaurus).label([a, b], "Nanomia", "tentacle");

    expect(result.failures.size).toBe(0);
    expect([a.concept, b.concept]).toEqual(["Nanomia", "Nanomia"]);
    expect([a.part, b.part]).toEqual(["tentacle", "tentacle"]);
    expect(a.verifier).toBe("me");
    expect(annosaurus.writes).toContainEqual([
      "update_observation",
      a.observation.uuid,
      { concept: "Nanomia", observer: "me", observation_timestamp: "2024-01-01T00:00:00Z" },
    ]);
  });

  it("rolls back only the box whose push failed", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A), makeAssociation(B)];
    annosaurus.track(a, b);
    annosaurus.fail.add(B);

    const result = await ops(annosaurus).setVerified([a, b], true);

    expect(result.succeeded.map((x) => x.uuid)).toEqual([A]);
    expect(result.failures.has(B)).toBe(true);
    expect(a.verified).toBe(true);
    expect(b.verified).toBe(false);
  });

  it("resolves an alias and rejects an unknown concept", async () => {
    const o = ops(new FakeAnnosaurus(), { "siphonophore jelly": "Nanomia" });

    expect(await o.canonicalConcept("siphonophore jelly")).toBe("Nanomia");
    await expect(o.canonicalConcept("not a thing")).rejects.toBeInstanceOf(UnknownConceptError);
  });

  it("validates a box before touching anything", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);

    await expect(ops(annosaurus).updateBox(a, { x: 0, y: 0, width: 0, height: 5 })).rejects.toBeInstanceOf(BoxDataError);

    expect(annosaurus.writes).toEqual([]);
    expect(a.width).toBe(30);
  });

  it("restores the original box when a move fails", async () => {
    const annosaurus = new FakeAnnosaurus();
    annosaurus.fail.add(A);
    const a = makeAssociation(A);
    annosaurus.track(a);

    const result = await ops(annosaurus).updateBox(a, { x: 1, y: 2, width: 3, height: 4 });

    expect(result.failures.has(A)).toBe(true);
    expect(a.box).toEqual([10, 20, 40, 60]);
  });

  it("verifies and trains in one push", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);

    await ops(annosaurus).verifyAndTrain([a]);

    expect(a.verified && a.isTraining).toBe(true);
    expect(kinds(annosaurus)).toEqual(["update_association"]);
  });

  it("plans deletes: finds observations left empty", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A, { observation: OBS });
    const b = makeAssociation(B, { observation: "00000000-0000-0000-0000-0000000000f2" });
    const other = makeAssociation("00000000-0000-0000-0000-0000000000ff", { observation: "00000000-0000-0000-0000-0000000000f2" });
    annosaurus.track(a, b, other);

    expect(await ops(annosaurus).planDelete([a, b])).toEqual(new Set([OBS]));
  });

  it("deletes a dangling observation once", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A, { observation: OBS }), makeAssociation(B, { observation: OBS })];
    annosaurus.track(a, b);

    const result = await ops(annosaurus).delete([a, b], true);

    expect(result.succeeded).toHaveLength(2);
    expect(annosaurus.writes).toEqual([["delete_observation", OBS, null]]);
  });

  it("keeps the observation time on relabel", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);

    await ops(annosaurus).label([a], "Nanomia", null);

    const observation = annosaurus.observations.get(a.observation.uuid)!;
    expect(observation.observation_timestamp).toBe("2024-01-01T00:00:00Z");
    expect(observation.concept).toBe("Nanomia");
  });

  it("records steps that undo and redo", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);
    const o = ops(annosaurus);

    const done = await o.label([a], "Nanomia", "tentacle");
    const [step] = done.steps;
    expect([step.before.concept, step.after.concept]).toEqual(["Aegina", "Nanomia"]);

    const undone = await o.revert(done.steps);
    expect(undone.failures.size).toBe(0);
    expect(annosaurus.conceptOf(A)).toBe("Aegina");
    expect(annosaurus.observations.get(a.observation.uuid)!.observer).toBe("someone");
    expect("verifier" in annosaurus.box(A)).toBe(false);

    await o.reapply(done.steps);
    expect(annosaurus.conceptOf(A)).toBe("Nanomia");
    expect(annosaurus.box(A).verifier).toBe("me");
  });

  it("records no steps for edits that change nothing", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    a.verify("me");
    annosaurus.track(a);

    const result = await ops(annosaurus).setVerified([a], true);

    expect(result.succeeded).toEqual([a]);
    expect(result.steps).toEqual([]);
  });

  it("skips boxes someone else changed on undo", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    const b = makeAssociation(B, { observation: "00000000-0000-0000-0000-0000000000b2" });
    annosaurus.track(a, b);
    const o = ops(annosaurus);
    const done = await o.setTraining([a, b], true);
    await annosaurus.updateAssociation(A, { link_value: '{"x": 1, "y": 1, "width": 5, "height": 5}' });

    const undone = await o.revert(done.steps);

    expect(undone.failures).toEqual(new Map([[A, "Changed by someone else since"]]));
    expect(annosaurus.box(A).x).toBe(1);
    expect(annosaurus.box(B).tags ?? []).toEqual([]);
  });

  it("deletes in one request and undeletes the box", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A, { observation: OBS }), makeAssociation(B, { observation: OBS })];
    annosaurus.track(a, b);
    const o = ops(annosaurus);

    const deleted = await o.delete([a]);

    expect(kinds(annosaurus)).toEqual(["delete_association"]);
    expect(annosaurus.associations.has(A)).toBe(false);

    const restored = await o.undelete(deleted.deletion!);

    const fresh = restored.restored.get(A)!;
    expect(annosaurus.associations.has(fresh.uuid)).toBe(true);
    expect(annosaurus.box(fresh.uuid)).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(fresh.observation.uuid).toBe(OBS);
  });

  it("undeletes a whole observation as it was", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A, { observation: OBS });
    const neighbor = makeAssociation(B, { observation: "00000000-0000-0000-0000-0000000000f2" });
    annosaurus.track(a, neighbor); // the moment holds another observation too
    annosaurus.observations.get(OBS)!.observation_timestamp = "2023-03-03T03:03:03Z";
    const o = ops(annosaurus);

    const deleted = await o.delete([a], true);
    expect(annosaurus.observations.has(OBS)).toBe(false);

    const restored = await o.undelete(deleted.deletion!);

    // Annosaurus assigns new UUIDs; everything else comes back.
    expect(restored.failures.size).toBe(0);
    const fresh = restored.restored.get(A)!;
    const observation = annosaurus.observations.get(fresh.observation.uuid)!;
    expect(observation.observation_timestamp).toBe("2023-03-03T03:03:03Z");
    expect(observation.concept).toBe("Aegina");
    expect(annosaurus.box(fresh.uuid)).toEqual({ x: 10, y: 20, width: 30, height: 40 });
  });

  it("brings back a moment's ancillary data when the moment went with it", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A, { observation: OBS });
    annosaurus.track(a);
    annosaurus.moments.get(a.observation.imagedMomentUuid)!.image_reference_uuid = null;
    const o = ops(annosaurus);
    const deleted = await o.delete([a], true);
    const gone = deleted.deletion!.observations.get(OBS)!;
    gone.imagedMoment.ancillary_data = { depth_meters: 100 };

    const sent: Record<string, unknown>[] = [];
    const create = annosaurus.createAnnotations.bind(annosaurus);
    annosaurus.createAnnotations = async (annotations) => (sent.push(...annotations), create(annotations));
    await o.undelete(deleted.deletion!);

    expect(sent[0].ancillary_data).toEqual({ depth_meters: 100 });
    expect(sent[0]).not.toHaveProperty("uuid");
  });

  it("fails every box of a failed bulk delete", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A), makeAssociation(B)];
    annosaurus.track(a, b);
    annosaurus.fail.add(B);

    const result = await ops(annosaurus).delete([a, b]);

    expect(new Set(result.failures.keys())).toEqual(new Set([A, B]));
    expect(annosaurus.associations.has(A)).toBe(true);
    expect(a.deleted).toBe(false);
  });

  it("finds a created box among the moment's other observations", async () => {
    const annosaurus = new FakeAnnosaurus();
    const a = makeAssociation(A);
    annosaurus.track(a);

    const created = await ops(annosaurus).create({
      imagedMomentUuid: a.observation.imagedMomentUuid,
      concept: "Nanomia",
      box: { x: 1, y: 2, width: 3, height: 4 },
    });

    expect(annosaurus.associations.has(created.uuid)).toBe(true);
    expect([created.concept, created.verifier]).toEqual(["Nanomia", "me"]);
    expect(annosaurus.conceptOf(created.uuid)).toBe("Nanomia");
    expect(created.observation.uuid).toBe(annosaurus.associations.get(created.uuid)!.observation_uuid);
  });

  it("marks boxes deleted elsewhere on refresh", async () => {
    const annosaurus = new FakeAnnosaurus();
    const [a, b] = [makeAssociation(A), makeAssociation(B)];
    annosaurus.track(a, b);
    annosaurus.remove(A);

    const failures = await ops(annosaurus).refresh([a, b]);

    expect(failures).toEqual(new Map([[A, "Deleted by someone else"]]));
    expect(a.deleted).toBe(true);
  });
});
