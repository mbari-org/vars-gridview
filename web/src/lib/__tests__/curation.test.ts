import { describe, expect, it } from "vitest";
import type { Localization } from "@/api/types";
import { frameStatus, trainingState } from "@/lib/coverage";
import { groupPairs, sameLabel } from "@/lib/duplicates";

function loc(uuid: string, extra: Partial<Localization> = {}): Localization {
  return {
    uuid,
    observation_uuid: `o-${uuid}`,
    imaged_moment_uuid: "m",
    image_reference_uuid: null,
    concept: "Aegina",
    part: "self",
    observer: "alice",
    group: "ROV",
    box: { x: 0, y: 0, width: 10, height: 10 },
    verifier: null,
    training: false,
    confidence: null,
    generator: null,
    extra: {},
    source_id: "s",
    source_kind: "image",
    scale: [1, 1],
    recorded_timestamp: null,
    video_sequence_name: null,
    video_reference_uuid: null,
    elapsed_time_millis: null,
    ancillary: {},
    ...extra,
  };
}

const signoff = (boxes: string[], concept = "Aegina", at = "2026-11-01T00:00:00+00:00", moment = "m") => ({
  moments: [moment],
  concept,
  username: "kevin",
  signed_at: at,
  boxes,
});

const on = (...list: ReturnType<typeof signoff>[]) => {
  const out: Record<string, Record<string, ReturnType<typeof signoff>>> = {};
  for (const s of list) (out[s.moments[0]] ??= {})[s.concept] = s;
  return out;
};

describe("frameStatus", () => {
  it("is open without a sign-off, or with no classes asked about", () => {
    expect(frameStatus([loc("a")], {}, ["Aegina"], true).state).toBe("open");
    expect(frameStatus([loc("a")], on(signoff(["a"])), [], true).state).toBe("open");
  });

  it("is done while the class's boxes are the ones signed off", () => {
    const status = frameStatus([loc("a"), loc("b")], on(signoff(["a", "b"])), ["Aegina"], true);
    expect(status.state).toBe("done");
    expect(status.classes[0]).toMatchObject({ added: 0, removed: 0, count: 2 });
    expect(status.classes[0].signoff?.username).toBe("kevin");
  });

  it("ignores boxes of other classes", () => {
    const boxes = [loc("a"), loc("n", { concept: "Nanomia" })];
    expect(frameStatus(boxes, on(signoff(["a"])), ["Aegina"], true).state).toBe("done");
  });

  it("matches concepts exactly, not through the taxonomy", () => {
    const boxes = [loc("a", { concept: "Aegina citrea" })];
    expect(frameStatus(boxes, on(signoff([])), ["Aegina"], true).state).toBe("done");
    expect(frameStatus(boxes, on(signoff([])), ["Aegina citrea"], true).state).toBe("open");
  });

  it("keeps a negative done until a box of the class appears", () => {
    const negative = on(signoff([], "Nanomia"));
    expect(frameStatus([loc("a")], negative, ["Nanomia"], false).state).toBe("done");
    const now = [loc("a"), loc("n", { concept: "Nanomia" })];
    expect(frameStatus(now, negative, ["Nanomia"], false).classes[0]).toMatchObject({ state: "changed", added: 1 });
  });

  it("is changed when a box was added, relabeled away or, for a whole frame, removed", () => {
    expect(frameStatus([loc("a"), loc("c")], on(signoff(["a"])), ["Aegina"], false).classes[0]).toMatchObject({
      state: "changed",
      added: 1,
    });
    expect(frameStatus([loc("a")], on(signoff(["a", "b"])), ["Aegina"], true).classes[0]).toMatchObject({
      state: "changed",
      removed: 1,
    });
    // Only part of the frame is loaded: a missing box may just be off the page.
    expect(frameStatus([loc("a")], on(signoff(["a", "b"])), ["Aegina"], false).state).toBe("done");
    // A loaded box relabeled to something else is known to be gone.
    const relabeled = [loc("a"), loc("b", { concept: "Nanomia" })];
    expect(frameStatus(relabeled, on(signoff(["a", "b"])), ["Aegina"], false).classes[0].removed).toBe(1);
  });

  it("is changed if any class asked about is, open if any is unchecked", () => {
    const signed = on(signoff(["a"]), signoff([], "Nanomia"));
    expect(frameStatus([loc("a")], signed, ["Aegina", "Nanomia"], true).state).toBe("done");
    expect(frameStatus([loc("a")], signed, ["Aegina", "Physonectae"], true).state).toBe("open");
    expect(frameStatus([loc("a"), loc("b")], signed, ["Aegina", "Physonectae"], true).state).toBe("changed");
  });

  it("lists sign-offs for other classes", () => {
    const signed = on(signoff(["a"]), signoff([], "Nanomia"));
    expect(frameStatus([loc("a")], signed, ["Aegina"], true).others.map((s) => s.concept)).toEqual(["Nanomia"]);
  });

  it("counts a frame spanning two moments as one", () => {
    const boxes = [loc("a"), loc("b", { imaged_moment_uuid: "m2" })];
    const both = on(signoff(["a", "b"]), signoff(["a", "b"], "Aegina", "2026-11-01T00:00:00+00:00", "m2"));
    expect(frameStatus(boxes, both, ["Aegina"], true).state).toBe("done");
  });
});

describe("trainingState", () => {
  it("tells whole frames from partly trained ones", () => {
    expect(trainingState([loc("a"), loc("b")])).toBe("none");
    expect(trainingState([loc("a", { training: true }), loc("b", { training: true })])).toBe("all");
    expect(trainingState([loc("a", { training: true }), loc("b")])).toBe("partial");
  });
});

describe("groupPairs", () => {
  const known = {
    a: loc("a"),
    b: loc("b", { verifier: "susan" }),
    c: loc("c"),
    d: loc("d", { concept: "Nanomia" }),
    e: loc("e"),
  };

  it("joins chains into groups, best copy first, in page order", () => {
    const groups = groupPairs(
      [
        { a: "d", b: "e" },
        { a: "a", b: "b" },
        { a: "b", b: "c" },
        { a: "x", b: "a" }, // x is unknown
      ],
      known,
      ["a", "b", "c", "d", "e"],
    );
    expect(groups.map((g) => g.map((l) => l.uuid))).toEqual([
      ["b", "a", "c"],
      ["d", "e"],
    ]);
    expect(groups.map(sameLabel)).toEqual([true, false]);
  });
});
