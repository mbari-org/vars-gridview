<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { frameUrl } from "@/api/client";
import type { Box, Localization } from "@/api/types";
import Icon from "@/components/Icon.vue";
import {
  HANDLE_CURSOR,
  HANDLES,
  handlePoint,
  moveBox,
  resizeBox,
  sameBox,
  viewAround,
  zoomAt,
  type Handle,
  type Rect,
} from "@/lib/boxes";
import { conceptColor } from "@/lib/color";
import { isTyping } from "@/lib/keys";
import { labelOf } from "@/lib/labels";
import { load, save } from "@/lib/storage";
import { useEdits } from "@/stores/edits";

const props = defineProps<{ loc: Localization; boxes: Localization[] }>();
const emit = defineEmits<{ focus: [uuid: string] }>();

const edits = useEdits();
const svg = ref<SVGSVGElement>();
const status = ref<"loading" | "ready" | "error">("loading");
const frame = ref({ w: 0, h: 0 }); // in box (source) pixels
const view = ref<Rect>({ x: 0, y: 0, w: 1, h: 1 });
const viewport = ref({ w: 1, h: 1 });
const draft = ref<Box | null>(null);
const saving = ref(false);
const autoZoom = ref<boolean>(load("autoZoom", false));
watch(autoZoom, (v) => save("autoZoom", v));

const src = computed(() => frameUrl(props.loc.source_id));
const box = computed(() => draft.value ?? props.loc.box);
/** Source pixels per screen pixel (meet scaling uses the larger ratio). */
const unit = computed(() => Math.max(view.value.w / viewport.value.w, view.value.h / viewport.value.h));
const others = computed(() => props.boxes.filter((b) => b.uuid !== props.loc.uuid));
const dirty = computed(() => draft.value !== null && !sameBox(draft.value, props.loc.box));

function fit() {
  view.value = { x: 0, y: 0, w: frame.value.w || 1, h: frame.value.h || 1 };
}

function zoomToBox() {
  const aspect = viewport.value.w / viewport.value.h || 1;
  view.value = viewAround(box.value, aspect, frame.value.w, frame.value.h);
}

function onImageLoad(event: Event) {
  const img = event.target as SVGImageElement;
  // naturalWidth isn't on SVGImageElement; read it through a probe image.
  const probe = new Image();
  probe.onload = () => {
    frame.value = {
      w: probe.naturalWidth * props.loc.scale[0],
      h: probe.naturalHeight * props.loc.scale[1],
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
});
watch(
  () => props.loc.uuid,
  () => {
    draft.value = null;
    if (status.value === "ready" && autoZoom.value) zoomToBox();
  },
);
// The server's answer (saved or rolled back) replaces the draft.
watch(
  () => props.loc.box,
  () => {
    if (!saving.value) draft.value = null;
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
  if (event.key === "f") fit();
  else if (event.key === "z") zoomToBox();
  else if (event.key === "Escape" && draft.value && !saving.value) draft.value = null;
  else return;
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
  const minW = 24;
  const maxW = Math.max(frame.value.w, frame.value.h) * 4;
  if (next.w >= minW && next.w <= maxW) view.value = next;
}

type Drag =
  | { mode: "pan"; start: [number, number]; view: Rect; screen: [number, number]; moved: boolean }
  | { mode: "move" | "resize"; handle?: Handle; start: [number, number]; box: Box; moved: boolean };
let drag: Drag | null = null;

function startPan(event: PointerEvent) {
  if (event.button !== 0) return;
  drag = { mode: "pan", start: [event.clientX, event.clientY], view: { ...view.value }, screen: [event.clientX, event.clientY], moved: false };
  svg.value!.setPointerCapture(event.pointerId);
}

function startEdit(event: PointerEvent, handle?: Handle) {
  if (event.button !== 0 || saving.value) return;
  event.stopPropagation();
  drag = { mode: handle ? "resize" : "move", handle, start: toFrame(event), box: { ...box.value }, moved: false };
  svg.value!.setPointerCapture(event.pointerId);
}

function onMove(event: PointerEvent) {
  if (!drag) return;
  if (drag.mode === "pan") {
    const dx = (event.clientX - drag.screen[0]) * unit.value;
    const dy = (event.clientY - drag.screen[1]) * unit.value;
    drag.moved ||= Math.abs(dx) + Math.abs(dy) > 2 * unit.value;
    view.value = { ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy };
    return;
  }
  const [x, y] = toFrame(event);
  const dx = x - drag.start[0];
  const dy = y - drag.start[1];
  drag.moved ||= Math.abs(dx) + Math.abs(dy) > 1;
  const { w, h } = frame.value;
  draft.value =
    drag.mode === "move"
      ? moveBox(drag.box, dx, dy, w, h)
      : resizeBox(drag.box, drag.handle!, dx, dy, w, h);
}

async function onUp(event: PointerEvent) {
  const finished = drag;
  drag = null;
  if (svg.value?.hasPointerCapture(event.pointerId)) svg.value.releasePointerCapture(event.pointerId);
  if (!finished || finished.mode === "pan" || !dirty.value) return;
  await commit();
}

async function commit() {
  if (!draft.value) return;
  saving.value = true;
  const result = await edits.moveBox(props.loc.uuid, draft.value);
  saving.value = false;
  // Success updates loc.box; failure or a network error leaves the old box.
  if (!result || result.failures.length || sameBox(props.loc.box, draft.value)) draft.value = null;
}

function selectOther(event: PointerEvent, uuid: string) {
  if (event.button !== 0) return;
  event.stopPropagation();
  emit("focus", uuid);
}

const handles = computed(() =>
  HANDLES.map((h) => {
    const [x, y] = handlePoint(box.value, h);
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
      :class="{ ready: status === 'ready' }"
      @wheel.prevent="onWheel"
      @pointerdown="startPan"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
    >
      <image
        :key="src"
        :href="src"
        x="0"
        y="0"
        :width="frame.w || 1"
        :height="frame.h || 1"
        preserveAspectRatio="none"
        @load="onImageLoad"
        @error="status = 'error'"
      />
      <g v-if="status === 'ready'">
        <g v-for="o in others" :key="o.uuid" class="other" @pointerdown="selectOther($event, o.uuid)">
          <rect
            :x="o.box.x"
            :y="o.box.y"
            :width="o.box.width"
            :height="o.box.height"
            :stroke="conceptColor(o.concept)"
          />
          <text :x="o.box.x" :y="o.box.y - 4 * unit" :font-size="labelSize" :fill="conceptColor(o.concept)">
            {{ labelOf(o) }}
          </text>
        </g>
        <g class="focused" :class="{ saving }">
          <rect
            class="body"
            :x="box.x"
            :y="box.y"
            :width="box.width"
            :height="box.height"
            :stroke="conceptColor(loc.concept)"
            @pointerdown="startEdit($event)"
          />
          <text :x="box.x" :y="box.y - 5 * unit" :font-size="labelSize * 1.1" :fill="conceptColor(loc.concept)">
            {{ labelOf(loc) }}
          </text>
          <rect
            v-for="hp in handles"
            :key="hp.h"
            class="handle"
            :x="hp.x - 4 * unit"
            :y="hp.y - 4 * unit"
            :width="8 * unit"
            :height="8 * unit"
            :style="{ cursor: HANDLE_CURSOR[hp.h] }"
            @pointerdown="startEdit($event, hp.h)"
          />
        </g>
      </g>
    </svg>

    <div v-if="status === 'loading'" class="overlay"><Icon name="spinner" :size="22" /></div>
    <div v-else-if="status === 'error'" class="overlay">
      <Icon name="image" :size="22" />
      <span>Could not load this frame</span>
    </div>

    <div class="controls">
      <div class="segmented">
        <button :class="{ on: !autoZoom }" title="Show whole frame (F)" @click="autoZoom = false; fit()">
          <Icon name="fit" :size="14" /> Frame
        </button>
        <button :class="{ on: autoZoom }" title="Zoom to box (Z)" @click="autoZoom = true; zoomToBox()">
          <Icon name="focus" :size="14" /> Box
        </button>
      </div>
      <span class="mono dim geometry">
        {{ box.width }} x {{ box.height }} at {{ box.x }}, {{ box.y }}
      </span>
      <span v-if="saving" class="saving-note"><Icon name="spinner" :size="13" /> Saving</span>
      <span v-else-if="dirty" class="faint">Release to save, Esc to cancel</span>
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
image {
  image-rendering: auto;
}
.other rect {
  fill: transparent;
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
  stroke-opacity: 0.75;
  cursor: pointer;
}
.other:hover rect {
  stroke-opacity: 1;
  stroke-width: 2.5;
}
.other text {
  opacity: 0.85;
  pointer-events: none;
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
.handle {
  fill: #fff;
  stroke: rgba(0, 0, 0, 0.7);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.saving .body {
  stroke-dasharray: 6 4;
}
.saving .handle {
  display: none;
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
.controls {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 0 12px;
  background: var(--bg-panel);
  border-top: 1px solid var(--line);
  font-size: 12px;
}
.controls .segmented button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.geometry {
  margin-left: auto;
}
.saving-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
}
</style>
