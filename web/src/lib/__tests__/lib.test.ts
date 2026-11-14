import { describe, expect, it } from "vitest";
import type { Localization } from "@/api/types";
import { conceptHue } from "@/lib/color";
import { describe as describeFilter, parseUuids, toConstraints } from "@/lib/filters";
import { rankMatches } from "@/lib/fuzzy";
import { gridLayout, visibleRange } from "@/lib/grid";
import { emptySelection, retain, select, step } from "@/lib/selection";
import { matchesFilters, sortLocalizations } from "@/lib/view";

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

describe("conceptHue", () => {
  it("matches the Qt app's hue (sum of code points)", () => {
    expect(conceptHue("Aegina")).toBe(164);
    expect(conceptHue("Bathochordaeus")).toBe(17);
    expect(conceptHue("Nanomia bijuga")).toBe(85);
    expect(conceptHue("é")).toBe(181);
  });
});

describe("selection", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("plain click selects one and sets the anchor", () => {
    const s = select(emptySelection(), order, "c", "none");
    expect([...s.selected]).toEqual(["c"]);
    expect(s.anchor).toBe("c");
  });

  it("shift extends from the anchor in either direction", () => {
    let s = select(emptySelection(), order, "d", "none");
    s = select(s, order, "b", "range");
    expect([...s.selected]).toEqual(["b", "c", "d"]);
    s = select(s, order, "e", "range");
    expect([...s.selected]).toEqual(["d", "e"]);
  });

  it("toggle adds and removes without touching the rest", () => {
    let s = select(emptySelection(), order, "a", "none");
    s = select(s, order, "c", "toggle");
    s = select(s, order, "a", "toggle");
    expect([...s.selected]).toEqual(["c"]);
  });

  it("range with a stale anchor falls back to a single selection", () => {
    const s = select({ selected: new Set(["z"]), anchor: "z", focus: "z" }, order, "b", "range");
    expect([...s.selected]).toEqual(["b"]);
  });

  it("retain drops hidden tiles and their focus", () => {
    const s = retain({ selected: new Set(["a", "b"]), anchor: "a", focus: "b" }, new Set(["a"]));
    expect([...s.selected]).toEqual(["a"]);
    expect(s.focus).toBeNull();
  });

  it("arrow steps stop at the edges", () => {
    expect(step(0, "ArrowLeft", 4, 10)).toBeNull();
    expect(step(1, "ArrowDown", 4, 10)).toBe(5);
    expect(step(8, "ArrowDown", 4, 10)).toBeNull();
  });
});

describe("grid", () => {
  it("stretches tiles to fill the width", () => {
    const g = gridLayout(1000, 100, 200, 8, 16);
    expect(g.columns).toBe(4);
    expect(g.tile * 4 + 8 * 3).toBeLessThanOrEqual(1000 - 32);
    expect(g.rows).toBe(25);
  });

  it("renders only rows near the viewport", () => {
    const g = gridLayout(1000, 1000, 200, 8, 16);
    const [first, last] = visibleRange(g, 10 * g.cell, 600, 1000, 1);
    expect(first).toBe(8 * g.columns); // row 9 is partly visible; one row of overscan
    expect(last).toBeLessThan(20 * g.columns);
  });
});

describe("filters", () => {
  it("parses pasted UUIDs and reports junk", () => {
    const r = parseUuids(
      "6F9619FF-8B86-D011-B42D-00C04FC964FF, nope\n6f9619ff-8b86-d011-b42d-00c04fc964ff",
    );
    expect(r.valid).toEqual(["6f9619ff-8b86-d011-b42d-00c04fc964ff"]);
    expect(r.invalid).toEqual(["nope"]);
  });

  it("uses equals for one value and in for many", () => {
    expect(toConstraints({ id: "1", kind: "concept", values: ["A"] })).toEqual([
      { column: "concept", equals: "A" },
    ]);
    expect(toConstraints({ id: "1", kind: "concept", values: ["A", "B"] })).toEqual([
      { column: "concept", in: ["A", "B"] },
    ]);
  });

  it("sends sign-off filters for the server and training tags to VARS", () => {
    expect(toConstraints({ id: "1", kind: "not-signed-off", values: ["A", "B"] })).toEqual([
      { column: "not_signed_off_for", in: ["A", "B"] },
    ]);
    expect(toConstraints({ id: "1", kind: "signed-off", values: ["A"] })).toEqual([
      { column: "signed_off_for", equals: "A" },
    ]);
    expect(toConstraints({ id: "1", kind: "training", values: [] })).toEqual([
      { column: "link_value", like: '%"tags":%training%' },
    ]);
  });

  it("builds depth ranges and descendant lists", () => {
    expect(toConstraints({ id: "1", kind: "depth", values: [], min: 100, max: null })).toEqual([
      { column: "depth_meters", min: 100 },
    ]);
    const tree = { id: "1", kind: "concept-tree", values: ["A"], expanded: ["A", "A b"] };
    expect(toConstraints(tree)).toEqual([{ column: "concept", in: ["A", "A b"] }]);
    expect(describeFilter(tree)).toBe("A + 1 descendants");
  });
});

describe("view", () => {
  const a = loc("a", { concept: "Nanomia", box: { x: 0, y: 0, width: 5, height: 5 } });
  const b = loc("b", { concept: "Aegina", verifier: "kevin", training: true });
  const c = loc("c", { concept: "Bathochordaeus", box: { x: 0, y: 0, width: 50, height: 2 } });

  it("filters by status and text", () => {
    const f = { verified: "no", training: "any", text: "" } as const;
    expect([a, b, c].filter((l) => matchesFilters(l, f)).map((l) => l.uuid)).toEqual(["a", "c"]);
    expect(matchesFilters(b, { verified: "any", training: "yes", text: "kev" })).toBe(true);
    expect(matchesFilters(b, { verified: "any", training: "no", text: "" })).toBe(false);
    // Combined, like the Qt app's checkboxes.
    expect(matchesFilters(b, { verified: "yes", training: "yes", text: "" })).toBe(true);
    expect(matchesFilters(a, { verified: "any", training: "any", text: "", only: new Set(["b"]) })).toBe(false);
  });

  it("sorts stably and keeps missing values last", () => {
    expect(sortLocalizations([a, b, c], "label", false).map((l) => l.uuid)).toEqual(["b", "c", "a"]);
    expect(sortLocalizations([a, b, c], "area", true).map((l) => l.uuid)).toEqual(["b", "c", "a"]);
    const d = loc("d", { verifier: "zed" });
    expect(sortLocalizations([a, b, d], "verifier", true).map((l) => l.uuid)).toEqual(["d", "b", "a"]);
  });
});

describe("rankMatches", () => {
  const items = ["Aegina", "Aegina citrea", "Bathochordaeus", "Bathochordaeus stygius", "Nanomia bijuga"];

  it("prefers prefix, then word, then substring, then subsequence", () => {
    expect(rankMatches(items, "bath")[0]).toBe("Bathochordaeus");
    expect(rankMatches(items, "citrea")).toEqual(["Aegina citrea"]);
    expect(rankMatches(items, "bthst")).toEqual(["Bathochordaeus stygius"]);
  });
});

import { moveBox, resizeBox, viewAround, zoomAt } from "@/lib/boxes";

describe("box editing", () => {
  const box = { x: 10, y: 10, width: 20, height: 20 };

  it("moves inside the frame", () => {
    expect(moveBox(box, 100, -100, 50, 50)).toEqual({ x: 30, y: 0, width: 20, height: 20 });
  });

  it("resizes from a corner, keeping the opposite corner", () => {
    expect(resizeBox(box, "nw", -5, 5, 100, 100)).toEqual({ x: 5, y: 15, width: 25, height: 15 });
  });

  it("never inverts or leaves the frame", () => {
    expect(resizeBox(box, "e", -100, 0, 100, 100).width).toBe(2);
    expect(resizeBox(box, "se", 500, 500, 100, 100)).toEqual({ x: 10, y: 10, width: 90, height: 90 });
  });

  it("zooms around the cursor", () => {
    const v = zoomAt({ x: 0, y: 0, w: 100, h: 100 }, 0.5, 50, 50);
    expect(v).toEqual({ x: 25, y: 25, w: 50, h: 50 });
  });

  it("frames a box with context at the viewport aspect", () => {
    const v = viewAround({ x: 100, y: 100, width: 50, height: 50 }, 2, 1920, 1080);
    expect(v.w / v.h).toBeCloseTo(2);
    expect(v.x + v.w / 2).toBe(125);
  });
});

describe("multi-key sorting", () => {
  it("breaks ties with the second key and uses analysis results", async () => {
    const { sortLocalizations, NO_CONTEXT } = await import("@/lib/view");
    const mk = (uuid: string, concept: string, w: number) =>
      loc(uuid, { concept, box: { x: 0, y: 0, width: w, height: 1 } });
    const items = [mk("a", "B", 3), mk("b", "A", 1), mk("c", "B", 2)];
    const keys = [{ id: "label", descending: false }, { id: "width", descending: true }];
    expect(sortLocalizations(items, keys).map((l) => l.uuid)).toEqual(["b", "a", "c"]);
    const ctx = { ...NO_CONTEXT, score: (l: { uuid: string }) => ({ a: 0.2, b: 0.9 } as Record<string, number>)[l.uuid] ?? null };
    expect(sortLocalizations(items, [{ id: "similarity", descending: true }], false, ctx).map((l) => l.uuid)).toEqual(["b", "a", "c"]);
  });
});

describe("upgradePrefs", () => {
  it("moves renamed keys to their new names", async () => {
    const { upgradePrefs } = await import("@/stores/prefs");
    expect(upgradePrefs({ fxColour: true, neighbors: 9 })).toEqual({ fxColor: true, neighbors: 9 });
    expect(upgradePrefs({ fxColour: true, fxColor: false })).toEqual({ fxColor: false });
  });
});
