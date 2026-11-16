// @vitest-environment node
// Parity with services/classify.py; fixtures come from it (fixtures/vectorMath.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classify, pyRound, relate } from "@/lib/classify";
import type { Hit } from "@/lib/vectorMath";

const fx = JSON.parse(readFileSync(new URL("./fixtures/vectorMath.json", import.meta.url), "utf8"));

interface Case {
  name: string;
  hits: Hit[];
  current: string | null;
  threshold?: number;
  temperature?: number;
  not_concepts?: string[];
  result: unknown;
}

describe("classify", () => {
  it.each((fx.classify as Case[]).map((c) => [c.name, c] as const))("matches the server: %s", (_, c) => {
    const notConcepts = new Set(c.not_concepts ?? []);
    const out = classify(c.hits, {
      current: c.current,
      threshold: c.threshold,
      temperature: c.temperature,
      isConcept: c.not_concepts ? (name) => !notConcepts.has(name) : undefined,
    });
    expect(out).toEqual(c.result);
  });
});

describe("relate", () => {
  const tree: Record<string, string[]> = {
    Aegina: ["Aegina citrea", "Aegina rosea"],
    Aeginidae: ["Aegina", "Aegina citrea", "Aegina rosea"],
  };

  it.each(fx.relate as { suggestion: string | null; current: string; result: string }[])(
    "relates $suggestion to $current",
    ({ suggestion, current, result }) => {
      expect(relate(suggestion, current, (n) => tree[n] ?? [])).toBe(result);
    },
  );

  it("calls it a difference when the tree fails", () => {
    const boom = (): string[] => {
      throw new Error("kb down");
    };
    expect(relate("Aegina citrea", "Aegina", boom)).toBe(fx.relate_error);
  });
});

describe("pyRound", () => {
  it("rounds exact ties to even, like Python", () => {
    expect(pyRound(0.03125, 4)).toBe(0.0312);
    expect(pyRound(0.96875, 4)).toBe(0.9688);
    expect(pyRound(2.5, 0)).toBe(2);
    expect(pyRound(-0.03125, 4)).toBe(-0.0312);
  });

  it("rounds by the exact value otherwise", () => {
    // 1.00005 is stored just above the tie (Python gives 1.0001).
    expect(pyRound(1.00005, 4)).toBe(1.0001);
    expect(pyRound(0.123456, 4)).toBe(0.1235);
  });
});
