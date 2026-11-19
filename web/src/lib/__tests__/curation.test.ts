import { describe, expect, it } from "vitest";
import type { Localization } from "@/api/types";
import { trainingState } from "@/lib/training";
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
