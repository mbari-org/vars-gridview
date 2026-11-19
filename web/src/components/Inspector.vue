<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { copyText } from "@/lib/browser";
import FrameTraining from "@/components/FrameTraining.vue";
import FrameView from "@/components/FrameView.vue";
import ObservationPanel from "@/components/ObservationPanel.vue";
import ProposalPanel from "@/components/ProposalPanel.vue";
import SuggestionPanel from "@/components/SuggestionPanel.vue";
import Icon from "@/components/Icon.vue";
import { compact, MIN_GALLERY, QUERY_WIDTH } from "@/composables/layout";
import { conceptColor } from "@/lib/color";
import { formatTimestamp, labelOf, plural } from "@/lib/labels";
import { useResults } from "@/stores/results";
import { DEFAULT_INSPECTOR_WIDTH, DEFAULT_STAGE_SHARE, useView } from "@/stores/view";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";
import { useProposals } from "@/stores/proposals";

const selection = useSelection();
const results = useResults();
const proposals = useProposals();
const toasts = useToasts();
const view = useView();

/** Any box on the shown frame. */
const anchor = computed(() => selection.focused);
/** The focused box; none when a whole frame is focused. */
const loc = computed(() => (selection.frameFocus ? null : selection.focused));
const siblings = computed(() =>
  anchor.value ? results.onSameFrame(anchor.value.source_id) : [],
);
/** The box record roughly as stored in VARS (its link_value JSON). */
const raw = computed(() => {
  const l = loc.value;
  if (!l) return "";
  const data: Record<string, unknown> = { ...l.box };
  if (l.verifier) data.verifier = l.verifier;
  if (l.training) data.tags = ["training"];
  if (l.confidence !== null) data.confidence = l.confidence;
  if (l.generator) data.generator = l.generator;
  if (l.image_reference_uuid) data.image_reference_uuid = l.image_reference_uuid;
  return JSON.stringify({ ...data, ...l.extra }, null, 2);
});

/** Where the frame comes from: the image, or the video at this moment. */
const media = computed(() => {
  const l = anchor.value;
  if (!l?.media_url) return null;
  if (l.source_kind === "image") return { kind: "image", url: l.media_url, at: "" };
  const s = Math.max((l.elapsed_time_millis ?? 0) / 1000, 0);
  const at = `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return { kind: "video", url: `${l.media_url}#t=${s.toFixed(3)}`, at, start: s };
});
const playing = ref(false);
watch(() => anchor.value?.source_id, () => (playing.value = false));

const verifiedHere = computed(() => siblings.value.filter((b) => b.verifier).length);

const ANCILLARY: [string, string, string?][] = [
  ["depth_meters", "Depth", "m"],
  ["latitude", "Latitude"],
  ["longitude", "Longitude"],
  ["temperature_celsius", "Temperature", "°C"],
  ["salinity", "Salinity"],
  ["oxygen_ml_per_l", "Oxygen", "ml/L"],
  ["pressure_dbar", "Pressure", "dbar"],
  ["light_transmission", "Light transmission"],
  ["camera_platform", "Platform"],
];

/** About the frame, and about the focused box when there is one. */
const details = computed(() => {
  const l = anchor.value;
  if (!l) return [];
  const box = loc.value;
  const show = (v: unknown) => (typeof v === "number" ? Number(v.toFixed(4)).toString() : String(v));
  const anc = ANCILLARY.filter(([k]) => l.ancillary[k] !== undefined).map(([k, label, unit]) => {
    const text = show(l.ancillary[k]);
    return [label, unit ? `${text} ${unit}` : text] as [string, string];
  });
  // Everything else VARS recorded for the moment, as it is named there.
  const known = new Set(ANCILLARY.map(([k]) => k));
  const rest = Object.entries(l.ancillary)
    .filter(([k, v]) => !known.has(k) && v !== null && v !== "")
    .map(([k, v]) => [k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), show(v)] as [string, string]);
  const extra = box
    ? Object.entries(box.extra).map(
        ([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)] as [string, string],
      )
    : [];
  return [
    ...(box
      ? [
          ["Observer", box.observer],
          ["Group", box.group],
          ["Generator", box.generator ?? ""],
          ["Confidence", box.confidence !== null ? box.confidence.toFixed(3) : ""],
        ]
      : []),
    ["Recorded", formatTimestamp(l.recorded_timestamp)],
    ["Sequence", l.video_sequence_name ?? ""],
    ...anc,
    ...rest,
    ...extra,
  ].filter(([, v]) => v !== "") as [string, string][];
});

const ids = computed(() => {
  const l = anchor.value;
  if (!l) return [];
  const box = loc.value;
  return [
    ["Association", box?.uuid],
    ["Observation", box?.observation_uuid],
    ["Imaged moment", l.imaged_moment_uuid],
    ["Image reference", l.image_reference_uuid],
    ["Video reference", l.video_reference_uuid],
  ].filter(([, v]) => v) as [string, string][];
});

/** Concept breakdown of a multi-selection. */
const mix = computed(() => {
  if (selection.count < 2) return [];
  const counts = new Map<string, number>();
  for (const uuid of selection.selected) {
    const l = results.items[uuid];
    if (l) counts.set(labelOf(l), (counts.get(labelOf(l)) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
});

async function copy(text: string) {
  try {
    await copyText(text);
    toasts.push("info", "Copied");
  } catch {
    toasts.push("error", "Could not copy to the clipboard");
  }
}

// Three panels meet at the frame's bottom-left corner: drag the left edge
// for width, the bar under the frame for height, or the corner for both.
// Double-click a handle to reset it.
const MIN_WIDTH = 320;
const MIN_STAGE = 180;
const MIN_DETAILS = 96;
const HEADER_HEIGHT = 53; // 52px header plus its border
const layout = ref<HTMLElement>();
const layoutHeight = ref(0);
const stageHeight = computed(() => {
  const h = layoutHeight.value - HEADER_HEIGHT;
  if (h <= 0) return 0;
  return Math.round(Math.min(Math.max(view.stageShare * h, MIN_STAGE), h - MIN_DETAILS));
});

let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => (layoutHeight.value = entry.contentRect.height));
  if (layout.value) observer.observe(layout.value);
});
onBeforeUnmount(() => observer?.disconnect());
function watchLayout(el: unknown) {
  if (el instanceof HTMLElement && el !== layout.value) {
    layout.value = el;
    observer?.disconnect();
    observer?.observe(el);
  }
}

type Axis = "x" | "y" | "xy";
let resizing: { axis: Axis; x: number; y: number; width: number; height: number } | null = null;
/** The axis being dragged, to light up the dividers it moves. */
const dragging = ref<Axis | null>(null);

function maxWidth() {
  // A compact screen's query panel slides over rather than taking room.
  const query = view.queryOpen && !compact.value ? QUERY_WIDTH : 0;
  return Math.max(MIN_WIDTH, window.innerWidth - query - MIN_GALLERY);
}

function startResize(event: PointerEvent, axis: Axis) {
  dragging.value = axis;
  resizing = {
    axis,
    x: event.clientX,
    y: event.clientY,
    width: view.inspectorWidth,
    height: stageHeight.value,
  };
  (event.target as HTMLElement).setPointerCapture(event.pointerId);
}

function onResize(event: PointerEvent) {
  if (!resizing) return;
  if (resizing.axis !== "y") {
    const width = resizing.width + resizing.x - event.clientX;
    view.inspectorWidth = Math.round(Math.min(Math.max(width, MIN_WIDTH), maxWidth()));
  }
  const room = layoutHeight.value - HEADER_HEIGHT;
  if (resizing.axis !== "x" && room > 0) {
    const height = resizing.height + event.clientY - resizing.y;
    view.stageShare = Math.min(Math.max(height / room, 0.15), 0.95);
  }
}

function endResize() {
  resizing = null;
  dragging.value = null;
}

function reset(axis: Axis) {
  if (axis !== "y") view.inspectorWidth = DEFAULT_INSPECTOR_WIDTH;
  if (axis !== "x") view.stageShare = DEFAULT_STAGE_SHARE;
}
</script>

<template>
  <aside
    class="inspector"
    :class="{
      'moving-x': dragging === 'x' || dragging === 'xy',
      'moving-y': dragging === 'y' || dragging === 'xy',
    }"
  >
    <div
      class="splitter"
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize; double-click to reset"
      @pointerdown.prevent="startResize($event, 'x')"
      @pointermove="onResize"
      @pointerup="endResize"
      @pointercancel="endResize"
      @dblclick="reset('x')"
    />
    <div v-if="anchor" :ref="watchLayout" class="layout">
      <header v-if="!loc">
        <span class="swatch frame-swatch" />
        <h2 class="title">
          <span class="name">Frame</span> <span class="sub">{{ plural(siblings.length, "box", "boxes") }}</span>
        </h2>
        <div class="status">
          <span v-if="verifiedHere" class="pill verified">
            <Icon name="check" :size="12" /> {{ verifiedHere }} verified
          </span>
        </div>
      </header>
      <header v-else>
        <span class="swatch" :style="{ background: conceptColor(loc.concept) }" />
        <h2 class="title" :title="labelOf(loc)">
          <span class="name">{{ loc.concept }}</span>
          <span v-if="loc.part !== 'self'" class="sub">{{ loc.part }}</span>
        </h2>
        <div class="status">
          <span v-if="loc.verifier" class="pill verified"><Icon name="check" :size="12" /> {{ loc.verifier }}</span>
          <span v-else class="pill">Unverified</span>
          <span v-if="loc.training" class="pill training"><Icon name="train" :size="12" /> Training</span>
          <span
            v-if="!results.inPage.has(loc.uuid)"
            class="pill"
            title="On this frame, but not among the boxes your query loaded"
          >
            Off page
          </span>
        </div>
      </header>

      <FrameTraining :source-id="anchor.source_id" />
      <div class="stage" :style="{ height: `${stageHeight}px` }">
        <FrameView :anchor="anchor" :active="loc" :boxes="siblings" />
      </div>
      <div
        class="hsplit"
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize; double-click to reset"
        @pointerdown.prevent="startResize($event, 'y')"
        @pointermove="onResize"
        @pointerup="endResize"
        @pointercancel="endResize"
        @dblclick="reset('y')"
      >
        <div
          class="corner"
          title="Drag to resize both ways"
          @pointerdown.prevent.stop="startResize($event, 'xy')"
          @pointermove="onResize"
          @pointerup="endResize"
          @pointercancel="endResize"
          @dblclick.stop="reset('xy')"
        />
      </div>

      <div class="scroll">
        <ProposalPanel v-if="proposals.sourceId === anchor.source_id" />
        <section v-if="mix.length" class="mix">
          <span class="eyebrow">{{ selection.count }} selected</span>
          <div class="chips">
            <span v-for="[label, n] in mix.slice(0, 8)" :key="label" class="chip">
              {{ label }} <span class="faint">{{ n }}</span>
            </span>
            <span v-if="mix.length > 8" class="chip faint">+{{ mix.length - 8 }} more</span>
          </div>
        </section>

        <ObservationPanel v-if="loc" :loc="loc" />
        <SuggestionPanel v-if="loc" :loc="loc" />

        <section>
          <span class="eyebrow">
            <Icon :name="anchor.source_kind === 'video' ? 'video' : 'image'" :size="12" />
            {{ anchor.source_kind === "video" ? "Video frame" : "Still image" }}
            <template v-if="siblings.length > 1"> &middot; {{ siblings.length }} boxes</template>
          </span>
          <dl>
            <template v-for="[k, v] in details" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="media">
          <span class="eyebrow">Media</span>
          <div class="media">
            <a class="btn sm ghost" :href="media.url" target="_blank" rel="noopener">
              <Icon :name="media.kind === 'video' ? 'video' : 'image'" :size="13" />
              {{ media.kind === "video" ? `Open video at ${media.at}` : "Open image" }}
            </a>
            <button v-if="media.kind === 'video'" class="btn sm ghost" @click="playing = !playing">
              <Icon name="play" :size="12" /> {{ playing ? "Hide player" : "Play here" }}
            </button>
          </div>
          <video
            v-if="playing && media.kind === 'video'"
            class="player"
            :src="media.url"
            controls
            autoplay
            muted
            preload="metadata"
          />
        </section>

        <section>
          <span class="eyebrow">Identifiers</span>
          <dl class="ids">
            <template v-for="[k, v] in ids" :key="k">
              <dt>{{ k }}</dt>
              <dd>
                <button class="copy mono" :title="`Copy ${k.toLowerCase()} UUID`" @click="copy(v)">
                  {{ v }} <Icon name="copy" :size="12" />
                </button>
              </dd>
            </template>
          </dl>
        </section>

        <section v-if="loc">
          <details class="raw">
            <summary>Box data</summary>
            <pre>{{ raw }}</pre>
          </details>
        </section>
      </div>
    </div>

    <div v-else class="empty">
      <Icon name="focus" :size="22" />
      <p>Select a box to see its frame, edit it, and view its details.</p>
    </div>
  </aside>
</template>

<style scoped>
.inspector {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--line);
  background: var(--bg-panel);
}
.splitter {
  position: absolute;
  z-index: 5;
  top: 0;
  bottom: 0;
  left: -4px;
  width: 8px;
  cursor: col-resize;
  touch-action: none;
}
.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  background: transparent;
  transition: background 0.15s;
}
/* The corner moves both dividers, so it lights up both. */
.splitter:hover::after,
.moving-x .splitter::after,
.inspector:has(.corner:hover) .splitter::after {
  background: var(--accent);
}
/* One fixed-height line, whatever the box: switching boxes never shifts
   the frame below. */
header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
}
.swatch {
  flex: none;
  width: 10px;
  height: 28px;
  border-radius: 3px;
}
/* The concept gives way before the part does. */
.title {
  display: flex;
  align-items: baseline;
  flex: 1;
  min-width: 0;
}
.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  flex: none;
  margin-left: 8px;
  color: var(--text-dim);
  font-size: 13px;
  font-weight: 500;
}
h2 {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
}
.status {
  display: flex;
  gap: 6px;
  flex: none;
}
.pill {
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  color: var(--text-dim);
  font-size: 12px;
}
.pill.verified {
  border-color: rgba(107, 216, 142, 0.35);
  color: var(--verified);
}
.pill.training {
  border-color: rgba(182, 156, 255, 0.35);
  color: var(--training);
}
.stage {
  display: flex;
  flex: none;
  min-height: 0;
}
.stage :deep(.frame) {
  border-bottom: 0;
}
.hsplit {
  position: relative;
  /* Above the left-edge splitter, so the corner wins where they overlap. */
  z-index: 6;
  flex: none;
  height: 6px;
  margin: -3px 0;
  cursor: row-resize;
  touch-action: none;
}
.hsplit::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 2px;
  height: 2px;
  background: var(--line);
  transition: background 0.15s;
}
.hsplit:hover::after,
.moving-y .hsplit::after {
  background: var(--accent);
}
/* Where gallery, frame and details meet. */
.corner {
  position: absolute;
  z-index: 6;
  top: -6px;
  left: -8px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  cursor: move;
}
.corner::after {
  content: "";
  position: absolute;
  inset: 4px;
  border-radius: 50%;
  background: var(--line-strong);
  opacity: 0;
  transition: opacity 0.15s, background 0.15s;
}
.hsplit:hover .corner::after,
.inspector:has(.splitter:hover) .corner::after {
  opacity: 1;
}
.corner:hover::after,
.moving-x.moving-y .corner::after {
  opacity: 1;
  background: var(--accent);
}
.media {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.media .btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  text-decoration: none;
}
.player {
  width: 100%;
  margin-top: 6px;
  border-radius: var(--radius-sm);
  background: #000;
}
.raw summary {
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
}
.raw pre {
  margin: 6px 0 0;
  padding: 8px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  color: var(--text-dim);
  font: 11.5px/1.5 var(--mono);
}
.frame-swatch {
  background: var(--line-strong);
}
.layout {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0 80px;
}
section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
}
.eyebrow {
  display: flex;
  align-items: center;
  gap: 5px;
}
dl {
  display: grid;
  grid-template-columns: 116px minmax(0, 1fr);
  gap: 5px 10px;
  margin: 0;
}
dt {
  color: var(--text-faint);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-dim);
  text-align: left;
  cursor: pointer;
  font-size: 11.5px;
}
.copy:hover {
  color: var(--accent-strong);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.chip {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-raised);
  border: 1px solid var(--line);
  font-size: 12px;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  padding: 32px;
  color: var(--text-faint);
  text-align: center;
}
</style>
