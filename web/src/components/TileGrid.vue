<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Localization } from "@/api/types";
import Tile from "@/components/Tile.vue";
import { gridLayout, visibleRange } from "@/lib/grid";
import { isTyping, primaryModifier } from "@/lib/keys";
import { step, type Modifier } from "@/lib/selection";
import { useEdits } from "@/stores/edits";
import { useSelection } from "@/stores/selection";

const props = defineProps<{ items: Localization[]; tileSize: number }>();

const selection = useSelection();
const edits = useEdits();
const scroller = ref<HTMLElement>();
const width = ref(0);
const height = ref(0);
const scrollTop = ref(0);

const layout = computed(() => gridLayout(width.value, props.items.length, props.tileSize));
const range = computed(() =>
  visibleRange(layout.value, scrollTop.value, height.value, props.items.length),
);
const shown = computed(() => {
  const [first, last] = range.value;
  const { columns, cell, padding } = layout.value;
  return props.items.slice(first, last).map((loc, i) => {
    const index = first + i;
    return {
      loc,
      index,
      left: padding + (index % columns) * cell,
      top: padding + Math.floor(index / columns) * cell,
    };
  });
});
const indexOf = computed(() => new Map(props.items.map((l, i) => [l.uuid, i])));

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

// A new result set starts at the top.
watch(
  () => props.items.length === 0 || props.items[0]?.uuid,
  () => scroller.value?.scrollTo({ top: 0 }),
);

function scrollIntoView(index: number) {
  const el = scroller.value;
  if (!el) return;
  const { cell, padding, columns, tile } = layout.value;
  const top = padding + Math.floor(index / columns) * cell;
  if (top < el.scrollTop) el.scrollTo({ top: top - padding });
  else if (top + tile > el.scrollTop + el.clientHeight) {
    el.scrollTo({ top: top + tile - el.clientHeight + padding });
  }
}

watch(
  () => selection.focus,
  async (uuid) => {
    const index = uuid ? indexOf.value.get(uuid) : undefined;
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
  if (!props.items.length) return;
  event.preventDefault();
  const current = selection.focus ? indexOf.value.get(selection.focus) : undefined;
  if (key === " ") {
    if (current !== undefined) selection.click(props.items[current].uuid, "toggle");
    return;
  }
  const next =
    current === undefined
      ? 0
      : step(current, key as "ArrowLeft", layout.value.columns, props.items.length);
  if (next === null) return;
  const uuid = props.items[next].uuid;
  if (primaryModifier(event) && !event.shiftKey) selection.focusOnly(uuid);
  else selection.click(uuid, event.shiftKey ? "range" : "none");
}
</script>

<template>
  <div ref="scroller" class="scroller" @scroll="scrollTop = ($event.target as HTMLElement).scrollTop">
    <!-- Extra room at the end so the selection bar never covers the last row. -->
    <div class="canvas" :style="{ height: `${layout.height + 72}px` }">
      <div
        v-for="item in shown"
        :key="item.loc.uuid"
        class="cell"
        :style="{
          transform: `translate(${item.left}px, ${item.top}px)`,
          width: `${layout.tile}px`,
          height: `${layout.tile}px`,
        }"
        @mousedown.prevent="releaseFocus"
        @click="selection.click(item.loc.uuid, modifierOf($event))"
        @dblclick="edits.dialog = { kind: 'label' }"
      >
        <Tile
          :loc="item.loc"
          :size="layout.tile"
          :selected="selection.selected.has(item.loc.uuid)"
          :focused="selection.focus === item.loc.uuid"
          :pending="edits.pending.has(item.loc.uuid)"
        />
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
