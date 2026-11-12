<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/Icon.vue";
import FrameTile from "@/components/FrameTile.vue";
import SelectionBar from "@/components/SelectionBar.vue";
import Tile from "@/components/Tile.vue";
import TileGrid from "@/components/TileGrid.vue";
import type { Modifier } from "@/lib/selection";
import { MOD } from "@/lib/keys";
import { plural } from "@/lib/labels";
import { SORT_OPTIONS, type StatusFilter } from "@/lib/view";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useView } from "@/stores/view";

const view = useView();
const results = useResults();
const query = useQuery();
const edits = useEdits();
const selection = useSelection();

const frameKeys = computed(() => view.frames.map((f) => f.sourceId));
const framesById = computed(() => new Map(view.frames.map((f) => [f.sourceId, f])));

function onBox(uuid: string, modifier: Modifier | "focus") {
  if (modifier === "focus") selection.focusOnly(uuid);
  else selection.click(uuid, modifier);
}

function onFrame(sourceId: string, modifier: Modifier | "focus") {
  const first = framesById.value.get(sourceId)?.boxes[0];
  if (modifier === "focus") {
    if (first) selection.focusOnly(first.uuid, true);
  } else {
    selection.clickFrame(sourceId, modifier);
  }
}

const counts = computed(() => {
  let verified = 0;
  let training = 0;
  for (const loc of results.list) {
    if (loc.verifier) verified++;
    if (loc.training) training++;
  }
  return { verified, training, unverified: results.list.length - verified };
});

const STATUS: { id: StatusFilter; label: string; count?: keyof typeof counts.value }[] = [
  { id: "all", label: "All" },
  { id: "unverified", label: "Unverified", count: "unverified" },
  { id: "verified", label: "Verified", count: "verified" },
  { id: "training", label: "Training", count: "training" },
  { id: "not-training", label: "Not training" },
];
</script>

<template>
  <main class="gallery">
    <div class="toolbar">
      <div class="segmented" role="group" aria-label="Show">
        <button
          v-for="option in STATUS"
          :key="option.id"
          :class="{ on: view.status === option.id }"
          @click="view.status = option.id"
        >
          {{ option.label }}
          <span v-if="option.count !== undefined" class="n">{{ counts[option.count] }}</span>
        </button>
      </div>
      <div class="segmented group" role="group" aria-label="Show as">
        <button :class="{ on: view.groupBy === 'box' }" title="One tile per box (G)" @click="view.groupBy = 'box'">
          <Icon name="grid" :size="14" /> Boxes
        </button>
        <button :class="{ on: view.groupBy === 'frame' }" title="One tile per frame (G)" @click="view.groupBy = 'frame'">
          <Icon name="image" :size="14" /> Frames
          <span class="n">{{ view.frames.length }}</span>
        </button>
      </div>
      <label class="search">
        <Icon name="search" class="faint" />
        <input
          id="gallery-search"
          v-model="view.text"
          placeholder="Filter loaded boxes"
          @keydown.esc="view.text = ''; ($event.target as HTMLInputElement).blur()"
        />
        <kbd v-if="!view.text">/</kbd>
      </label>
      <label class="sort">
        <Icon name="sort" class="faint" />
        <select v-model="view.sortId" class="input" aria-label="Sort by">
          <option v-for="o in SORT_OPTIONS" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
        <button
          class="btn icon ghost"
          :title="view.descending ? 'Descending' : 'Ascending'"
          @click="view.descending = !view.descending"
        >
          <Icon name="down" :style="{ transform: view.descending ? '' : 'rotate(180deg)' }" />
        </button>
      </label>
    </div>

    <div v-if="results.hasQueried && view.filtering" class="filterbar">
      Showing {{ plural(view.visible.length, "box", "boxes") }} of {{ results.list.length.toLocaleString() }} on this page
      <button class="btn ghost sm" @click="view.clearFilters()">Show all</button>
    </div>
    <div v-if="results.skipped" class="filterbar warn">
      <Icon name="alert" :size="14" />
      {{ plural(results.skipped, "box", "boxes") }} on this page could not be shown.
      <button class="btn ghost sm" @click="edits.dialog = { kind: 'skipped' }">See why</button>
    </div>

    <div class="body">
      <TileGrid
        v-if="view.visible.length && view.groupBy === 'box'"
        :keys="view.visibleIds"
        :tile-size="view.tileSize"
        :focus-key="selection.focus"
        @activate="onBox"
        @open="edits.dialog = { kind: 'label' }"
      >
        <template #default="{ itemKey, width }">
          <Tile
            :loc="results.items[itemKey]"
            :size="width"
            :selected="selection.selected.has(itemKey)"
            :focused="selection.focus === itemKey"
            :pending="edits.pending.has(itemKey)"
          />
        </template>
      </TileGrid>
      <TileGrid
        v-else-if="view.visible.length"
        :keys="frameKeys"
        :tile-size="Math.round(view.tileSize * 1.6)"
        :ratio="0.62"
        :focus-key="selection.focused?.source_id ?? null"
        @activate="onFrame"
        @open="edits.dialog = { kind: 'label' }"
      >
        <template #default="{ itemKey, width }">
          <FrameTile
            :group="framesById.get(itemKey)!"
            :width="width"
            :selected="selection.selected"
            :focused="selection.focused?.source_id === itemKey"
            :pending="edits.pending"
          />
        </template>
      </TileGrid>
      <div v-else-if="results.loading" class="empty">
        <Icon name="spinner" :size="22" />
        <p>Loading boxes...</p>
      </div>
      <div v-else-if="results.error" class="empty">
        <Icon name="alert" :size="22" class="danger" />
        <p>{{ results.error }}</p>
        <button class="btn" @click="query.run()">Try again</button>
      </div>
      <div v-else-if="!results.hasQueried" class="empty">
        <div class="hero">
          <div v-for="i in 6" :key="i" class="ghost-tile" :style="{ animationDelay: `${i * 120}ms` }" />
        </div>
        <h2>Review localizations in bulk</h2>
        <p>Add filters, then run the query to load boxes here.</p>
        <button class="btn primary" @click="view.queryOpen = true; query.run()">
          Run query <kbd>{{ MOD }}+Enter</kbd>
        </button>
      </div>
      <div v-else-if="results.list.length" class="empty">
        <p>No boxes on this page match these filters.</p>
        <button class="btn" @click="view.clearFilters()">Show all</button>
      </div>
      <div v-else class="empty">
        <p>The query matched no boxes.</p>
      </div>
    </div>
    <SelectionBar />
  </main>
</template>

<style scoped>
.gallery {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
  container-type: inline-size;
}
@container (max-width: 780px) {
  .n,
  .search kbd,
  .sort > svg {
    display: none;
  }
}
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--line);
}
.toolbar .segmented button {
  white-space: nowrap;
}
.group button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.n {
  margin-left: 3px;
  color: var(--text-faint);
  font-size: 11.5px;
}
.search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  min-width: 130px;
  flex: 1 1 160px;
  max-width: 300px;
  padding: 0 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
}
.search:focus-within {
  border-color: var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
}
.sort {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
}
.sort select {
  width: auto;
  padding-right: 4px;
}
.filterbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-size: 12px;
}
.filterbar.warn {
  background: rgba(242, 194, 91, 0.08);
  color: var(--warn);
}
.body {
  flex: 1;
  min-height: 0;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  padding: 24px;
  color: var(--text-dim);
  text-align: center;
}
.empty h2 {
  margin: 8px 0 0;
  color: var(--text);
  font-size: 17px;
}
.empty p {
  margin: 0;
}
.danger {
  color: var(--danger);
}
.hero {
  display: grid;
  grid-template-columns: repeat(3, 56px);
  gap: 8px;
}
.ghost-tile {
  height: 56px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--bg-raised);
  animation: breathe 2.4s ease-in-out infinite;
}
.ghost-tile:nth-child(5) {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
@keyframes breathe {
  50% {
    opacity: 0.45;
  }
}
</style>
