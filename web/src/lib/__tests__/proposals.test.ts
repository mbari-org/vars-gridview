// @vitest-environment node
import { describe, expect, it } from "vitest";
import { letterbox } from "@/lib/detect";
import { proposer } from "@/lib/proposals";

// A 1280x1280 frame letterboxes 1:1 with no padding, so candidates are in image pixels.
const lb = letterbox(1280, 1280, 1280);
const det = (x1: number, y1: number, x2: number, y2: number, confidence: number) => ({ x1, y1, x2, y2, confidence });
const found = {
  candidates: [
    det(100, 100, 200, 200, 0.9),
    det(105, 100, 205, 200, 0.8), // NMS twin of the first
    det(400, 300, 500, 400, 0.5),
    det(700, 100, 800, 160, 0.2),
    det(10, 10, 11, 11, 0.95), // too small to keep
  ],
  letterbox: lb,
  width: 1280,
  height: 1280,
};

describe("proposer", () => {
  it("applies NMS and the confidence threshold, in source pixels", () => {
    const propose = proposer(found, [1, 1]);
    const { proposals, alreadyBoxed } = propose({ conf: 0.3, iou: 0.5, overlap: 0.5 }, []);
    expect(proposals.map((p) => p.box)).toEqual([
      { x: 100, y: 100, width: 100, height: 100 },
      { x: 400, y: 300, width: 100, height: 100 },
    ]);
    expect(proposals[0].key).toBe("100,100,100,100");
    expect(alreadyBoxed).toBe(0);
  });

  it("keeps NMS twins when the IoU threshold allows them", () => {
    const propose = proposer(found, [1, 1]);
    expect(propose({ conf: 0.1, iou: 0.95, overlap: 0.5 }, []).proposals).toHaveLength(4);
    expect(propose({ conf: 0.1, iou: 0.5, overlap: 0.5 }, []).proposals).toHaveLength(3);
  });

  it("leaves out what the frame already has boxed", () => {
    const propose = proposer(found, [1, 1]);
    const existing = [{ x: 98, y: 102, width: 100, height: 100 }];
    const out = propose({ conf: 0.3, iou: 0.5, overlap: 0.5 }, existing);
    expect(out.proposals.map((p) => p.key)).toEqual(["400,300,100,100"]);
    expect(out.alreadyBoxed).toBe(1);
    // A looser overlap rule keeps it.
    expect(propose({ conf: 0.3, iou: 0.5, overlap: 0.99 }, existing).proposals).toHaveLength(2);
  });

  it("scales a proxy frame's boxes up to the source", () => {
    const propose = proposer(found, [2, 2]);
    const [first] = propose({ conf: 0.85, iou: 0.5, overlap: 0.5 }, []).proposals;
    expect(first.box).toEqual({ x: 200, y: 200, width: 200, height: 200 });
  });
});
