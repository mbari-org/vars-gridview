<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { gridLayout, visibleRange } from "@/lib/grid";
import { isTyping, primaryModifier } from "@/lib/keys";
import { step, type Modifier } from "@/lib/selection";
import { useEdits } from "@/stores/edits";

/**
 * A virtualized grid of tiles, one per key. It owns layout, scrolling and
 * the arrow keys; what a tile shows and what a click means belong to the
 * parent (boxes and frames differ), through the slot and events.
 */
const props = withDefaults(
  defineProps<{
    keys: string[];
    tileSize: number;
    /** Tile height over width. */
    ratio?: number;
    focusKey: string | null;
    /** Whether a tile is selected, so a drag starting on one deselects. */
    isSelected?: (key: string) => boolean;
  }>(),
  { ratio: 1, isSelected: () => false },
);
const emit = defineEmits<{
  /** A click or arrow key; "focus" moves focus without selecting. */
  activate: [key: string, modifier: Modifier | "focus"];
  open: [key: string];
  menu: [key: string, event: MouseEvent];
  /** A drag across tiles: the keys it covers, live, and how to apply them. */
  band: [keys: string[], mode: "replace" | "add" | "remove", phase: "move" | "end"];
}>();

const edits = useEdits();
const scroller = ref<HTMLElement>();
const width = ref(0);
const height = ref(0);
const scrollTop = ref(0);

const layout = computed(() =>
  gridLayout(width.value, props.keys.length, props.tileSize, 8, 16, props.ratio),
);
const range = computed(() =>
  visibleRange(layout.value, scrollTop.value, height.value, props.keys.length),
);
const shown = computed(() => {
  const [first, last] = range.value;
  const { columns, cell, rowPitch, padding } = layout.value;
  return props.keys.slice(first, last).map((key, i) => {
    const index = first + i;
    return {
      key,
      left: padding + (index % columns) * cell,
      top: padding + Math.floor(index / columns) * rowPitch,
    };
  });
});
const indexOf = computed(() => new Map(props.keys.map((k, i) => [k, i])));

let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width;
    height.value = entry.contentRect.height;
  });
  observer.observe(scroller.value!);
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", onKey);
});

// A new result set (or grouping) starts at the top.
watch(
  () => props.keys[0],
  () => scroller.value?.scrollTo({ top: 0 }),
);

function scrollIntoView(index: number) {
  const el = scroller.value;
  if (!el) return;
  const { rowPitch, padding, columns, tileHeight } = layout.value;
  const top = padding + Math.floor(index / columns) * rowPitch;
  if (top < el.scrollTop) el.scrollTo({ top: top - padding });
  else if (top + tileHeight > el.scrollTop + el.clientHeight) {
    el.scrollTo({ top: top + tileHeight - el.clientHeight + padding });
  }
}

watch(
  () => props.focusKey,
  async (key) => {
    const index = key ? indexOf.value.get(key) : undefined;
    if (index !== undefined) {
      await nextTick();
      scrollIntoView(index);
    }
  },
);

// Drag selection (mbari-ml's review grid): a drag across tiles selects
// them as it goes; Ctrl/Cmd adds to the selection; a drag that starts on a
// selected tile deselects what it touches. Near an edge the grid scrolls.
const band = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
let pressed: {
  x: number;
  y: number;
  mode: "replace" | "add" | "remove";
  pointer: { x: number; y: number };
} | null = null;
let banded = false;
let scrollTimer: number | undefined;

function contentPoint(event: PointerEvent | { clientX: number; clientY: number }) {
  const r = scroller.value!.getBoundingClientRect();
  return { x: event.clientX - r.left, y: event.clientY - r.top + scroller.value!.scrollTop };
}

function keyAt(event: PointerEvent): string | null {
  const cell = (event.target as HTMLElement).closest?.("[data-key]") as HTMLElement | null;
  return cell?.dataset.key ?? null;
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 || edits.dialog) return;
  const p = contentPoint(event);
  const key = keyAt(event);
  pressed = {
    ...p,
    pointer: { x: event.clientX, y: event.clientY },
    mode: key && props.isSelected(key) ? "remove" : primaryModifier(event) ? "add" : "replace",
  };
  banded = false;
}

function covered(): string[] {
  if (!band.value) return [];
  const { columns, cell, rowPitch, padding, tile, tileHeight } = layout.value;
  const [x0, x1] = [Math.min(band.value.x0, band.value.x1), Math.max(band.value.x0, band.value.x1)];
  const [y0, y1] = [Math.min(band.value.y0, band.value.y1), Math.max(band.value.y0, band.value.y1)];
  const keys: string[] = [];
  const firstRow = Math.max(0, Math.floor((y0 - padding) / rowPitch));
  const lastRow = Math.floor((y1 - padding) / rowPitch);
  for (let row = firstRow; row <= lastRow; row++) {
    const top = padding + row * rowPitch;
    if (top > y1 || top + tileHeight < y0) continue;
    for (let col = 0; col < columns; col++) {
      const left = padding + col * cell;
      if (left > x1 || left + tile < x0) continue;
      const index = row * columns + col;
      if (index < props.keys.length) keys.push(props.keys[index]);
    }
  }
  return keys;
}

function onPointerMove(event: PointerEvent) {
  if (!pressed) return;
  if (!banded) {
    if (Math.hypot(event.clientX - pressed.pointer.x, event.clientY - pressed.pointer.y) < 6) return;
    banded = true;
    scroller.value!.setPointerCapture(event.pointerId);
  }
  const p = contentPoint(event);
  band.value = { x0: pressed.x, y0: pressed.y, x1: p.x, y1: p.y };
  emit("band", covered(), pressed.mode, "move");
  // Near the top or bottom edge, keep scrolling while the pointer stays.
  const r = scroller.value!.getBoundingClientRect();
  const edge = 40;
  const speed =
    event.clientY < r.top + edge ? -1 : event.clientY > r.bottom - edge ? 1 : 0;
  window.clearInterval(scrollTimer);
  if (speed) {
    const last = { clientX: event.clientX, clientY: event.clientY };
    scrollTimer = window.setInterval(() => {
      scroller.value?.scrollBy({ top: speed * 24 });
      if (!pressed || !band.value) return;
      const q = contentPoint(last);
      band.value = { ...band.value, x1: q.x, y1: q.y };
      emit("band", covered(), pressed.mode, "move");
    }, 30);
  }
}

function onPointerUp(event: PointerEvent) {
  window.clearInterval(scrollTimer);
  if (banded && pressed) {
    emit("band", covered(), pressed.mode, "end");
    if (scroller.value?.hasPointerCapture(event.pointerId)) scroller.value.releasePointerCapture(event.pointerId);
  }
  pressed = null;
  band.value = null;
  // The click that ends a drag is not a click on a tile.
  if (banded) window.setTimeout(() => (banded = false), 0);
}

function onCellClick(key: string, event: MouseEvent) {
  if (banded) return;
  emit("activate", key, modifierOf(event));
}

// mousedown.prevent stops text selection but also keeps focus where it
// was; leave a text field so the keyboard shortcuts work on the grid.
function releaseFocus() {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body) active.blur();
}

function modifierOf(event: MouseEvent | KeyboardEvent): Modifier {
  if (event.shiftKey) return primaryModifier(event) ? "range-add" : "range";
  if (primaryModifier(event)) return "toggle";
  return "none";
}

function onKey(event: KeyboardEvent) {
  if (edits.dialog || isTyping(event) || event.altKey) return;
  const key = event.key;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "].includes(key)) return;
  if (!props.keys.length) return;
  event.preventDefault();
  const current = props.focusKey ? indexOf.value.get(props.focusKey) : undefined;
  if (key === " ") {
    if (current !== undefined) emit("activate", props.keys[current], "toggle");
    return;
  }
  const next =
    current === undefined
      ? 0
      : step(current, key as "ArrowLeft", layout.value.columns, props.keys.length);
  if (next === null) return;
  const target = props.keys[next];
  if (primaryModifier(event) && !event.shiftKey) emit("activate", target, "focus");
  else emit("activate", target, event.shiftKey ? "range" : "none");
}
</script>

<template>
  <div
    ref="scroller"
    class="scroller"
    @scroll="scrollTop = ($event.target as HTMLElement).scrollTop"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <!-- Extra room at the end so the selection bar never covers the last row. -->
    <div class="canvas" :style="{ height: `${layout.height + 72}px` }">
      <div
        v-for="item in shown"
        :key="item.key"
        class="cell"
        :data-key="item.key"
        :style="{
          transform: `translate(${item.left}px, ${item.top}px)`,
          width: `${layout.tile}px`,
          height: `${layout.tileHeight}px`,
        }"
        @mousedown.prevent="releaseFocus"
        @click="onCellClick(item.key, $event)"
        @dblclick="emit('open', item.key)"
        @contextmenu.prevent="emit('menu', item.key, $event)"
      >
        <slot :item-key="item.key" :width="layout.tile" :height="layout.tileHeight" />
      </div>
      <div
        v-if="band"
        class="band"
        :style="{
          left: `${Math.min(band.x0, band.x1)}px`,
          top: `${Math.min(band.y0, band.y1)}px`,
          width: `${Math.abs(band.x1 - band.x0)}px`,
          height: `${Math.abs(band.y1 - band.y0)}px`,
        }"
      />
    </div>
  </div>
</template>

<style scoped>
.scroller {
  position: relative;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
}
.canvas {
  position: relative;
}
.band {
  position: absolute;
  z-index: 2;
  border: 1px solid var(--accent);
  border-radius: 3px;
  background: rgba(63, 208, 201, 0.1);
  pointer-events: none;
}
.cell {
  position: absolute;
  top: 0;
  left: 0;
  will-change: transform;
}
</style>
