import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import type { Localization } from "@/api/types";
import * as P from "@/lib/predict";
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
      { updated: [loc("a", { training: true })], deleted: ["c"], restored: [], failures: [], concept_remapped: null, change: null },
      keepVerified,
    );
    expect(results.items.a.training).toBe(true);
    expect(results.items.a.verifier).toBe("kevin");
    expect(results.order).toEqual(["a", "b", "d"]);
  });
});
