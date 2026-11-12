import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import type { Localization } from "@/api/types";
import * as P from "@/lib/predict";
import { emptySelection, selectGroup } from "@/lib/selection";
import { useResults } from "@/stores/results";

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

describe("predictions", () => {
  it("labeling verifies and records the new observer only on a concept change", () => {
    const out = P.labeled("Nanomia", null, "kevin")(loc("a"));
    expect([out.concept, out.part, out.verifier, out.observer]).toEqual([
      "Nanomia", "self", "kevin", "kevin",
    ]);
    expect(P.labeled(null, "tentacle", "kevin")(loc("a")).observer).toBe("alice");
  });

  it("overlays apply in order and only to the boxes they cover", () => {
    const overlays = [
      { uuids: new Set(["a"]), predict: P.verified(true, "kevin") },
      { uuids: new Set(["a", "b"]), predict: P.trained(true) },
    ];
    const a = P.overlay(loc("a"), overlays);
    const c = P.overlay(loc("c"), overlays);
    expect([a.verifier, a.training]).toEqual(["kevin", true]);
    expect(c).toEqual(loc("c"));
  });

  it("restoredFrom puts saved copies back", () => {
    const saved = loc("a", { concept: "Old" });
    expect(P.restoredFrom([saved])(loc("a", { concept: "New" })).concept).toBe("Old");
  });
});

describe("results store edits", () => {
  beforeEach(() => setActivePinia(createPinia()));

  function seeded() {
    const results = useResults();
    results.items = Object.fromEntries(["a", "b", "c", "d"].map((u) => [u, loc(u)]));
    results.order = ["a", "b", "c", "d"];
    results.total = 4;
    return results;
  }

  it("remove then reinsert restores order and total", () => {
    const results = seeded();
    const removed = results.remove(["b", "d", "zz"]);
    expect(results.order).toEqual(["a", "c"]);
    expect(results.total).toBe(2);
    results.reinsert(removed);
    expect(results.order).toEqual(["a", "b", "c", "d"]);
    expect(results.total).toBe(4);
  });

  it("replace swaps a restored box in place under its new uuid", () => {
    const results = seeded();
    results.replace("b", loc("b2"));
    expect(results.order).toEqual(["a", "b2", "c", "d"]);
    expect(results.items.b).toBeUndefined();
  });

  it("apply keeps predictions of edits still in flight", () => {
    const results = seeded();
    const keepVerified = (l: Localization) => ({ ...l, verifier: "kevin" });
    results.apply(
      { created: [], updated: [loc("a", { training: true })], deleted: ["c"], restored: [], failures: [], concept_remapped: null, change: null },
      keepVerified,
    );
    expect(results.items.a.training).toBe(true);
    expect(results.items.a.verifier).toBe("kevin");
    expect(results.order).toEqual(["a", "b", "d"]);
  });
});

describe("off-page boxes", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("never count toward the page, and come back where they were", () => {
    const results = useResults();
    results.items = { a: loc("a"), b: loc("b") };
    results.order = ["a", "b"];
    results.total = 2;
    results.addContext([loc("x", { source_id: "s" })]);
    expect(results.list.map((l) => l.uuid)).toEqual(["a", "b"]);
    expect(results.onSameFrame("s").map((l) => l.uuid)).toEqual(["a", "b", "x"]);

    const removed = results.remove(["x", "a"]);
    expect(results.total).toBe(1);
    results.reinsert(removed);
    expect(results.order).toEqual(["a", "b"]);
    expect(results.items.x).toBeDefined();
    expect(results.total).toBe(2);
  });
});

describe("frame selection", () => {
  const groups = [["a", "b"], ["c"], ["d", "e"]];

  it("a click selects every box on the frame", () => {
    const s = selectGroup(emptySelection(), groups, 2, "none");
    expect([...s.selected]).toEqual(["d", "e"]);
    expect(s.focus).toBe("d");
  });

  it("toggle adds a frame, or removes it when it is all selected", () => {
    let s = selectGroup(emptySelection(), groups, 0, "none");
    s = selectGroup(s, groups, 1, "toggle");
    expect([...s.selected].sort()).toEqual(["a", "b", "c"]);
    s = selectGroup(s, groups, 0, "toggle");
    expect([...s.selected]).toEqual(["c"]);
  });

  it("shift selects every frame between", () => {
    let s = selectGroup(emptySelection(), groups, 0, "none");
    s = selectGroup(s, groups, 2, "range");
    expect(s.selected.size).toBe(5);
  });
});

describe("drawing", () => {
  it("spans the corners in any order and stays on the frame", async () => {
    const { boxFromCorners } = await import("@/lib/boxes");
    expect(boxFromCorners([50, 40], [10.4, 20.6], 100, 100)).toEqual({ x: 10, y: 21, width: 40, height: 19 });
    expect(boxFromCorners([-5, -5], [120, 30], 100, 100)).toEqual({ x: 0, y: 0, width: 100, height: 30 });
  });
});

describe("frame view limits", () => {
  it("never zooms out past the whole frame, and stays on it", async () => {
    const { constrainView } = await import("@/lib/boxes");
    // 200x100 frame in a 2:1 viewport: fit is exactly the frame.
    expect(constrainView({ x: -500, y: -250, w: 1000, h: 500 }, 2, 200, 100)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    // Zoomed in and panned past the right edge: pulled back.
    expect(constrainView({ x: 180, y: 10, w: 50, h: 25 }, 2, 200, 100)).toEqual({ x: 150, y: 10, w: 50, h: 25 });
    // Square viewport: the frame's height has slack, so it is centered.
    const v = constrainView({ x: 0, y: 0, w: 200, h: 100 }, 1, 200, 100);
    expect(v).toEqual({ x: 0, y: -50, w: 200, h: 200 });
  });
});

describe("clicking overlapping boxes", () => {
  it("finds every box under the point, smallest first, and cycles", async () => {
    const { boxesAt, nextUnder } = await import("@/lib/boxes");
    const big = { uuid: "big", box: { x: 0, y: 0, width: 100, height: 100 } };
    const small = { uuid: "small", box: { x: 40, y: 40, width: 20, height: 20 } };
    const away = { uuid: "away", box: { x: 200, y: 200, width: 5, height: 5 } };
    const hits = boxesAt([50, 50], [big, small, away]).map((h) => h.uuid);
    expect(hits).toEqual(["small", "big"]);
    expect(nextUnder(hits, null)).toBe("small");
    expect(nextUnder(hits, "small")).toBe("big");
    expect(nextUnder(hits, "big")).toBe("small");
    expect(nextUnder(hits, "away")).toBe("small");
    expect(nextUnder([], "big")).toBeNull();
  });
});

describe("search scores", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("survive fresh copies of a box (its frame loading, an edit, an undo)", () => {
    const results = useResults();
    results.items = { a: loc("a", { score: 0.9 }) };
    results.order = ["a"];

    results.addContext([loc("a", { verifier: "kevin" })]);
    expect(results.items.a.score).toBe(0.9);
    expect(results.items.a.verifier).toBe("kevin");
    results.patch([loc("a")]);
    expect(results.items.a.score).toBe(0.9);
    results.replace("a", loc("a2"));
    expect(results.items.a2.score).toBe(0.9);
  });
});

describe("duplicates", () => {
  it("groups near-identical boxes on a frame and puts the verified one first", async () => {
    const { findDuplicates, iou } = await import("@/lib/duplicates");
    const box = (x: number) => ({ x, y: 0, width: 100, height: 100 });
    const a = loc("a", { box: box(0), generator: "yolo", confidence: 0.9 });
    const b = loc("b", { box: box(5), verifier: "kevin" });
    const c = loc("c", { box: box(300) });
    const elsewhere = loc("d", { box: box(0), source_id: "other" });

    expect(iou(box(0), box(0))).toBe(1);
    const groups = findDuplicates([a, b, c, elsewhere]);
    expect(groups.map((g) => g.map((l) => l.uuid))).toEqual([["b", "a"]]);
  });
});

describe("box lists", () => {
  it("reads UUIDs in file order with notes, from CSV or a bare column", async () => {
    const { parseBoxList } = await import("@/lib/boxlist");
    const a = "0f58c36a-f3df-5379-be21-111111111111";
    const b = "0f58c36a-f3df-5379-be21-222222222222";
    const csv = `association_uuid,suggested,note\n${b},Poeobius,"blurry, check"\n${a},,\nnot-a-uuid,x,y\n${b},dup,\n`;
    const list = parseBoxList(csv, "fix.csv");
    expect(list.boxes).toEqual([{ uuid: b, note: "Poeobius · blurry, check" }, { uuid: a }]);
    expect(list.rejected).toBe(1);
    expect(parseBoxList(`${a.toUpperCase()}\n${b}\n`).boxes.map((x) => x.uuid)).toEqual([a, b]);
  });
});

describe("associations", () => {
  it("are shown by their shape", async () => {
    const { describeAssociation } = await import("@/lib/associations");
    const a = (link_name: string, to_concept: string | null, link_value: string | null) =>
      describeAssociation({ uuid: null, link_name, to_concept, link_value, mime_type: null });
    expect(a("comment", "self", "red gut")?.kind).toBe("text");
    expect(a("upon", "rock", "nil")).toMatchObject({ kind: "relation", target: "rock", value: null });
    expect(a("surface-color", "self", "red")).toMatchObject({ kind: "descriptor", name: "surface color" });
    expect(a("swimming", "nil", "nil")?.kind).toBe("behavior");
    expect(a("population-quantity", "self", "10")?.kind).toBe("count");
    expect(a("sampled-by", "equipment", "suction-sampler")?.kind).toBe("sample");
    expect(a("identity-reference", "self", "7")).toMatchObject({ kind: "identity", value: "7" });
    expect(a("alternate timecode", "self", "NULL")).toBeNull();
  });
});
