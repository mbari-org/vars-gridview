// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Suggestion } from "@/api/types";
import { bestGuess, topLabels } from "@/lib/classify";

const suggestion = (over: Partial<Suggestion>): Suggestion => ({
  concepts: [],
  ranks: [],
  suggestion: null,
  suggestion_rank: null,
  agreement: 0,
  neighbors: 0,
  relation: "none",
  ...over,
});

describe("topLabels", () => {
  it("puts the suggestion first and drops its repeat among the votes", () => {
    const s = suggestion({
      concepts: [
        { name: "Beroe", p: 0.7 },
        { name: "Beroe abyssicola", p: 0.2 },
      ],
      suggestion: { name: "Beroe", p: 0.7 },
    });
    expect(topLabels(s).map((v) => v.name)).toEqual(["Beroe", "Beroe abyssicola"]);
  });

  it("offers a taxon above the concepts when the concept vote is split", () => {
    const s = suggestion({
      concepts: [
        { name: "Beroe forskalii", p: 0.4 },
        { name: "Beroe abyssicola", p: 0.35 },
      ],
      suggestion: { name: "Beroe", p: 0.75 },
    });
    expect(topLabels(s, 2).map((v) => v.name)).toEqual(["Beroe", "Beroe forskalii"]);
  });

  it("is empty without neighbors", () => {
    expect(topLabels(null)).toEqual([]);
  });
});

describe("bestGuess", () => {
  it("takes the suggestion", () => {
    const s = suggestion({ concepts: [{ name: "Apolemia", p: 0.8 }], suggestion: { name: "Apolemia", p: 0.8 } });
    expect(bestGuess(s)).toEqual({ name: "Apolemia", p: 0.8, weak: false });
  });

  it("falls back to the top vote, marked weak", () => {
    const s = suggestion({ concepts: [{ name: "Apolemia", p: 0.3 }, { name: "Nanomia", p: 0.2 }] });
    expect(bestGuess(s)).toEqual({ name: "Apolemia", p: 0.3, weak: true });
  });

  it("is null with nothing to go on", () => {
    expect(bestGuess(suggestion({}))).toBeNull();
    expect(bestGuess(null)).toBeNull();
  });
});
