// Where each group of boxes is drawn: the still image, or a frame of the
// web-playable (proxy) video, its scale and elapsed time. Ports roi_loader.py.

import type { BoundingBoxAssociation } from "./association";
import type { AssociationGroup, Ancillary, MomentVideoData } from "./localizationStore";
import type { Annosaurus, VampireSquid } from "./m3";
import { settleLimit } from "./pool";
import type { Row } from "./rows";
import { skip, type Skip } from "./skips";
import { elapsedMillis, getTimestamp, parseIso, type Micros } from "./time";

/** Vampire Squid's video reference (one file of a video). */
export interface VideoReference {
  uuid?: string;
  uri?: string;
  container?: string;
  width?: number | null;
  height?: number | null;
  [key: string]: unknown;
}

/** Vampire Squid's video (one recording, with its files). */
export interface Video {
  name?: string;
  start_timestamp?: string | null;
  duration_millis?: number | null;
  video_references?: VideoReference[];
  [key: string]: unknown;
}

/** Vampire Squid's video sequence (a dive). */
export interface VideoSequence {
  name: string;
  videos?: Video[];
  [key: string]: unknown;
}

/** The MP4 covering a moment. */
export interface ProxyData {
  video: Video;
  video_reference: VideoReference;
}

/** Everything needed to show one box. */
export interface RoiWidgetSpec {
  association: BoundingBoxAssociation;
  /** Every box on the frame, this one last. */
  associations: BoundingBoxAssociation[];
  associationIndex: number;
  sourceUrl: string;
  isImage: boolean;
  ancillaryData: Ancillary;
  videoData: Partial<MomentVideoData>;
  scaleX: number;
  scaleY: number;
  videoUrl: string | null;
  elapsedTimeMillis: number | null;
}

export interface RoiLoadResult {
  widgetSpecs: RoiWidgetSpec[];
  nImages: number;
  nLocalizations: number;
  failedAssociationUuids: string[];
  skips: Skip[];
}

export interface Progress {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** Video sequences fetched at once. */
const SEQUENCE_WORKERS = 10;
/** Image references fetched at once. */
const IMAGE_WORKERS = 10;

/** A group of boxes can't be shown; *reason* is short, *detail* exact. */
class GroupSkipped extends Error {
  constructor(
    readonly reason: string,
    readonly detail: string,
  ) {
    super(detail);
  }
}

function cancelled(signal: AbortSignal | undefined, what: string): void {
  if (signal?.aborted) throw new Error(`${what} cancelled`);
}

/** Fetch the video sequences the moments need that are not cached yet; failures are left out. */
export async function fetchVideoSequenceData(args: {
  vampireSquid: VampireSquid;
  momentVideoData: Map<string, MomentVideoData>;
  videoSequencesByName: Map<string, VideoSequence | null>;
} & Progress): Promise<void> {
  const { vampireSquid, momentVideoData, videoSequencesByName, onProgress, signal } = args;
  const names = new Set<string>();
  for (const data of momentVideoData.values()) {
    if (data.video_sequence_name != null && !videoSequencesByName.has(data.video_sequence_name)) {
      names.add(data.video_sequence_name);
    }
  }
  const total = names.size;
  onProgress?.(0, total);
  let done = 0;
  await settleLimit([...names], SEQUENCE_WORKERS, async (name) => {
    cancelled(signal, "Video sequence fetch");
    try {
      const sequence = await vampireSquid.sequence<VideoSequence | null>(name);
      if (sequence) videoSequencesByName.set(sequence.name, sequence);
    } catch (error) {
      console.error(`Failed to get video sequence data for ${name}: ${(error as Error).message}`);
    }
    onProgress?.(++done, total);
  });
  cancelled(signal, "Video sequence fetch");
}

/** Work out each moment's timestamp and the MP4 that covers it. */
export function mapProxyData(args: {
  rows: Row[];
  momentProxyData: Map<string, ProxyData | null>;
  momentTimestamps: Map<string, Micros | null>;
  videoSequencesByName: Map<string, VideoSequence | null>;
} & Progress): void {
  const { rows, momentProxyData, momentTimestamps, videoSequencesByName, onProgress, signal } = args;
  const total = rows.length;
  onProgress?.(0, total);
  rows.forEach((row, i) => {
    cancelled(signal, "Proxy mapping");
    const idx = i + 1;
    const moment = row.imaged_moment_uuid;
    if (!momentProxyData.has(moment)) {
      const timestamp = getTimestamp(
        row.video_start_timestamp,
        row.index_recorded_timestamp,
        row.index_elapsed_time_millis,
        row.index_timecode,
      );
      momentTimestamps.set(moment, timestamp);
      if (timestamp == null) return;
      const proxy = findMp4VideoData(row.video_sequence_name, timestamp, videoSequencesByName);
      if (proxy == null) console.warn(`Could not find MP4 video reference for imaged moment ${moment}`);
      momentProxyData.set(moment, proxy);
    }
    if (idx === total || idx % 250 === 0) onProgress?.(idx, total);
  });
}

/** The MP4 of a dive that covers *timestamp*, with its video. */
export function findMp4VideoData(
  videoSequenceName: string | null,
  timestamp: Micros,
  videoSequencesByName: Map<string, VideoSequence | null>,
): ProxyData | null {
  if (!videoSequenceName) return null;
  const sequence = videoSequencesByName.get(videoSequenceName);
  if (!sequence) return null;
  for (const video of sequence.videos ?? []) {
    const duration = video.duration_millis;
    if (duration == null || video.start_timestamp == null) continue;
    let start: Micros;
    try {
      start = parseIso(video.start_timestamp);
    } catch {
      continue;
    }
    if (!(start <= timestamp && timestamp <= start + duration * 1000)) continue;
    for (const reference of video.video_references ?? []) {
      if (reference.container === "video/mp4") return { video, video_reference: reference };
    }
  }
  return null;
}

interface GroupContext {
  sourceUrl: string;
  isImage: boolean;
  scaleX: number;
  scaleY: number;
  videoUrl: string | null;
  elapsedTimeMillis: number | null;
}

type ContextArgs = {
  annosaurus: Annosaurus;
  momentVideoData: Map<string, MomentVideoData>;
  momentProxyData: Map<string, ProxyData | null>;
  momentTimestamps: Map<string, Micros | null>;
  imageReferenceUrls: Map<string | null, string | null>;
};

/** One spec per box, grouped by frame. */
export async function createWidgetSpecs(
  args: ContextArgs & { associationGroups: Map<string, AssociationGroup>; momentAncillaryData: Map<string, Ancillary> } & Progress,
): Promise<RoiLoadResult> {
  const { associationGroups, momentVideoData, momentAncillaryData, onProgress, signal } = args;
  const groups = [...associationGroups.values()];
  const total = groups.reduce((n, g) => n + g.associations.length, 0);
  onProgress?.(0, total);
  const contexts = await settleLimit(groups, IMAGE_WORKERS, (group) => buildGroupContext(args, group));

  const result: RoiLoadResult = { widgetSpecs: [], nImages: 0, nLocalizations: 0, failedAssociationUuids: [], skips: [] };
  let done = 0;
  groups.forEach((group, i) => {
    const settled = contexts[i];
    if (settled.status === "rejected") {
      const error = settled.reason as Error;
      const [reason, detail] =
        error instanceof GroupSkipped ? [error.reason, error.detail] : ["Could not prepare the box", String(error?.message ?? error)];
      console.error(detail);
      for (const a of group.associations) result.skips.push(skip(reason, "frame", a.uuid, detail));
      return;
    }
    const context = settled.value;
    result.nImages += 1;
    const ancillaryData = momentAncillaryData.get(group.momentUuid) ?? {};
    const videoData = momentVideoData.get(group.momentUuid) ?? {};
    for (const association of group.associations) {
      cancelled(signal, "ROI creation");
      const others = group.associations.filter((a) => a !== association);
      result.widgetSpecs.push({
        association,
        associations: [...others, association],
        associationIndex: others.length,
        sourceUrl: context.sourceUrl,
        isImage: context.isImage,
        ancillaryData,
        videoData,
        scaleX: context.scaleX,
        scaleY: context.scaleY,
        videoUrl: context.videoUrl,
        elapsedTimeMillis: context.elapsedTimeMillis,
      });
      result.nLocalizations += 1;
      onProgress?.(++done, total);
    }
  });
  return result;
}

/** Source, proxy scale and elapsed time for one group; throws GroupSkipped if it can't be shown. */
async function buildGroupContext(args: ContextArgs, group: AssociationGroup): Promise<GroupContext> {
  const { momentUuid: moment, imageReferenceUuid: image } = group;
  const isImage = image !== null;
  let scaleX = 1;
  let scaleY = 1;
  let videoUrl: string | null = null;
  let elapsed: number | null = null;

  const videoData: Partial<MomentVideoData> = args.momentVideoData.get(moment) ?? {};
  const timestamp = args.momentTimestamps.get(moment);
  if (timestamp == null) {
    throw new GroupSkipped("No recorded time", `Imaged moment ${moment} has no valid timestamp, skipping`);
  }

  // Video URL, elapsed time and scale locate a video frame. For a still
  // image they are only extras ("jump to video"), so their absence is fine.
  const fail = (reason: string, detail: string) => {
    if (isImage) console.warn(`Imaged moment ${moment} ${detail}`);
    else throw new GroupSkipped(reason, `Imaged moment ${moment} ${detail}, skipping`);
  };
  const original = videoData.video_uri;
  if (original == null || !original.startsWith("http")) {
    const proxy = args.momentProxyData.get(moment) ?? null;
    if (proxy == null) {
      fail("No web video (proxy) for this moment", "has no proxy video reference");
    } else {
      const sourceW = videoData.video_width;
      const sourceH = videoData.video_height;
      const proxyW = proxy.video_reference?.width;
      const proxyH = proxy.video_reference?.height;
      if (proxyW == null || proxyH == null || sourceW == null || sourceH == null) {
        fail("Video or proxy size unknown", "is missing video dimensions needed for proxy scaling");
      } else {
        scaleX = sourceW / proxyW;
        scaleY = sourceH / proxyH;
        const proxyStart = proxy.video?.start_timestamp;
        if (proxyStart == null) {
          fail("Proxy video has no start time", "proxy video reference missing start timestamp");
        } else {
          elapsed = elapsedMillis(parseIso(proxyStart), timestamp);
          videoUrl = proxy.video_reference.uri ?? null;
        }
      }
    }
  } else if (videoData.video_start_timestamp == null) {
    fail("Video has no start time", "is missing video start timestamp");
  } else {
    elapsed = elapsedMillis(videoData.video_start_timestamp, timestamp);
    videoUrl = original;
  }

  let sourceUrl: string;
  if (!isImage) {
    if (videoUrl == null) {
      throw new GroupSkipped(
        "No video to take the frame from",
        `Imaged moment ${moment} has no resolvable video source, skipping`,
      );
    }
    sourceUrl = videoUrl;
  } else {
    let url = args.imageReferenceUrls.get(image) ?? null;
    if (url == null) {
      let reference: { url?: string | null };
      try {
        reference = await args.annosaurus.imageReference<{ url?: string | null }>(image);
      } catch (error) {
        throw new GroupSkipped(
          "Image reference could not be loaded",
          `Error getting image reference ${image}: ${(error as Error).message}`,
        );
      }
      url = reference?.url ?? null;
      if (url == null) throw new GroupSkipped("Image has no URL", `Image reference ${image} has no URL, skipping`);
    }
    sourceUrl = url;
    if (scaleX === 0) scaleX = 1;
    if (scaleY === 0) scaleY = 1;
  }
  return { sourceUrl, isImage, scaleX, scaleY, videoUrl, elapsedTimeMillis: elapsed };
}
