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

const signoff = (boxes: string[], at = "2026-11-01T00:00:00+00:00", username = "kevin") => ({
  moments: ["m"],
  username,
  signed_at: at,
  boxes,
});

describe("frameStatus", () => {
  it("is open without a sign-off", () => {
    expect(frameStatus([loc("a")], {}, true).state).toBe("open");
  });

  it("is done while the boxes are the ones signed off", () => {
    const status = frameStatus([loc("a"), loc("b")], { m: signoff(["a", "b"]) }, true);
    expect(status).toMatchObject({ state: "done", added: 0, removed: 0 });
    expect(status.signoff?.username).toBe("kevin");
  });

  it("is changed when a box was added or, for a whole frame, removed", () => {
    expect(frameStatus([loc("a"), loc("c")], { m: signoff(["a"]) }, false)).toMatchObject({
      state: "changed",
      added: 1,
    });
    expect(frameStatus([loc("a")], { m: signoff(["a", "b"]) }, true)).toMatchObject({
      state: "changed",
      removed: 1,
    });
    // Only part of the frame is loaded: a missing box may just be off the page.
    expect(frameStatus([loc("a")], { m: signoff(["a", "b"]) }, false).state).toBe("done");
  });

  it("counts a frame spanning two moments as one", () => {
    const boxes = [loc("a"), loc("b", { imaged_moment_uuid: "m2" })];
    const both = { m: signoff(["a", "b"]), m2: { ...signoff(["a", "b"]), moments: ["m2"] } };
    expect(frameStatus(boxes, both, true).state).toBe("done");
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
