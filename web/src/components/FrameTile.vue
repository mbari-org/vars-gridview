<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { frameUrl } from "@/api/client";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { formatTimestamp, labelOf, plural } from "@/lib/labels";
import { useCuration } from "@/stores/curation";
import { usePrefs } from "@/stores/prefs";
import type { FrameGroup } from "@/stores/view";

const props = defineProps<{
  group: FrameGroup;
  width: number;
  selected: ReadonlySet<string>;
  focused: boolean;
  pending: ReadonlySet<string>;
}>();

const prefsStore = usePrefs();
const curation = useCuration();
const coverage = computed(() => curation.status(props.group.sourceId));
const partial = computed(() => curation.training(props.group.sourceId) === "partial");
const thumb = ref<Thumb | null>(null);
const failed = ref(false);

const size = computed(() => (props.width * (window.devicePixelRatio || 1) <= 480 ? 480 : 960));
const first = computed(() => props.group.boxes[0]);
const state = computed(() => {
  const n = props.group.boxes.filter((b) => props.selected.has(b.uuid)).length;
  return n === 0 ? "none" : n === props.group.boxes.length ? "all" : "some";
});
const verified = computed(() => props.group.boxes.filter((b) => b.verifier).length);
const saving = computed(() => props.group.boxes.some((b) => props.pending.has(b.uuid)));
const caption = computed(() =>
  [first.value.video_sequence_name, formatTimestamp(first.value.recorded_timestamp)]
    .filter(Boolean)
    .join(" · "),
);

watch(
  () => [props.group.sourceId, size.value, prefsStore.frameFx] as const,
  async ([sourceId, max, fx]) => {
    thumb.value = null;
    failed.value = false;
    try {
      const loaded = await loadThumb(sourceId, max, fx);
      if (props.group.sourceId === sourceId) thumb.value = loaded;
    } catch {
      if (props.group.sourceId === sourceId) failed.value = true;
    }
  },
  { immediate: true },
);
</script>

<script lang="ts">
interface Thumb {
  url: string;
  w: number;
  h: number;
}

// Thumbnails are fetched (not <img src>) to read the frame's full size
// from the headers; blob URLs are kept so scrolling back is instant.
const cache = new Map<string, Promise<Thumb>>();
const CACHE_LIMIT = 300;

function loadThumb(sourceId: string, max: number, fx: string): Promise<Thumb> {
  const key = `${sourceId}@${max}:${fx}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = fetch(frameUrl(sourceId, max, fx), { credentials: "same-origin" }).then(async (r) => {
      if (!r.ok) throw new Error(`${r.status}`);
      const w = Number(r.headers.get("X-Frame-Width"));
      const h = Number(r.headers.get("X-Frame-Height"));
      return { url: URL.createObjectURL(await r.blob()), w, h };
    });
    entry.catch(() => cache.delete(key));
    cache.set(key, entry);
    if (cache.size > CACHE_LIMIT) {
      const [oldest, promise] = cache.entries().next().value!;
      cache.delete(oldest);
      promise.then((t) => URL.revokeObjectURL(t.url)).catch(() => undefined);
    }
  }
  return entry;
}
</script>

<template>
  <div
    class="frame-tile"
    :class="[state === 'all' ? 'selected' : state === 'some' ? 'partly' : '', { focused, saving }]"
    :title="`${plural(group.boxes.length, 'box', 'boxes')} on this frame`"
  >
    <svg
      v-if="thumb"
      class="picture"
      :viewBox="`0 0 ${thumb.w} ${thumb.h}`"
      preserveAspectRatio="xMidYMid meet"
    >
      <image
        :href="thumb.url"
        x="0"
        y="0"
        :width="thumb.w"
        :height="thumb.h"
        :style="{ filter: prefsStore.imageFilter || undefined }"
      />
      <rect
        v-for="b in group.boxes"
        :key="b.uuid"
        :x="b.box.x"
        :y="b.box.y"
        :width="b.box.width"
        :height="b.box.height"
        :stroke="conceptColor(b.concept)"
        :fill="conceptColor(b.concept)"
        :class="{ on: selected.has(b.uuid) }"
        vector-effect="non-scaling-stroke"
      >
        <title>{{ labelOf(b) }}</title>
      </rect>
    </svg>
    <div v-else-if="failed" class="placeholder"><Icon name="image" :size="22" /> No image</div>
    <div v-else class="placeholder loading" />

    <div class="count">{{ group.boxes.length }}</div>
    <div class="marks">
      <span
        v-if="coverage.state !== 'open'"
        class="mark"
        :class="coverage.state"
        :title="coverage.state === 'done'
          ? `Signed off for ${coverage.classes.map((c) => c.concept).join(', ')}`
          : 'Boxes of a checked class changed since it was signed off'"
      >
        <Icon name="signed" :size="13" />
      </span>
      <span v-if="partial" class="mark changed" title="Some boxes here are marked for training and some are not">
        <Icon name="train" :size="13" />
      </span>
    </div>
    <div class="footer">
      <span class="dots">
        <span
          v-for="b in group.boxes.slice(0, 6)"
          :key="b.uuid"
          class="dot"
          :style="{ background: conceptColor(b.concept) }"
        />
      </span>
      <span class="caption">{{ caption }}</span>
      <span v-if="verified" class="verified"><Icon name="check" :size="11" />{{ verified }}</span>
    </div>
  </div>
</template>

<style scoped>
.frame-tile {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--radius);
  background: #070b0e;
  box-shadow: inset 0 0 0 1px var(--line);
  cursor: pointer;
  user-select: none;
}
.frame-tile:hover {
  box-shadow: inset 0 0 0 1px #3a5160;
}
.picture {
  display: block;
  width: 100%;
  height: 100%;
}
rect {
  fill-opacity: 0;
  stroke-width: 1.5;
  opacity: 0.85;
}
/* Selected boxes keep their concept color, as on the stage. */
rect.on {
  fill-opacity: 0.18;
  stroke-width: 3;
  opacity: 1;
}
.placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-faint);
  font-size: 11px;
}
.placeholder.loading {
  background: linear-gradient(110deg, #0b1216 30%, #121c22 50%, #0b1216 70%) 0 0 / 300% 100%;
  animation: shimmer 1.4s linear infinite;
}
@keyframes shimmer {
  to {
    background-position: -150% 0;
  }
}
.count {
  position: absolute;
  top: 6px;
  right: 6px;
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(4, 8, 10, 0.8);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
}
.marks {
  position: absolute;
  top: 6px;
  left: 6px;
  display: flex;
  gap: 4px;
}
.mark {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: rgba(4, 8, 10, 0.8);
}
.mark.done {
  color: var(--verified);
}
.mark.changed {
  color: var(--warn);
}
.footer {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 8px 6px;
  background: linear-gradient(transparent, rgba(4, 8, 10, 0.88) 60%);
  font-size: 11.5px;
}
.dots {
  display: flex;
  gap: 3px;
  flex: none;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.caption {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text-dim);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.verified {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--verified);
}
.selected {
  box-shadow: inset 0 0 0 2px var(--accent);
}
.partly {
  box-shadow: inset 0 0 0 2px rgba(63, 208, 201, 0.45);
}
.focused {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}
.saving .footer::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--accent), transparent) 0 0 / 50% 100% no-repeat;
  animation: sweep 1s linear infinite 0.25s both;
}
@keyframes sweep {
  from {
    background-position: -100% 0;
  }
  to {
    background-position: 200% 0;
  }
}
</style>
