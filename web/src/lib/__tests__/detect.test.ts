// @vitest-environment node
// Ported from the MBARI 1M single-class demo's tests/core.test.js.
import { describe, expect, it } from "vitest";
import { above, candidates, iou, letterbox, MAX_DET, nms, pyRound, rgbaToChw, toImage, unboxed } from "@/lib/detect";

const box = (x1: number, y1: number, x2: number, y2: number, confidence = 0) => ({ x1, y1, x2, y2, confidence });

describe("letterbox", () => {
  it("rounds half to even like Python", () => {
    expect([0.5, 1.5, 2.5, -0.5, 2.4, 2.6].map(pyRound)).toEqual([0, 2, 2, 0, 2, 3]);
  });

  it("pads a 1920x1080 frame to a stride multiple", () => {
    const p = letterbox(1920, 1080, 1280);
    expect(p).toMatchObject({ inW: 1280, inH: 736, newW: 1280, newH: 720, padX: 0, padY: 8 });
    expect(p.gainX).toBe(1280 / 1920);
    expect(p.gainY).toBe(720 / 1080);
  });

  it("splits odd padding and handles portrait images", () => {
    const p = letterbox(714, 486, 1280);
    expect(p.newH).toBe(871);
    expect([p.inW, p.inH, p.padY]).toEqual([1280, 896, 12]);
    const q = letterbox(500, 1000, 1280);
    expect([q.inW, q.inH, q.newW, q.newH, q.padX, q.padY]).toEqual([640, 1280, 640, 1280, 0, 0]);
    for (const r of [p, q, letterbox(2048, 1080, 1280), letterbox(716, 370, 1280)]) {
      expect(r.inW % 32).toBe(0);
      expect(r.inH % 32).toBe(0);
    }
  });
});

describe("tensors and candidates", () => {
  it("splits channels and normalizes", () => {
    const rgba = new Uint8ClampedArray([255, 0, 51, 255, 0, 255, 102, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const t = rgbaToChw(rgba, 2, 2);
    expect(Array.from(t.slice(0, 4))).toEqual([1, 0, 0, 1]);
    expect(Array.from(t.slice(4, 8))).toEqual([0, 1, 0, 1]);
    expect(t[8]).toBeCloseTo(0.2);
    expect(() => rgbaToChw(rgba, 3, 2)).toThrow();
  });

  it("reads channel-major cxcywh, applies the floor, sorts", () => {
    const data = new Float32Array([10, 50, 90, 20, 60, 100, 4, 10, 2, 6, 20, 2, 0.3, 0.9, 0.01]);
    const c = candidates(data, 5, 3, 0.01);
    expect(c).toEqual([box(45, 50, 55, 70, Float32Array.of(0.9)[0]), box(8, 17, 12, 23, Float32Array.of(0.3)[0])]);
    expect(() => candidates(data, 5, 4)).toThrow();
  });

  it("scores a multi-class head by its best class", () => {
    // n = 2 anchors, 2 classes.
    const data = new Float32Array([10, 50, 10, 50, 4, 4, 4, 4, 0.2, 0.05, 0.1, 0.6]);
    const c = candidates(data, 6, 2, 0.01);
    expect(c.map((d) => d.confidence)).toEqual([Float32Array.of(0.6)[0], Float32Array.of(0.2)[0]]);
  });
});

describe("nms and filtering", () => {
  it("measures overlap", () => {
    expect(iou(box(0, 0, 10, 10), box(0, 0, 10, 10))).toBe(1);
    expect(iou(box(0, 0, 10, 10), box(20, 20, 30, 30))).toBe(0);
    expect(iou(box(0, 0, 10, 10), box(5, 0, 15, 10))).toBe(50 / 150);
    expect(iou(box(0, 0, 0, 0), box(0, 0, 0, 0))).toBe(0);
  });

  it("suppresses overlaps above the threshold and respects the cap", () => {
    const sorted = [box(0, 0, 10, 10, 0.9), box(1, 0, 11, 10, 0.8), box(5, 0, 15, 10, 0.7), box(50, 50, 60, 60, 0.6)];
    expect(nms(sorted, 0.5).map((d) => d.confidence)).toEqual([0.9, 0.7, 0.6]);
    expect(nms(sorted, 0.9).map((d) => d.confidence)).toEqual([0.9, 0.8, 0.7, 0.6]);
    expect(nms(sorted, 0.3).map((d) => d.confidence)).toEqual([0.9, 0.6]);
    expect(nms(sorted, 0.9, 2)).toHaveLength(2);
    expect(MAX_DET).toBe(300);
  });

  it("filtering after NMS at the floor equals NMS at the threshold", () => {
    const sorted = [box(0, 0, 10, 10, 0.9), box(1, 0, 11, 10, 0.1), box(20, 0, 30, 10, 0.05), box(21, 0, 31, 10, 0.5)].sort(
      (a, b) => b.confidence - a.confidence,
    );
    expect(above(nms(sorted, 0.5), 0.2)).toEqual(nms(above(sorted, 0.2), 0.5));
  });

  it("is strict about the threshold, like Ultralytics", () => {
    const dets = [box(0, 0, 1, 1, 0.9), box(0, 0, 1, 1, 0.4), box(0, 0, 1, 1, 0.05)];
    expect(above(dets, 0.4)).toHaveLength(1);
    expect(above(dets, 0.39)).toHaveLength(2);
  });

  it("undoes the letterbox and clips", () => {
    const p = letterbox(1920, 1080, 1280);
    const [a, b] = toImage([box(100, 108, 200, 208, 0.5), box(-10, -2, 50, 28, 0.9)], p, 1920, 1080);
    expect([a.x1, a.y1, a.x2, a.y2].map((v) => Math.round(v * 1000) / 1000)).toEqual([150, 150, 300, 300]);
    expect([b.x1, b.y1, b.x2, b.y2]).toEqual([0, 0, 75, 30]);
    expect(b.confidence).toBe(0.9);
  });

  it("drops detections that overlap a box already there", () => {
    const dets = [box(0, 0, 10, 10, 0.9), box(100, 100, 120, 120, 0.8), box(2, 0, 12, 10, 0.7)];
    const existing = [{ x1: 0, y1: 0, x2: 10, y2: 10 }];
    // IoU of the third with the existing box is 80 / 120.
    expect(unboxed(dets, existing, 0.5).map((d) => d.confidence)).toEqual([0.8]);
    expect(unboxed(dets, existing, 0.7).map((d) => d.confidence)).toEqual([0.8, 0.7]);
    expect(unboxed(dets, [], 0.5)).toHaveLength(3);
  });
});
