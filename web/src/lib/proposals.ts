// Object proposals from detector candidates: thresholds, NMS, and boxes
// already on the frame, as the annotator tunes them. Pure, so a slider move
// costs only a filter (NMS is cached per IoU threshold).

import type { Box } from "@/api/types";
import { above, type Detection, type Letterbox, nms, toImage, unboxed } from "@/lib/detect";

export interface ProposalSettings {
  /** Keep detections scoring above this. */
  conf: number;
  /** NMS: drop a detection overlapping a better one by more than this IoU. */
  iou: number;
  /** Drop a detection overlapping a box already on the frame by more than this IoU. */
  overlap: number;
}

export interface Proposal {
  /** Stable while the box is unchanged: its geometry. */
  key: string;
  /** In source (box) pixels, like every VARS box. */
  box: Box;
  confidence: number;
}

export interface Proposed {
  proposals: Proposal[];
  /** Detections left out because the frame already has their box. */
  alreadyBoxed: number;
}

const MIN_SIDE = 2;

/**
 * A proposer for one frame's detections. *scale* converts frame-image
 * pixels to source pixels (a proxy video is smaller than its source).
 */
export function proposer(
  found: { candidates: Detection[]; letterbox: Letterbox; width: number; height: number },
  scale: [number, number],
) {
  const byIou = new Map<number, Detection[]>();
  const [sx, sy] = scale;

  return (settings: ProposalSettings, existing: Box[]): Proposed => {
    let kept = byIou.get(settings.iou);
    if (!kept) {
      // NMS at the floor then filtering equals NMS at the threshold.
      kept = toImage(nms(found.candidates, settings.iou), found.letterbox, found.width, found.height);
      byIou.set(settings.iou, kept);
    }
    const boxes = above(kept, settings.conf)
      .map((d) => {
        const x = Math.round(d.x1 * sx);
        const y = Math.round(d.y1 * sy);
        const box = { x, y, width: Math.round(d.x2 * sx) - x, height: Math.round(d.y2 * sy) - y };
        return { box, confidence: d.confidence, x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height };
      })
      .filter((p) => p.box.width >= MIN_SIDE && p.box.height >= MIN_SIDE);
    const there = existing.map((b) => ({ x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height }));
    const fresh = unboxed(boxes, there, settings.overlap);
    return {
      proposals: fresh.map(({ box, confidence }) => ({ key: `${box.x},${box.y},${box.width},${box.height}`, box, confidence })),
      alreadyBoxed: boxes.length - fresh.length,
    };
  };
}
