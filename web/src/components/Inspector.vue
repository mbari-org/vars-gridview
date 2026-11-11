<script setup lang="ts">
import { copyText } from "@/lib/browser";
import { computed } from "vue";
import FrameView from "@/components/FrameView.vue";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { formatTimestamp, labelOf } from "@/lib/labels";
import { useResults } from "@/stores/results";
import { DEFAULT_INSPECTOR_WIDTH, useView } from "@/stores/view";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";

const selection = useSelection();
const results = useResults();
const toasts = useToasts();
const view = useView();

const loc = computed(() => selection.focused);
const siblings = computed(() => (loc.value ? results.onSameFrame(loc.value.source_id) : []));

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

const details = computed(() => {
  const l = loc.value;
  if (!l) return [];
  const anc = ANCILLARY.filter(([k]) => l.ancillary[k] !== undefined).map(([k, label, unit]) => {
    const v = l.ancillary[k];
    const text = typeof v === "number" ? Number(v.toFixed(4)).toString() : String(v);
    return [label, unit ? `${text} ${unit}` : text] as [string, string];
  });
  const extra = Object.entries(l.extra).map(
    ([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)] as [string, string],
  );
  return [
    ["Observer", l.observer],
    ["Group", l.group],
    ["Generator", l.generator ?? ""],
    ["Confidence", l.confidence !== null ? l.confidence.toFixed(3) : ""],
    ["Recorded", formatTimestamp(l.recorded_timestamp)],
    ["Sequence", l.video_sequence_name ?? ""],
    ...anc,
    ...extra,
  ].filter(([, v]) => v !== "") as [string, string][];
});

const ids = computed(() => {
  const l = loc.value;
  if (!l) return [];
  return [
    ["Association", l.uuid],
    ["Observation", l.observation_uuid],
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

// Drag the left edge to give the stage any width; double-click resets it.
const MIN_WIDTH = 320;
const MIN_GALLERY = 240;
let resizing: { startX: number; startWidth: number } | null = null;

function maxWidth() {
  return Math.max(MIN_WIDTH, window.innerWidth - (view.queryOpen ? 300 : 0) - MIN_GALLERY);
}

function startResize(event: PointerEvent) {
  resizing = { startX: event.clientX, startWidth: view.inspectorWidth };
  (event.target as HTMLElement).setPointerCapture(event.pointerId);
}

function onResize(event: PointerEvent) {
  if (!resizing) return;
  const width = resizing.startWidth + resizing.startX - event.clientX;
  view.inspectorWidth = Math.round(Math.min(Math.max(width, MIN_WIDTH), maxWidth()));
}

function endResize() {
  resizing = null;
}
</script>

<template>
  <aside class="inspector">
    <div
      class="splitter"
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize; double-click to reset"
      @pointerdown.prevent="startResize"
      @pointermove="onResize"
      @pointerup="endResize"
      @pointercancel="endResize"
      @dblclick="view.inspectorWidth = DEFAULT_INSPECTOR_WIDTH"
    />
    <div v-if="loc" class="layout">
      <header>
        <span class="swatch" :style="{ background: conceptColor(loc.concept) }" />
        <div class="title">
          <h2>{{ loc.concept }}</h2>
          <span v-if="loc.part !== 'self'" class="dim">{{ loc.part }}</span>
        </div>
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

      <FrameView :loc="loc" :boxes="siblings" />

      <div class="scroll">
        <section v-if="mix.length" class="mix">
          <span class="eyebrow">{{ selection.count }} selected</span>
          <div class="chips">
            <span v-for="[label, n] in mix.slice(0, 8)" :key="label" class="chip">
              {{ label }} <span class="faint">{{ n }}</span>
            </span>
            <span v-if="mix.length > 8" class="chip faint">+{{ mix.length - 8 }} more</span>
          </div>
        </section>

        <section>
          <span class="eyebrow">
            <Icon :name="loc.source_kind === 'video' ? 'video' : 'image'" :size="12" />
            {{ loc.source_kind === "video" ? "Video frame" : "Still image" }}
            <template v-if="siblings.length > 1"> &middot; {{ siblings.length }} boxes</template>
          </span>
          <dl>
            <template v-for="[k, v] in details" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
          </dl>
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
  container-type: inline-size;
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
.splitter:hover::after,
.splitter:active::after {
  background: var(--accent);
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.swatch {
  flex: none;
  width: 10px;
  height: 28px;
  border-radius: 3px;
}
.title {
  flex: 1;
  min-width: 0;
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
.inspector :deep(.frame) {
  flex: 0 0 52%;
}
.layout {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
/* A wide stage is for looking at frames: details move beside it, and the
   frame gets the full height. */
@container (min-width: 760px) {
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 300px;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .layout > header {
    grid-column: 1 / -1;
  }
  .layout > .scroll {
    border-left: 1px solid var(--line);
  }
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
