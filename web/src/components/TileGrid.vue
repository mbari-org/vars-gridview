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
  }>(),
  { ratio: 1 },
);
const emit = defineEmits<{
  /** A click or arrow key; "focus" moves focus without selecting. */
  activate: [key: string, modifier: Modifier | "focus"];
  open: [key: string];
  menu: [key: string, event: MouseEvent];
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
  <div ref="scroller" class="scroller" @scroll="scrollTop = ($event.target as HTMLElement).scrollTop">
    <!-- Extra room at the end so the selection bar never covers the last row. -->
    <div class="canvas" :style="{ height: `${layout.height + 72}px` }">
      <div
        v-for="item in shown"
        :key="item.key"
        class="cell"
        :style="{
          transform: `translate(${item.left}px, ${item.top}px)`,
          width: `${layout.tile}px`,
          height: `${layout.tileHeight}px`,
        }"
        @mousedown.prevent="releaseFocus"
        @click="emit('activate', item.key, modifierOf($event))"
        @dblclick="emit('open', item.key)"
        @contextmenu.prevent="emit('menu', item.key, $event)"
      >
        <slot :item-key="item.key" :width="layout.tile" :height="layout.tileHeight" />
      </div>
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
.cell {
  position: absolute;
  top: 0;
  left: 0;
  will-change: transform;
}
</style>
