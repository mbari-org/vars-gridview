<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { m3 } from "@/backend/connection";
import { loadFrame } from "@/backend/frames";
import type { Box, Localization } from "@/api/types";
import Icon from "@/components/Icon.vue";
import {
  boxesAt,
  boxFromCorners,
  constrainView,
  fitWidth,
  HANDLE_CURSOR,
  HANDLES,
  handlePoint,
  moveBox,
  nextUnder,
  resizeBox,
  sameBox,
  viewAround,
  zoomAt,
  type Handle,
  type Rect,
} from "@/lib/boxes";
import { conceptColor } from "@/lib/color";
import { isTyping, primaryModifier } from "@/lib/keys";
import { labelOf, plural } from "@/lib/labels";
import type { Modifier } from "@/lib/selection";
import { load, save } from "@/lib/storage";
import { useEdits } from "@/stores/edits";
import { useIdentity } from "@/stores/identity";
import { useMenu } from "@/stores/menu";
import { usePrefs } from "@/stores/prefs";
import { useProposals } from "@/stores/proposals";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useStage } from "@/stores/stage";
import { useView } from "@/stores/view";

/**
 * The stage: one frame with every box on it. The focused box can be moved
 * and resized; any other box is a click away from being selected; the
 * draw tool adds new boxes. Boxes that are not on the current page are
 * dashed, so the page's own stay easy to pick out.
 */
const props = defineProps<{
  /** Any box on the frame: says which frame, and how it is scaled. */
  anchor: Localization;
  /** The focused box, editable on the stage; none when a whole frame is. */
  active: Localization | null;
  boxes: Localization[];
}>();

const edits = useEdits();
const results = useResults();
const selection = useSelection();
const stage = useStage();
const gallery = useView();
const menu = useMenu();
const prefsStore = usePrefs();
const identity = useIdentity();
const proposals = useProposals();
const svg = ref<SVGSVGElement>();
const status = ref<"loading" | "ready" | "error">("loading");
const frame = ref({ w: 0, h: 0 }); // in box (source) pixels
const view = ref<Rect>({ x: 0, y: 0, w: 1, h: 1 });
const viewport = ref({ w: 1, h: 1 });
const draft = ref<Box | null>(null);
const sketch = ref<Box | null>(null); // a box being drawn
const autoZoom = ref<boolean>(load("autoZoom", false));
watch(autoZoom, (v) => save("autoZoom", v));

// Shown dashed until the server has it; edits queue, so dragging stays live.
const saving = computed(() => !!props.active && edits.pending.has(props.active.uuid));
const src = ref("");
// Loaded in the browser: the image host for stills, Beholder for video.
watch(
  () => [props.anchor.source_id, prefsStore.prefs.fxColor] as const,
  async ([sourceId, color]) => {
    src.value = "";
    status.value = "loading";
    try {
      const loaded = await loadFrame(m3(), props.anchor, null, color);
      if (props.anchor.source_id === sourceId) src.value = loaded.url;
    } catch {
      if (props.anchor.source_id === sourceId) status.value = "error";
    }
  },
  { immediate: true },
);
const box = computed(() => draft.value ?? props.active?.box ?? null);
/** Source pixels per screen pixel (meet scaling uses the larger ratio). */
const unit = computed(() => Math.max(view.value.w / viewport.value.w, view.value.h / viewport.value.h));
const others = computed(() => props.boxes.filter((b) => b.uuid !== props.active?.uuid));
/** Something on this frame is selected, so the rest step back a little. */
const anySelected = computed(() => props.boxes.some((b) => selection.selected.has(b.uuid)));
const offPage = computed(() => props.boxes.filter((b) => !results.inPage.has(b.uuid)).length);
const dirty = computed(
  () => draft.value !== null && !!props.active && !sameBox(draft.value, props.active.box),
);
const drafts = computed(() => edits.drafts.filter((d) => d.sourceId === props.anchor.source_id));
/** The drawn box waiting for its label. */
const naming = computed(() =>
  edits.dialog?.kind === "create" && edits.dialog.sourceId === props.anchor.source_id
    ? edits.dialog.box
    : null,
);
const outline = computed(() => sketch.value ?? naming.value);
const frameIndex = computed(() => gallery.frames.findIndex((f) => f.sourceId === props.anchor.source_id));
const loadingAll = computed(() => stage.loading.has(props.anchor.source_id));
const missingAll = computed(() => stage.failed.has(props.anchor.source_id));

// Every frame opened shows all of its boxes, not only the page's.
watch(
  () => props.anchor.source_id,
  (sourceId) => stage.ensure(sourceId),
  { immediate: true },
);

/** Object proposals on this frame, while they are being reviewed. */
const proposing = computed(() => proposals.sourceId === props.anchor.source_id);
// Proposals belong to their frame: moving on drops them.
watch(
  () => props.anchor.source_id,
  (sourceId) => {
    if (proposals.sourceId && proposals.sourceId !== sourceId) proposals.close();
  },
);
function toggleProposals() {
  if (proposing.value) proposals.close();
  else proposals.run(props.anchor);
}

const aspect = computed(() => viewport.value.w / viewport.value.h || 1);

/** Every view change goes through here, so the frame stays in view. */
function setView(next: Rect) {
  if (!frame.value.w || !frame.value.h) {
    view.value = next;
    return;
  }
  view.value = constrainView(next, aspect.value, frame.value.w, frame.value.h);
}

// A resized panel keeps the view valid (and fitted if it was).
watch(aspect, () => setView(view.value));

/** Zoomed in enough that part of the frame is off screen. */
const zoomedIn = computed(
  () =>
    status.value === "ready" &&
    view.value.w < fitWidth(aspect.value, frame.value.w, frame.value.h) * 0.98 &&
    (view.value.w < frame.value.w * 0.98 || view.value.h < frame.value.h * 0.98),
);

// The minimap: the whole frame small, with the visible part outlined.
// Clicking or dragging on it moves the view there.
const MINIMAP_WIDTH = 168;
const minimapHeight = computed(() =>
  frame.value.w ? Math.round((MINIMAP_WIDTH * frame.value.h) / frame.value.w) : 0,
);
let mapDrag = false;

function fromMinimap(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement;
  const r = el.getBoundingClientRect();
  const x = ((event.clientX - r.left) / r.width) * frame.value.w;
  const y = ((event.clientY - r.top) / r.height) * frame.value.h;
  setView({ ...view.value, x: x - view.value.w / 2, y: y - view.value.h / 2 });
}

function onMinimapDown(event: PointerEvent) {
  if (event.button !== 0) return;
  mapDrag = true;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  fromMinimap(event);
}

function onMinimapMove(event: PointerEvent) {
  if (mapDrag) fromMinimap(event);
}

function fit() {
  setView({ x: 0, y: 0, w: frame.value.w || 1, h: frame.value.h || 1 });
}

/** Zoom to the focused box; with a whole frame, to its selected boxes. */
function zoomToBox() {
  const chosen = props.boxes.filter((b) => selection.selected.has(b.uuid)).map((b) => b.box);
  const target = box.value ?? (chosen.length ? spanning(chosen) : null);
  if (!target) return fit();
  setView(viewAround(target, aspect.value, frame.value.w, frame.value.h));
}

function spanning(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

function onImageLoad(event: Event) {
  const img = event.target as SVGImageElement;
  // naturalWidth isn't on SVGImageElement; read it through a probe image.
  const probe = new Image();
  probe.onload = () => {
    frame.value = {
      w: probe.naturalWidth * props.anchor.scale[0],
      h: probe.naturalHeight * props.anchor.scale[1],
    };
    status.value = "ready";
    if (autoZoom.value) zoomToBox();
    else fit();
  };
  probe.src = img.href.baseVal;
}

watch(src, () => {
  status.value = "loading";
  draft.value = null;
  sketch.value = null;
});
watch(
  () => props.active?.uuid,
  () => {
    draft.value = null;
    if (status.value === "ready" && autoZoom.value) zoomToBox();
  },
);
// A new box from elsewhere (undo, the server rolling back) ends the draft.
watch(
  () => props.active?.box,
  () => {
    if (!drag) draft.value = null;
  },
);

let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    viewport.value = { w: entry.contentRect.width || 1, h: entry.contentRect.height || 1 };
  });
  observer.observe(svg.value!);
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", onKey);
});

function onKey(event: KeyboardEvent) {
  if (edits.dialog || isTyping(event) || event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "f") fit();
  else if (key === "z") zoomToBox();
  else if (key === "b") stage.drawing = !stage.drawing;
  else if (key === "p" && proposals.available) toggleProposals();
  else if (event.key === "Escape" && (draft.value || sketch.value || stage.drawing || proposing.value)) {
    // Esc backs out one step at a time: a drag, the draw tool, proposals.
    if (draft.value || sketch.value) draft.value = sketch.value = null;
    else if (stage.drawing) stage.drawing = false;
    else proposals.close();
    event.stopImmediatePropagation();
  } else return;
  event.preventDefault();
}

function toFrame(event: PointerEvent | WheelEvent): [number, number] {
  const ctm = svg.value!.getScreenCTM();
  if (!ctm) return [0, 0];
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
  return [p.x, p.y];
}

function onWheel(event: WheelEvent) {
  if (status.value !== "ready") return;
  const [px, py] = toFrame(event);
  const factor = Math.exp(Math.max(-1, Math.min(1, event.deltaY * 0.0015)));
  const next = zoomAt(view.value, factor, px, py);
  // In to 24 source pixels across; out only as far as the whole frame.
  if (next.w >= 24) setView(next);
}

type Drag = { screen: [number, number]; at: [number, number]; modifier: Modifier } & (
  | { mode: "pan"; view: Rect }
  | { mode: "draw"; start: [number, number] }
  | { mode: "move" | "resize"; handle?: Handle; start: [number, number]; box: Box }
);
let drag: Drag | null = null;
/** "2 of 3 here" after a click lands on overlapping boxes. */
const cycleHint = ref<{ x: number; y: number; text: string } | null>(null);
let hintTimer: ReturnType<typeof setTimeout> | undefined;

function capture(event: PointerEvent) {
  svg.value!.setPointerCapture(event.pointerId);
}

/**
 * A press on the frame. The draw tool draws; a drag on the focused box
 * moves it; any other drag pans. A click without dragging selects what is
 * under the pointer, cycling through overlapping boxes (see clickAt).
 */
// Two fingers pinch to zoom about the point between them; one finger pans,
// draws or moves as the mouse does.
const touches = new Map<number, [number, number]>();
let pinch: { dist: number; view: Rect; at: [number, number] } | null = null;

function spread(): { dist: number; mid: { clientX: number; clientY: number } } {
  const [a, b] = [...touches.values()];
  return {
    dist: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
    mid: { clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 },
  };
}

function startPinch(event: PointerEvent) {
  drag = null;
  draft.value = sketch.value = null;
  const { dist, mid } = spread();
  pinch = { dist, view: { ...view.value }, at: toFrame(mid as PointerEvent) };
  capture(event);
}

function onPress(event: PointerEvent) {
  if (event.pointerType === "touch") {
    touches.set(event.pointerId, [event.clientX, event.clientY]);
    if (touches.size === 2 && status.value === "ready") return startPinch(event);
    if (touches.size > 2) return;
  }
  if (event.button !== 0 || status.value !== "ready") return;
  const at = toFrame(event);
  const press = { screen: [event.clientX, event.clientY] as [number, number], at, modifier: modifierOf(event) };
  if (stage.drawing) {
    drag = { ...press, mode: "draw", start: at };
    sketch.value = null;
  } else if (box.value && props.active && press.modifier === "none" && boxesAt(at, [{ box: box.value }]).length) {
    drag = { ...press, mode: "move", start: at, box: { ...box.value } };
  } else {
    drag = { ...press, mode: "pan", view: { ...view.value } };
  }
  capture(event);
}

/** Select the box under a click; clicking the focused box again picks the next one under it. */
function clickAt(event: PointerEvent, at: [number, number], modifier: Modifier) {
  const hits = boxesAt(at, props.boxes).map((b) => b.uuid);
  const target = nextUnder(hits, props.active?.uuid ?? null);
  if (!target) return;
  selection.pick(target, modifier);
  clearTimeout(hintTimer);
  if (hits.length > 1) {
    const r = (event.currentTarget as Element | null)?.getBoundingClientRect() ?? svg.value!.getBoundingClientRect();
    cycleHint.value = {
      x: event.clientX - r.left,
      y: event.clientY - r.top,
      text: `${hits.indexOf(target) + 1} of ${hits.length} here · click again for the next`,
    };
    hintTimer = setTimeout(() => (cycleHint.value = null), 1400);
  } else {
    cycleHint.value = null;
  }
}

function modifierOf(event: PointerEvent): Modifier {
  if (event.shiftKey) return "range-add";
  if (primaryModifier(event)) return "toggle";
  return "none";
}

/** Right-click a box: its actions (it joins the selection if it wasn't in it). */
function onMenu(event: MouseEvent) {
  if (stage.drawing || status.value !== "ready") return;
  const at = toFrame(event as PointerEvent);
  const hit = boxesAt(at, props.boxes)[0];
  if (!hit) return;
  if (!selection.selected.has(hit.uuid)) selection.pick(hit.uuid);
  menu.open(event);
}

/** A resize handle of the focused box. */
function startResize(event: PointerEvent, handle: Handle) {
  if (event.button !== 0 || stage.drawing || !props.active || !box.value) return;
  event.stopPropagation();
  const at = toFrame(event);
  drag = {
    screen: [event.clientX, event.clientY],
    at,
    modifier: "none",
    mode: "resize",
    handle,
    start: at,
    box: { ...box.value },
  };
  capture(event);
}

function onMove(event: PointerEvent) {
  if (touches.has(event.pointerId)) touches.set(event.pointerId, [event.clientX, event.clientY]);
  if (pinch && touches.size >= 2) {
    const next = zoomAt(pinch.view, pinch.dist / spread().dist, pinch.at[0], pinch.at[1]);
    if (next.w >= 24) setView(next);
    return;
  }
  if (!drag) return;
  if (drag.mode === "pan") {
    const dx = (event.clientX - drag.screen[0]) * unit.value;
    const dy = (event.clientY - drag.screen[1]) * unit.value;
    setView({ ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy });
    return;
  }
  const point = toFrame(event);
  const { w, h } = frame.value;
  if (drag.mode === "draw") {
    sketch.value = boxFromCorners(drag.start, point, w, h);
    return;
  }
  const dx = point[0] - drag.start[0];
  const dy = point[1] - drag.start[1];
  draft.value =
    drag.mode === "move"
      ? moveBox(drag.box, dx, dy, w, h)
      : resizeBox(drag.box, drag.handle!, dx, dy, w, h);
}

function onUp(event: PointerEvent) {
  touches.delete(event.pointerId);
  if (pinch) {
    // The finger left after a pinch neither pans nor taps.
    if (touches.size < 2) pinch = null;
    if (svg.value?.hasPointerCapture(event.pointerId)) svg.value.releasePointerCapture(event.pointerId);
    return;
  }
  const finished = drag;
  drag = null;
  if (svg.value?.hasPointerCapture(event.pointerId)) svg.value.releasePointerCapture(event.pointerId);
  if (!finished) return;
  if (finished.mode === "draw") {
    const drawn = sketch.value;
    sketch.value = null;
    // A click, or a sliver, is not a box.
    if (drawn && drawn.width >= 3 * unit.value && drawn.height >= 3 * unit.value) {
      edits.dialog = { kind: "create", sourceId: props.anchor.source_id, box: drawn };
    }
    return;
  }
  // Barely moved: a click, not a drag.
  const travel = Math.hypot(event.clientX - finished.screen[0], event.clientY - finished.screen[1]);
  if (travel < 4 && finished.mode !== "resize") {
    draft.value = null;
    if (finished.mode === "pan") setView(finished.view);
    clickAt(event, finished.at, finished.modifier);
    return;
  }
  if (finished.mode !== "pan" && dirty.value) commit();
}

function commit() {
  if (!draft.value) return;
  // The edit shows the new box at once; a failure puts the old one back.
  if (props.active) edits.moveBox(props.active.uuid, draft.value);
  draft.value = null;
}

const handles = computed(() =>
  HANDLES.map((h) => {
    const [x, y] = handlePoint(box.value!, h);
    return { h, x, y };
  }),
);
const labelSize = computed(() => 12 * unit.value);
</script>

<template>
  <div class="frame">
    <svg
      ref="svg"
      class="canvas"
      :viewBox="`${view.x} ${view.y} ${view.w} ${view.h}`"
      preserveAspectRatio="xMidYMid meet"
      :class="{ ready: status === 'ready', drawing: stage.drawing }"
      @wheel.prevent="onWheel"
      @pointerdown="onPress"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @contextmenu.prevent="onMenu"
    >
      <image
        v-if="src"
        :key="src"
        :href="src"
        x="0"
        y="0"
        :width="frame.w || 1"
        :height="frame.h || 1"
        preserveAspectRatio="none"
        :style="{ filter: prefsStore.imageFilter || undefined }"
        @load="onImageLoad"
        @error="status = 'error'"
      />
      <g v-if="status === 'ready'">
        <g
          v-for="o in others"
          :key="o.uuid"
          class="other"
          :class="{
            selected: selection.selected.has(o.uuid),
            quiet: anySelected && !selection.selected.has(o.uuid),
            context: !results.inPage.has(o.uuid),
            pending: edits.pending.has(o.uuid),
          }"
        >
          <rect
            :x="o.box.x"
            :y="o.box.y"
            :width="o.box.width"
            :height="o.box.height"
            :stroke="conceptColor(o.concept)"
            :fill="conceptColor(o.concept)"
          />
          <text :x="o.box.x" :y="o.box.y - 4 * unit" :font-size="labelSize" :fill="conceptColor(o.concept)">
            {{ labelOf(o) }}{{ identity.of(o) ? ` #${identity.of(o)}` : "" }}
          </text>
        </g>
        <g v-if="active && box" class="focused" :class="{ saving, context: !results.inPage.has(active.uuid) }">
          <rect
            class="body"
            :x="box.x"
            :y="box.y"
            :width="box.width"
            :height="box.height"
            :stroke="conceptColor(active.concept)"
          />
          <text :x="box.x" :y="box.y - 5 * unit" :font-size="labelSize * 1.1" :fill="conceptColor(active.concept)">
            {{ labelOf(active) }}{{ identity.of(active) ? ` #${identity.of(active)}` : "" }}
          </text>
          <template v-if="!stage.drawing">
            <rect
              v-for="hp in handles"
              :key="hp.h"
              class="handle"
              :x="hp.x - 4 * unit"
              :y="hp.y - 4 * unit"
              :width="8 * unit"
              :height="8 * unit"
              :style="{ cursor: HANDLE_CURSOR[hp.h] }"
              @pointerdown="startResize($event, hp.h)"
            />
          </template>
        </g>
        <g v-if="proposing" class="proposals" :class="{ inert: stage.drawing }">
          <g
            v-for="p in proposals.proposals"
            :key="p.key"
            class="proposal"
            :class="{ hot: proposals.hovered === p.key, weak: p.weak, unlabeled: !p.label }"
            @pointerdown.stop.prevent="edits.dialog = { kind: 'proposal', key: p.key }"
            @pointerenter="proposals.hovered = p.key"
            @pointerleave="proposals.hovered === p.key && (proposals.hovered = null)"
          >
            <rect
              :x="p.box.x"
              :y="p.box.y"
              :width="p.box.width"
              :height="p.box.height"
              :stroke="p.label ? conceptColor(p.label) : undefined"
            />
            <text :x="p.box.x" :y="p.box.y - 4 * unit" :font-size="labelSize" :fill="p.label ? conceptColor(p.label) : undefined">
              {{ p.label ?? "?" }}{{ p.weak ? "?" : "" }} {{ p.confidence.toFixed(2) }}
            </text>
          </g>
        </g>
        <rect
          v-for="d in drafts"
          :key="d.id"
          class="new saving"
          :x="d.box.x"
          :y="d.box.y"
          :width="d.box.width"
          :height="d.box.height"
        />
        <rect
          v-if="outline"
          class="new"
          :x="outline.x"
          :y="outline.y"
          :width="outline.width"
          :height="outline.height"
        />
      </g>
    </svg>

    <div v-if="status === 'loading'" class="overlay"><Icon name="spinner" :size="22" /></div>
    <div v-else-if="status === 'error'" class="overlay">
      <Icon name="image" :size="22" />
      <span>Could not load this frame</span>
    </div>
    <Transition name="fade">
      <div
        v-if="zoomedIn"
        class="minimap"
        :style="{ width: `${MINIMAP_WIDTH}px`, height: `${minimapHeight}px` }"
        title="Click or drag to move around"
        @pointerdown.stop="onMinimapDown"
        @pointermove="onMinimapMove"
        @pointerup="mapDrag = false"
        @pointercancel="mapDrag = false"
        @wheel.prevent
      >
        <svg :viewBox="`0 0 ${frame.w} ${frame.h}`" preserveAspectRatio="none">
          <image :href="src" x="0" y="0" :width="frame.w" :height="frame.h" preserveAspectRatio="none" />
          <rect
            v-for="b in boxes"
            :key="b.uuid"
            class="mini-box"
            :x="b.box.x"
            :y="b.box.y"
            :width="b.box.width"
            :height="b.box.height"
            :stroke="conceptColor(b.concept)"
          />
          <path
            class="mini-shade"
            fill-rule="evenodd"
            :d="`M0 0H${frame.w}V${frame.h}H0Z M${view.x} ${view.y}h${view.w}v${view.h}h${-view.w}Z`"
          />
          <rect class="mini-view" :x="view.x" :y="view.y" :width="view.w" :height="view.h" />
        </svg>
      </div>
    </Transition>
    <Transition name="fade">
      <div v-if="cycleHint" class="cycle" :style="{ left: `${cycleHint.x}px`, top: `${cycleHint.y}px` }">
        {{ cycleHint.text }}
      </div>
    </Transition>
    <div v-if="stage.drawing && status === 'ready'" class="hint">
      Drag to draw a box <kbd>Esc</kbd> to stop
    </div>
    <div v-else-if="proposing && proposals.status === 'running'" class="hint">
      <Icon name="spinner" :size="12" /> Finding objects...
    </div>
    <div v-else-if="proposing && proposals.status === 'ready'" class="hint">
      Click a proposal to relabel it <kbd>Esc</kbd> to stop
    </div>

    <div class="controls">
      <div class="nav">
        <button
          class="btn ghost icon sm"
          title="Previous frame (K)"
          :disabled="frameIndex <= 0"
          @click="selection.stepFrame(-1)"
        >
          <Icon name="left" :size="14" />
        </button>
        <span class="mono dim" title="Frame in this page">
          {{ frameIndex >= 0 ? `${frameIndex + 1}/${gallery.frames.length}` : "–" }}
        </span>
        <button
          class="btn ghost icon sm"
          title="Next frame (J)"
          :disabled="frameIndex < 0 || frameIndex >= gallery.frames.length - 1"
          @click="selection.stepFrame(1)"
        >
          <Icon name="right" :size="14" />
        </button>
      </div>
      <div class="segmented">
        <button :class="{ on: !autoZoom }" title="Show whole frame (F)" @click="autoZoom = false; fit()">
          <Icon name="fit" :size="14" /> Frame
        </button>
        <button :class="{ on: autoZoom }" title="Zoom to box (Z)" @click="autoZoom = true; zoomToBox()">
          <Icon name="focus" :size="14" /> Box
        </button>
      </div>
      <button
        class="btn sm draw"
        :class="{ on: stage.drawing }"
        title="Draw new boxes (B)"
        @click="stage.drawing = !stage.drawing"
      >
        <Icon name="draw" :size="14" /> Draw
      </button>
      <button
        v-if="proposals.available"
        class="btn sm draw"
        :class="{ on: proposing }"
        :disabled="status !== 'ready'"
        title="Propose boxes with the object detector (P)"
        @click="toggleProposals"
      >
        <Icon :name="proposing && proposals.status === 'running' ? 'spinner' : 'sparkle'" :size="14" /> Propose
      </button>
      <span class="boxes dim">
        <Icon v-if="loadingAll" name="spinner" :size="12" />
        {{ plural(boxes.length, "box", "boxes") }}
        <template v-if="offPage"> · {{ offPage }} off page</template>
        <span v-if="missingAll" class="warn" title="Only this page's boxes are shown">· others unavailable</span>
      </span>
      <span v-if="saving" class="saving-note"><Icon name="spinner" :size="13" /> Saving</span>
      <span v-else-if="dirty" class="faint end">Release to save, Esc to cancel</span>
      <span v-else-if="box" class="mono faint end">
        {{ box.width }} x {{ box.height }} at {{ box.x }}, {{ box.y }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.frame {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  background: #050809;
  border-bottom: 1px solid var(--line);
}
.canvas {
  flex: 1;
  min-height: 0;
  width: 100%;
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.canvas:active {
  cursor: grabbing;
}
.canvas.drawing,
.canvas.drawing .other rect,
.canvas.drawing .body {
  cursor: crosshair;
}
image {
  image-rendering: auto;
}
.other rect {
  fill-opacity: 0;
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
  stroke-opacity: 0.8;
  cursor: pointer;
}
.other:hover rect {
  stroke-opacity: 1;
  stroke-width: 2.5;
}
.other text {
  opacity: 0.85;
}
/* Not on this page: there for context, quieter until you reach for it. */
.other.context rect {
  stroke-dasharray: 5 4;
  stroke-opacity: 0.55;
}
.other.context text {
  opacity: 0.5;
}
.other.context:hover rect {
  stroke-opacity: 1;
}
.other.context:hover text {
  opacity: 1;
}
/* Selected boxes keep their concept color, drawn heavier and tinted. */
.other.selected rect {
  fill-opacity: 0.16;
  stroke-width: 3;
  stroke-opacity: 1;
}
.other.quiet rect {
  stroke-opacity: 0.45;
}
.other.quiet text {
  opacity: 0.55;
}
.other.pending rect,
.saving .body {
  stroke-dasharray: 6 4;
}
text {
  font-family: var(--font);
  font-weight: 600;
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.85);
  stroke-width: 3px;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
.focused .body {
  fill: rgba(255, 255, 255, 0.04);
  stroke-width: 2.5;
  vector-effect: non-scaling-stroke;
  cursor: move;
}
.focused.context .body {
  stroke-dasharray: 8 3;
}
.handle {
  fill: #fff;
  stroke: rgba(0, 0, 0, 0.7);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.saving .handle {
  display: none;
}
.new {
  fill: rgba(63, 208, 201, 0.12);
  stroke: var(--accent);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
.proposal rect {
  fill: transparent;
  stroke-width: 1.5;
  stroke-dasharray: 5 3;
  vector-effect: non-scaling-stroke;
  cursor: pointer;
}
.proposal.weak rect {
  stroke-dasharray: 2 3;
}
.proposal.hot rect,
.proposal:hover rect {
  stroke-width: 3;
  fill: rgba(255, 255, 255, 0.06);
}
.proposal.unlabeled rect {
  stroke: var(--text-dim);
}
.proposal.unlabeled text {
  fill: var(--text-dim);
}
.proposal text {
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.7);
  stroke-width: 3px;
  pointer-events: none;
}
.proposals.inert {
  pointer-events: none;
}
.new.saving {
  stroke-dasharray: 6 4;
  animation: march 0.6s linear infinite;
}
@keyframes march {
  to {
    stroke-dashoffset: -10;
  }
}
.overlay {
  position: absolute;
  inset: 0 0 44px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-faint);
  pointer-events: none;
}
.minimap {
  position: absolute;
  z-index: 3;
  top: 10px;
  right: 10px;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: #050809;
  box-shadow: var(--shadow);
  cursor: pointer;
  touch-action: none;
}
.minimap svg {
  display: block;
  width: 100%;
  height: 100%;
}
.mini-box {
  fill: none;
  stroke-width: 1.2;
  vector-effect: non-scaling-stroke;
}
.mini-shade {
  fill: rgba(3, 7, 10, 0.55);
}
.mini-view {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.15s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
.cycle {
  position: absolute;
  z-index: 4;
  transform: translate(12px, 12px);
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(4, 8, 10, 0.88);
  color: var(--text);
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}
.hint {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(4, 8, 10, 0.8);
  color: var(--accent);
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
}
.controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-height: 44px;
  padding: 6px 10px;
  background: var(--bg-panel);
  border-top: 1px solid var(--line);
  font-size: 12px;
}
.nav {
  display: flex;
  align-items: center;
  gap: 2px;
}
.controls .segmented button,
.draw {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.draw.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-strong);
}
.boxes {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.warn {
  color: var(--warn);
}
.end,
.saving-note {
  margin-left: auto;
}
.saving-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
}
</style>
