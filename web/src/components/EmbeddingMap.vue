<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { tileUrl } from "@/backend/tiles";
import type { Localization } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { primaryModifier } from "@/lib/keys";
import { labelOf, plural } from "@/lib/labels";
import { useAnalysis } from "@/stores/analysis";
import { useEdits } from "@/stores/edits";
import { useMenu } from "@/stores/menu";
import { usePrefs } from "@/stores/prefs";
import { useSelection } from "@/stores/selection";
import { useView } from "@/stores/view";

/**
 * The shown boxes laid out by embedding: look-alikes sit together, so
 * clusters, strays and mixed-up labels stand out. It selects like the grid:
 * click, Ctrl/Shift+click, or Shift+drag an area.
 */
const view = useView();
const analysis = useAnalysis();
const selection = useSelection();
const edits = useEdits();
const prefsStore = usePrefs();
const { prefs } = prefsStore;
const menu = useMenu();

const SIZE = 1000;
const svg = ref<SVGSVGElement>();
const zoom = ref({ x: 0, y: 0, w: SIZE, h: SIZE });
const hover = ref<{ loc: Localization; x: number; y: number } | null>(null);
const band = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

const placed = computed(() =>
  view.visible
    .filter((l) => analysis.layout[l.uuid])
    .map((l) => {
      const [x, y] = analysis.layout[l.uuid];
      return { loc: l, x: 40 + x * (SIZE - 80), y: 40 + y * (SIZE - 80) };
    }),
);
const unplaced = computed(() => view.visible.length - placed.value.length);
const radius = computed(() => Math.max(2.5, 7 * Math.sqrt(zoom.value.w / SIZE)));

/** Concepts on the map, most boxes first. */
const legend = computed(() => {
  const counts = new Map<string, number>();
  for (const p of placed.value) counts.set(p.loc.concept, (counts.get(p.loc.concept) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
});

function arrange() {
  analysis.buildMap(view.visibleIds);
}

// First visit (or a new page) lays the map out.
watch(
  () => [Object.keys(analysis.layout).length, view.groupBy] as const,
  ([n, group]) => {
    if (!n && group === "map" && !analysis.mapping) arrange();
  },
  { immediate: true },
);
// A different model draws a different map.
watch(
  () => prefs.similarityModel,
  () => arrange(),
);

function toMap(event: MouseEvent): [number, number] {
  const ctm = svg.value!.getScreenCTM();
  if (!ctm) return [0, 0];
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
  return [p.x, p.y];
}

function onWheel(event: WheelEvent) {
  const [px, py] = toMap(event);
  const f = Math.exp(Math.max(-1, Math.min(1, event.deltaY * 0.0015)));
  const z = zoom.value;
  const w = Math.min(SIZE, Math.max(40, z.w * f));
  const k = w / z.w;
  zoom.value = { x: px - (px - z.x) * k, y: py - (py - z.y) * k, w, h: w };
}

let drag: { mode: "pan" | "band"; sx: number; sy: number; view: typeof zoom.value; add: boolean } | null = null;

function onDown(event: PointerEvent) {
  if (event.button !== 0) return;
  const [x, y] = toMap(event);
  drag = {
    mode: event.shiftKey ? "band" : "pan",
    sx: event.clientX,
    sy: event.clientY,
    view: { ...zoom.value },
    add: primaryModifier(event),
  };
  if (drag.mode === "band") band.value = { x0: x, y0: y, x1: x, y1: y };
  svg.value!.setPointerCapture(event.pointerId);
}

function onMove(event: PointerEvent) {
  if (!drag) {
    return;
  }
  if (drag.mode === "pan") {
    const r = svg.value!.getBoundingClientRect();
    const scale = drag.view.w / Math.min(r.width, r.height);
    zoom.value = {
      ...drag.view,
      x: drag.view.x - (event.clientX - drag.sx) * scale,
      y: drag.view.y - (event.clientY - drag.sy) * scale,
    };
  } else if (band.value) {
    const [x, y] = toMap(event);
    band.value = { ...band.value, x1: x, y1: y };
  }
}

function onUp(event: PointerEvent) {
  const finished = drag;
  drag = null;
  if (svg.value?.hasPointerCapture(event.pointerId)) svg.value.releasePointerCapture(event.pointerId);
  if (finished?.mode === "band" && band.value) {
    const { x0, y0, x1, y1 } = band.value;
    const [lx, hx, ly, hy] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
    const inside = placed.value.filter((p) => p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy);
    band.value = null;
    if (inside.length) selectMany(inside.map((p) => p.loc.uuid), true);
  }
}

/** Select boxes; *add* keeps what was selected. */
function selectMany(uuids: string[], add: boolean) {
  if (!add) selection.clear();
  for (const uuid of uuids) {
    if (!selection.selected.has(uuid)) selection.click(uuid, "toggle");
  }
}

function onPoint(event: MouseEvent, uuid: string) {
  event.stopPropagation();
  const mod = event.shiftKey ? "range-add" : primaryModifier(event) ? "toggle" : "none";
  selection.click(uuid, mod === "range-add" ? "toggle" : mod);
}

function onPointMenu(event: MouseEvent, uuid: string) {
  if (!selection.selected.has(uuid)) selection.click(uuid);
  menu.open(event);
}

function onHover(event: MouseEvent, loc: Localization) {
  const r = svg.value!.getBoundingClientRect();
  hover.value = { loc, x: event.clientX - r.left, y: event.clientY - r.top };
}

function selectConcept(concept: string, event: MouseEvent) {
  const uuids = placed.value.filter((p) => p.loc.concept === concept).map((p) => p.loc.uuid);
  selectMany(uuids, primaryModifier(event) || event.shiftKey);
}

function onKey(event: KeyboardEvent) {
  if (event.key === "0" && !edits.dialog) zoom.value = { x: 0, y: 0, w: SIZE, h: SIZE };
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <div class="map">
    <svg
      ref="svg"
      class="plot"
      :viewBox="`${zoom.x} ${zoom.y} ${zoom.w} ${zoom.h}`"
      preserveAspectRatio="xMidYMid meet"
      @wheel.prevent="onWheel"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @mouseleave="hover = null"
    >
      <g>
        <circle
          v-for="p in placed"
          :key="p.loc.uuid"
          :cx="p.x"
          :cy="p.y"
          :r="radius * (selection.selected.has(p.loc.uuid) ? 1.35 : 1)"
          :fill="conceptColor(p.loc.concept)"
          :class="{
            selected: selection.selected.has(p.loc.uuid),
            focused: selection.focus === p.loc.uuid,
            doubt: analysis.doubtful.has(p.loc.uuid),
          }"
          @pointerdown.stop
          @click="onPoint($event, p.loc.uuid)"
          @dblclick="edits.dialog = { kind: 'label' }"
          @contextmenu.prevent="onPointMenu($event, p.loc.uuid)"
          @mouseenter="onHover($event, p.loc)"
          @mouseleave="hover = null"
        />
      </g>
      <rect
        v-if="band"
        class="band"
        :x="Math.min(band.x0, band.x1)"
        :y="Math.min(band.y0, band.y1)"
        :width="Math.abs(band.x1 - band.x0)"
        :height="Math.abs(band.y1 - band.y0)"
      />
    </svg>

    <div v-if="hover" class="peek" :style="{ left: `${hover.x + 14}px`, top: `${hover.y + 14}px` }">
      <img
        :src="tileUrl(hover.loc) ?? undefined"
        :style="{ filter: prefsStore.imageFilter || undefined }"
        alt=""
      />
      <span><span class="dot" :style="{ background: conceptColor(hover.loc.concept) }" />{{ labelOf(hover.loc) }}</span>
    </div>

    <aside class="legend">
      <button
        v-for="[concept, n] in legend.slice(0, 14)"
        :key="concept"
        title="Select these (Ctrl or Shift adds)"
        @click="selectConcept(concept, $event)"
      >
        <span class="dot" :style="{ background: conceptColor(concept) }" />
        <span class="name">{{ concept }}</span>
        <span class="faint">{{ n }}</span>
      </button>
      <span v-if="legend.length > 14" class="faint more">+{{ legend.length - 14 }} more</span>
    </aside>

    <div class="bar">
      <span class="faint">Drag to pan · scroll to zoom · Shift+drag to select · 0 to reset</span>
      <span v-if="unplaced > 0 && !analysis.mapping" class="warn">
        {{ plural(unplaced, "box", "boxes") }} not placed
      </span>
      <button class="btn sm ghost" :disabled="analysis.mapping" @click="arrange">
        <Icon name="map" :size="13" /> Re-arrange
      </button>
    </div>

    <div v-if="analysis.mapping" class="busy">
      <Icon name="spinner" :size="22" />
      <p>Arranging {{ plural(view.visible.length, "box", "boxes") }} by visual similarity...</p>
    </div>
  </div>
</template>

<style scoped>
.map {
  position: relative;
  height: 100%;
  overflow: hidden;
  container-type: size;
  background: radial-gradient(circle at 50% 40%, #0c151b, var(--bg) 70%);
}
/* A class, not "svg": scoped styles also reach child components' root
   elements, and Icon's root is an svg. */
.plot {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
}
.plot:active {
  cursor: grabbing;
}
circle {
  stroke: rgba(4, 8, 10, 0.7);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  opacity: 0.85;
  cursor: pointer;
  transition: r 0.12s;
}
circle:hover {
  opacity: 1;
  stroke: #fff;
}
circle.doubt {
  stroke: var(--warn);
  stroke-width: 2;
}
circle.selected {
  opacity: 1;
  stroke: #fff;
  stroke-width: 2;
}
circle.focused {
  stroke: var(--accent);
  stroke-width: 3;
}
.band {
  fill: rgba(63, 208, 201, 0.1);
  stroke: var(--accent);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.peek {
  position: absolute;
  z-index: 5;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
  font-size: 12px;
  pointer-events: none;
}
.peek img {
  display: block;
  max-width: 160px;
  max-height: 160px;
  border-radius: 4px;
}
.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
}
.legend {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-width: 240px;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: rgba(10, 16, 20, 0.85);
  font-size: 12px;
}
.legend button {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.legend button:hover {
  background: var(--bg-raised);
}
.legend .name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.legend .faint {
  margin-left: 8px;
}
.more {
  padding: 2px 6px;
}
.bar {
  position: absolute;
  top: 10px;
  right: 10px;
  left: 260px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  pointer-events: none;
}
.bar > * {
  pointer-events: auto;
}
/* Narrow map: the legend leaves room for the button alone. */
@container (max-width: 560px) {
  .bar {
    left: auto;
    max-width: calc(100% - 20px);
  }
  .bar .faint {
    display: none;
  }
}
.bar .btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.warn {
  color: var(--warn);
}
.busy {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(5, 8, 10, 0.6);
  color: var(--text-dim);
}
</style>
