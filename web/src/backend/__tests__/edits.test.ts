// Ports the edit, undo/redo, identity, population, delete, repair and draw
// parts of tests/test_server.py and tests/test_curation.py.

import { describe, expect, it } from "vitest";
import type { MutationResult } from "@/api/types";
import {
  createBox,
  createProposals,
  deleteBoxes,
  deletePlan,
  historyOf,
  label,
  moveBox,
  redo,
  repairSkipped,
  setIdentity,
  setPopulation,
  training,
  undo,
  verify,
} from "../edits";
import { diveIdentities, observationInfo, sourceBoxes } from "../endpoints";
import { runQuery } from "../results";
import { BackendError, createSession, type Session } from "../session";
import { A, B, C, FakeAnnosaurus, FakeKnowledgeBase, FakeVampireSquid, fakeM3, imageRow, worldRows, type FixtureRow } from "./fakes";

type World = Session & { m3: ReturnType<typeof fakeM3>; reported: [string, string[], string][] };

/** A signed-in session on *annosaurus* (shared between users of one world). */
function signIn(annosaurus: FakeAnnosaurus, username = "kevin"): World {
  const m3 = fakeM3(annosaurus, new FakeVampireSquid(), new FakeKnowledgeBase(undefined, { jelly: "Aegina" }));
  const session = createSession(m3, undefined, username) as World;
  session.reported = [];
  session.report = (action, boxes, detail) => {
    session.reported.push([action, boxes, detail]);
  };
  return session;
}

const world = (rows: FixtureRow[] = worldRows()) => new FakeAnnosaurus(rows);
const query = (session: Session, limit = 10, offset = 0) => runQuery(session, [], limit, offset);

async function refused(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BackendError) return error.status;
    throw error;
  }
  throw new Error("not refused");
}

const byUuid = (result: MutationResult) => Object.fromEntries(result.updated.map((l) => [l.uuid, l]));

describe("edits", () => {
  it("resolves an alias and reports it", async () => {
    const session = signIn(world());
    await query(session);

    const body = await label(session, { uuids: [A, B], concept: "jelly" });

    expect(body.concept_remapped).toEqual({ requested: "jelly", canonical: "Aegina" });
    expect(new Set(body.updated.map((l) => l.verifier))).toEqual(new Set(["kevin"]));
    expect(body.identities).toEqual({});
  });

  it("rejects an unknown concept without writing", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    expect(await refused(label(session, { uuids: [A], concept: "Not a concept" }))).toBe(422);
    expect(annosaurus.writes).toEqual([]);
  });

  it("needs a concept or a part, and a known part", async () => {
    const session = signIn(world());
    await query(session);

    expect(await refused(label(session, { uuids: [A], concept: "  ", part: null }))).toBe(422);
    expect(await refused(label(session, { uuids: [A], part: "fin" }))).toBe(422);
    expect(await refused(verify(session, { uuids: [], verified: true }))).toBe(422);
  });

  it("reports a failed edit and rolls it back", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);
    annosaurus.fail.add(B);

    const body = await verify(session, { uuids: [A, B], verified: true });

    expect(body.failures.map((f) => f.uuid)).toEqual([B]);
    const verifiers = Object.fromEntries(body.updated.map((l) => [l.uuid, l.verifier]));
    expect(verifiers).toEqual({ [A]: "kevin", [B]: null });
    expect(session.reported).toEqual([["verify", [A], ""]]);
  });

  it("validates and saves a moved box", async () => {
    const session = signIn(world());
    await query(session);

    expect(await refused(moveBox(session, A, { x: 0, y: 0, width: 0, height: 4 }))).toBe(422);
    const good = await moveBox(session, A, { x: 1, y: 2, width: 3, height: 4 });

    expect(good.updated[0].box).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(session.reported).toEqual([["move", [A], ""]]);
  });

  it("forgets a deleted localization", async () => {
    const session = signIn(world());
    await query(session);

    const plan = await deletePlan(session, { uuids: [A] });
    const deleted = await deleteBoxes(session, { uuids: [A] });
    const again = await verify(session, { uuids: [A], verified: true });

    expect(plan).toEqual({ dangling_observations: 1 });
    expect(deleted.deleted).toEqual([A]);
    expect(again.failures[0].error).toMatch(/^Not loaded/);
    expect(session.reported).toEqual([["delete", [A], ""]]);
  });

  it("does not undo another user's change", async () => {
    const annosaurus = world();
    const alice = signIn(annosaurus, "alice");
    const bob = signIn(annosaurus, "bob");
    await query(alice);
    await query(bob);

    await moveBox(alice, C, { x: 100, y: 100, width: 30, height: 40 });
    const body = await verify(bob, { uuids: [C], verified: true });

    const [loc] = body.updated;
    expect(loc.box.x).toBe(100); // Bob's verify kept Alice's move
    expect(loc.verifier).toBe("bob");
    expect(annosaurus.box(C).x).toBe(100);
  });

  it("reports and drops a box deleted elsewhere", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);
    await annosaurus.deleteAssociations([A]);

    const body = await verify(session, { uuids: [A, B], verified: true });

    expect(body.deleted).toEqual([A]);
    expect(body.failures[0].error).toBe("Deleted by someone else");
    expect(body.updated.map((l) => l.uuid)).toEqual([B]);
    expect(session.registry.record(A)).toBeNull();
  });

  it("returns sibling boxes of the same observation", async () => {
    const shared = "00000000-0000-0000-0000-0000000000aa";
    const session = signIn(world([imageRow(A, { observation: shared }), imageRow(B, { observation: shared })]));
    await query(session);

    const body = await label(session, { uuids: [A], concept: "Nanomia" });

    expect(Object.fromEntries(body.updated.map((l) => [l.uuid, l.concept]))).toEqual({ [A]: "Nanomia", [B]: "Nanomia" });
  });

  it("relabels across pages", async () => {
    const shared = "00000000-0000-0000-0000-0000000000aa";
    const annosaurus = world([imageRow(A, { observation: shared }), imageRow(B, { observation: shared })]);
    const session = signIn(annosaurus);
    await query(session, 1);
    await query(session, 1, 1);

    await label(session, { uuids: [A], concept: "Nanomia" });
    await label(session, { uuids: [B], concept: "Aegina" });

    expect(annosaurus.conceptOf(A)).toBe("Aegina");
  });

  it("makes every box on a frame editable", async () => {
    const session = signIn(world());
    const [a] = (await query(session, 1)).localizations;

    await sourceBoxes(session, a.source_id);
    const verified = await verify(session, { uuids: [B], verified: true });

    expect(verified.failures).toEqual([]);
  });
});

describe("undo and redo", () => {
  it("undoes and redoes a label", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    const done = await label(session, { uuids: [A], concept: "Nanomia" });
    expect(done.change).toBeTruthy();

    const undone = await undo(session, done.change!);
    expect(annosaurus.conceptOf(A)).toBe("Aegina");
    const loc = byUuid(undone)[A];
    expect([loc.concept, loc.verifier]).toEqual(["Aegina", null]);
    expect(undone.change).toBe(done.change);

    await redo(session, done.change!);
    expect(annosaurus.conceptOf(A)).toBe("Nanomia");
    expect(session.reported.map(([action, , detail]) => [action, detail])).toEqual([
      ["label", "Nanomia"],
      ["undo", "edit"],
      ["redo", "edit"],
    ]);
  });

  it("refuses undoing twice, and unknown changes", async () => {
    const session = signIn(world());
    await query(session);
    const done = await verify(session, { uuids: [A], verified: true });

    await undo(session, done.change!);

    expect(await refused(undo(session, done.change!))).toBe(409);
    expect(await refused(redo(session, "nope"))).toBe(404);
    await redo(session, done.change!);
    expect(await refused(redo(session, done.change!))).toBe(409);
  });

  it("gives edits that change nothing no change id", async () => {
    const session = signIn(world());
    await query(session);

    const body = await verify(session, { uuids: [A], verified: false });

    expect(body.change).toBeNull();
    expect(historyOf(session).size).toBe(0);
    expect(session.reported).toEqual([]);
  });

  it("keeps changes private to their session", async () => {
    const annosaurus = world();
    const mine = signIn(annosaurus);
    const theirs = signIn(annosaurus, "bob");
    await query(mine);
    const done = await verify(mine, { uuids: [A], verified: true });

    expect(await refused(undo(theirs, done.change!))).toBe(404);
  });

  it("brings a deleted box back on undo and deletes it again on redo", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    const done = await deleteBoxes(session, { uuids: [A] });
    expect(done.deleted).toEqual([A]);

    const undone = await undo(session, done.change!);
    const [restored] = undone.restored;
    expect(restored.previous_uuid).toBe(A);
    const fresh = restored.localization.uuid;
    expect(restored.localization.source_id).toBeTruthy();
    expect(annosaurus.box(fresh).x).toBe(10);

    // The restored box is editable like any loaded one.
    expect((await verify(session, { uuids: [fresh], verified: true })).failures).toEqual([]);

    const redone = await redo(session, done.change!);
    expect(redone.deleted).toEqual([fresh]);
    expect(annosaurus.associations.has(fresh)).toBe(false);
  });

  it("brings a whole deleted observation back", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    const done = await deleteBoxes(session, { uuids: [C], delete_dangling_observations: true });
    expect(annosaurus.writes.at(-1)![0]).toBe("delete_observation");

    const undone = await undo(session, done.change!);

    const [back] = undone.restored;
    expect(back.previous_uuid).toBe(C);
    expect(back.localization.concept).toBe("Aegina");
    expect(annosaurus.associations.has(back.localization.uuid)).toBe(true);
    expect(session.reported.at(-1)).toEqual(["undo", [back.localization.uuid], "delete"]);
  });

  it("turns a drawn box into a new observation, and undoes it", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    const [a] = (await query(session, 1)).localizations;

    const done = await createBox(session, { source_id: a.source_id, concept: "jelly", box: { x: 1, y: 2, width: 30, height: 40 } });

    const [created] = done.created;
    expect([created.concept, created.verifier, created.observer]).toEqual(["Aegina", "kevin", "kevin"]);
    expect(created.source_id).toBe(a.source_id);
    expect(created.imaged_moment_uuid).toBe(a.imaged_moment_uuid);
    expect(created.observation_uuid).not.toBe(a.observation_uuid);
    expect(done.concept_remapped).toEqual({ requested: "jelly", canonical: "Aegina" });
    expect(annosaurus.box(created.uuid).image_reference_uuid).toBe(a.image_reference_uuid);
    expect(session.reported).toEqual([["draw", [created.uuid], "Aegina"]]);

    const undone = await undo(session, done.change!);
    expect(undone.deleted).toEqual([created.uuid]);
    expect(annosaurus.observations.has(created.observation_uuid)).toBe(false);

    // Annosaurus gives recreated records new UUIDs.
    const redone = await redo(session, done.change!);
    const [back] = redone.restored;
    expect(back.previous_uuid).toBe(created.uuid);
    expect(back.localization.box).toEqual(created.box);
    expect(annosaurus.associations.has(back.localization.uuid)).toBe(true);
  });

  it("needs a known concept and frame to draw", async () => {
    const session = signIn(world());
    const [a] = (await query(session, 1)).localizations;
    const box = { x: 0, y: 0, width: 5, height: 5 };

    expect(await refused(createBox(session, { source_id: a.source_id, concept: "nope", box }))).toBe(422);
    expect(await refused(createBox(session, { source_id: "nope", concept: "Aegina", box }))).toBe(404);
    expect(await refused(createBox(session, { source_id: a.source_id, concept: "Aegina", part: "fin", box }))).toBe(422);
  });

  it("saves accepted proposals unverified, with their generator, as one undoable change", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    const [a] = (await query(session, 1)).localizations;

    const done = await createProposals(session, {
      source_id: a.source_id,
      generator: "mbari-1m",
      boxes: [
        { box: { x: 10, y: 20, width: 30, height: 40 }, concept: "jelly", confidence: 0.812345 },
        { box: { x: 100, y: 120, width: 50, height: 60 }, concept: "Aegina", confidence: 0.3 },
        { box: { x: 200, y: 220, width: 20, height: 20 }, concept: "Aegina", confidence: 0.2 },
      ],
    });

    // Same label, observer and moment: Annosaurus keeps all three only
    // if their observation timestamps differ.
    expect(done.created).toHaveLength(3);
    expect(done.failures).toEqual([]);
    for (const c of done.created) {
      expect([c.concept, c.observer, c.verifier, c.imaged_moment_uuid]).toEqual(["Aegina", "kevin", null, a.imaged_moment_uuid]);
    }
    const first = annosaurus.box(done.created[0].uuid);
    expect([first.generator, first.confidence, first.x]).toEqual(["mbari-1m", 0.8123, 10]);
    expect(first.verifier).toBeUndefined();
    expect(annosaurus.box(done.created[1].uuid).x).toBe(100);
    expect(session.reported).toEqual([["propose", done.created.map((c) => c.uuid), "mbari-1m"]]);

    const undone = await undo(session, done.change!);
    expect(undone.deleted.sort()).toEqual(done.created.map((c) => c.uuid).sort());
  });

  it("needs a label on every proposal", async () => {
    const session = signIn(world());
    const [a] = (await query(session, 1)).localizations;
    const box = { x: 0, y: 0, width: 5, height: 5 };

    expect(await refused(createProposals(session, { source_id: a.source_id, generator: "g", boxes: [] }))).toBe(422);
    expect(
      await refused(createProposals(session, { source_id: a.source_id, generator: "g", boxes: [{ box, concept: "", confidence: 1 }] })),
    ).toBe(422);
    expect(
      await refused(createProposals(session, { source_id: a.source_id, generator: "g", boxes: [{ box, concept: "nope", confidence: 1 }] })),
    ).toBe(422);
  });

  it("undoes training", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    const done = await training(session, { uuids: [A, B], training: true });
    expect(annosaurus.box(A).tags).toEqual(["training"]);
    await undo(session, done.change!);

    expect(annosaurus.box(A).tags ?? []).toEqual([]);
    expect(session.reported[0]).toEqual(["train", [A, B], ""]);
  });
});

describe("skipped box repair", () => {
  it("saves safe fixes and refuses the rest", async () => {
    const bad = "00000000-0000-0000-0000-0000000000e1";
    const broken = "00000000-0000-0000-0000-0000000000e2";
    const rows = [imageRow(A), imageRow(bad, { box: { x: -4, y: 2.5, width: 20, height: 10 } }), { ...imageRow(broken), link_value: "{oops" }];
    const annosaurus = world(rows);
    const session = signIn(annosaurus);
    expect((await query(session)).skipped).toBe(2);

    const fixed = await repairSkipped(session, { uuids: [bad, broken, A] });

    expect(fixed.repaired).toEqual([bad]);
    expect(fixed.failures.map((f) => f.uuid)).toEqual([broken, A]);
    expect(fixed.failures[1].error).toBe("Not fixable here; run the query again");
    expect(annosaurus.box(bad).x).toBe(0);
    expect((await query(session)).skipped).toBe(1);
  });

  it("refuses a box changed since the query", async () => {
    const bad = "00000000-0000-0000-0000-0000000000e1";
    const annosaurus = world([imageRow(bad, { box: { x: -4, y: 2, width: 20, height: 10 } })]);
    const session = signIn(annosaurus);
    await query(session);
    await annosaurus.updateAssociation(bad, { link_value: '{"x": -1}' });

    const result = await repairSkipped(session, { uuids: [bad] });

    expect(result.repaired).toEqual([]);
    expect(result.failures[0].error).toBe("Changed by someone else since");
  });
});

describe("identity references", () => {
  it("links boxes as one individual and unlinks them", async () => {
    const annosaurus = world();
    const session = signIn(annosaurus);
    await query(session);

    const linked = await setIdentity(session, { uuids: [A, B], new: true });

    expect(new Set(Object.values(linked.identities!))).toEqual(new Set(["1"]));
    expect(session.registry.record(A)!.identity).toBe("1");
    let dive = await diveIdentities(session, "Doc Ricketts 1234");
    expect(dive.next).toBe(2);
    expect(dive.numbers).toEqual([{ value: "1", concepts: { Aegina: 2 } }]);
    expect(session.reported).toEqual([["identity", [A, B], "#1"]]);

    // A third sighting joins the same individual.
    const joined = await setIdentity(session, { uuids: [C], value: "1" });
    expect(Object.values(joined.identities!)).toEqual(["1"]);
    const info = await observationInfo(session, C);
    expect(info.associations.map((a) => [a.link_name, a.link_value])).toEqual([["identity-reference", "1"]]);
    expect(info.boxes).toBe(1);

    // Undo takes C back out; redo puts it back.
    await undo(session, joined.change!);
    expect((await observationInfo(session, C)).associations).toEqual([]);
    expect(session.reported.at(-1)).toEqual(["undo", [C], "identity"]);
    await redo(session, joined.change!);
    dive = await diveIdentities(session, "Doc Ricketts 1234");
    expect(dive.numbers[0].concepts).toEqual({ Aegina: 3 });

    // Changing a number updates the association rather than adding one.
    await setIdentity(session, { uuids: [A], value: "5" });
    const refs = (await observationInfo(session, A)).associations.filter((a) => a.link_name === "identity-reference");
    expect(refs.map((r) => r.link_value)).toEqual(["5"]);

    // Unlinking removes it.
    const unlinked = await setIdentity(session, { uuids: [A], value: null });
    expect(Object.values(unlinked.identities!)).toEqual([null]);
    expect(session.reported.at(-1)).toEqual(["identity", [A], "unlinked"]);
  });

  it("keeps identity numbers within one dive", async () => {
    const other = { ...imageRow(C, { moment: "00000000-0000-0000-0000-0000000000c2", imageReference: "00000000-0000-0000-0000-0000000000d2" }), video_sequence_name: "Ventana 9999" };
    const session = signIn(world([imageRow(A), other]));
    await query(session);

    expect(await refused(setIdentity(session, { uuids: [A, C], new: true }))).toBe(422);
    expect(await refused(setIdentity(session, { uuids: ["00000000-0000-0000-0000-000000000099"], value: "1" }))).toBe(404);
  });
});

describe("population", () => {
  const populations = async (session: Session) =>
    Object.fromEntries((await query(session)).localizations.map((l) => [l.uuid, l.population]));

  it("marks a crowd box and undoes", async () => {
    const session = signIn(world());
    expect(new Set(Object.values(await populations(session)))).toEqual(new Set([null]));

    const done = await setPopulation(session, { uuids: [A], value: "999" });

    expect(Object.values(done.populations!)).toEqual(["999"]);
    expect(session.registry.record(A)!.population).toBe("999");
    expect((await populations(session))[A]).toBe("999");
    expect((await populations(session))[B]).toBeNull(); // its own observation
    expect(session.reported).toEqual([["group", [A], "999"]]);
    // A count replaces "a bunch" rather than adding a second association.
    await setPopulation(session, { uuids: [A], value: "12" });
    expect((await populations(session))[A]).toBe("12");

    const undone = await undo(session, done.change!);
    expect(Object.values(undone.populations!)).toEqual([null]);
    expect((await populations(session))[A]).toBeNull();
    expect(session.reported.at(-1)).toEqual(["undo", [A], "group"]);
  });

  it("keeps identity and group apart on undo", async () => {
    const session = signIn(world());
    await query(session);
    const linked = await setIdentity(session, { uuids: [A], value: "7" });
    await setPopulation(session, { uuids: [A], value: "999" });

    let page = Object.fromEntries((await query(session)).localizations.map((l) => [l.uuid, l]));
    expect([page[A].identity, page[A].population]).toEqual(["7", "999"]);
    expect([page[B].identity, page[B].population]).toEqual([null, null]);

    await undo(session, linked.change!);
    page = Object.fromEntries((await query(session)).localizations.map((l) => [l.uuid, l]));
    expect([page[A].identity, page[A].population]).toEqual([null, "999"]);
  });

  it("takes a count only", async () => {
    const session = signIn(world());
    await query(session);

    expect(await refused(setPopulation(session, { uuids: [A], value: "lots" }))).toBe(422);
  });
});

describe("activity reporting", () => {
  it("never fails an edit", async () => {
    const session = signIn(world());
    await query(session);
    session.report = () => {
      throw new Error("log is down");
    };
    const verified = await verify(session, { uuids: [A], verified: true });
    session.report = () => Promise.reject(new Error("log is down"));
    const trained = await training(session, { uuids: [A], training: true });

    expect(verified.failures).toEqual([]);
    expect(trained.failures).toEqual([]);
  });
});
