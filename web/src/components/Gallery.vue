<script setup lang="ts">
import { computed, watch } from "vue";
import Icon from "@/components/Icon.vue";
import FrameTile from "@/components/FrameTile.vue";
import SelectionBar from "@/components/SelectionBar.vue";
import Tile from "@/components/Tile.vue";
import TileGrid from "@/components/TileGrid.vue";
import type { Localization } from "@/api/types";
import type { Modifier } from "@/lib/selection";
import { MOD } from "@/lib/keys";
import { plural } from "@/lib/labels";
import { SORT_OPTIONS, type Tri } from "@/lib/view";
import ConfidenceFilter from "@/components/ConfidenceFilter.vue";
import EmbeddingMap from "@/components/EmbeddingMap.vue";
import { useAnalysis } from "@/stores/analysis";
import { coarse, narrow } from "@/composables/layout";
import { listed, useCuration } from "@/stores/curation";
import { useStage } from "@/stores/stage";
import { useIdentity } from "@/stores/identity";
import { useMenu } from "@/stores/menu";
import { usePrefs } from "@/stores/prefs";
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
const analysis = useAnalysis();
const { prefs } = usePrefs();
const menu = useMenu();
const identity = useIdentity();
const curation = useCuration();
const stage = useStage();

/** Shown boxes whose neighbors suggest a different label, with it. */
const suggestedRelabels = computed(() => {
  const assignments: Record<string, string> = {};
  for (const loc of view.visible) {
    const name = analysis.suggestions[loc.uuid]?.suggestion?.name;
    if (name && analysis.doubtful.has(loc.uuid)) assignments[loc.uuid] = name;
  }
  return { assignments, count: Object.keys(assignments).length };
});

/** Use the typed words to rank the page by meaning, not to filter it. */
async function rankByMeaning() {
  const text = view.text;
  if (await analysis.rankByText(text)) {
    view.text = "";
    view.sortId = "similarity";
    view.descending = true;
  }
}

const EXPORT_COLUMNS: [string, (l: Localization) => unknown][] = [
  ["association_uuid", (l) => l.uuid],
  ["observation_uuid", (l) => l.observation_uuid],
  ["imaged_moment_uuid", (l) => l.imaged_moment_uuid],
  ["image_reference_uuid", (l) => l.image_reference_uuid],
  ["concept", (l) => l.concept],
  ["part", (l) => l.part],
  ["observer", (l) => l.observer],
  ["verifier", (l) => l.verifier],
  ["training", (l) => l.training],
  ["x", (l) => l.box.x],
  ["y", (l) => l.box.y],
  ["width", (l) => l.box.width],
  ["height", (l) => l.box.height],
  ["confidence", (l) => l.confidence],
  ["generator", (l) => l.generator],
  ["recorded_timestamp", (l) => l.recorded_timestamp],
  ["video_sequence_name", (l) => l.video_sequence_name],
  ["elapsed_time_millis", (l) => l.elapsed_time_millis],
  ["depth_meters", (l) => l.ancillary.depth_meters],
  ["score", (l) => analysis.scoreOf(l)],
  ["suggested", (l) => analysis.suggestions[l.uuid]?.suggestion?.name],
  ["suggested_p", (l) => analysis.suggestions[l.uuid]?.suggestion?.p],
  ["agreement", (l) => analysis.agreement(l)],
  ["doubtful", (l) => (analysis.suggestions[l.uuid] ? analysis.doubtful.has(l.uuid) : null)],
  ["media_url", (l) => l.media_url],
];

/** Download the shown boxes, in the shown order, with any analysis. */
function exportShown() {
  const clean = (v: unknown) => (v == null ? "" : String(v).replace(/[\t\n\r]+/g, " "));
  const lines = [
    EXPORT_COLUMNS.map(([name]) => name).join("\t"),
    ...view.visible.map((l) => EXPORT_COLUMNS.map(([, get]) => clean(get(l))).join("\t")),
  ];
  const url = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/tab-separated-values" }));
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  Object.assign(document.createElement("a"), { href: url, download: `gridview-${stamp}.tsv` }).click();
  URL.revokeObjectURL(url);
}

function selectExtras() {
  selection.clear();
  for (const uuid of view.extraCopies) selection.click(uuid, "toggle");
}

/** Look across VARS for copies of the shown boxes, then show them grouped. */
async function findNear() {
  if (await curation.findNear(view.visibleIds)) view.copies = "near";
}

function toggleCopies(kind: "frame" | "near") {
  view.copies = view.copies === kind ? "none" : kind;
}

/** Frames on the page by sign-off and training state. */
const coverageTitle = computed(() =>
  curation.classes.length
    ? `Frames checked for ${curation.classes.join(", ")}: every one boxed, or none there (E on a frame)`
    : "Choose the classes you are checking on the stage, above the frame",
);
const frameCounts = computed(() => {
  let done = 0;
  let partial = 0;
  const ids = [...new Set(results.list.map((l) => l.source_id))];
  for (const id of ids) {
    if (curation.status(id).state === "done") done++;
    if (curation.training(id) === "partial") partial++;
  }
  return { total: ids.length, done, todo: ids.length - done, partial };
});

/** Unmarked boxes on frames that are partly in training. */
const untrainedOnPartial = computed(() => {
  const frames = new Set(view.visible.map((l) => l.source_id));
  return [...frames]
    .filter((id) => curation.training(id) === "partial")
    .flatMap((id) => results.onSameFrame(id).filter((l) => !l.training).map((l) => l.uuid));
});

const showScores = computed(() => view.sortId === "similarity");
const frameKeys = computed(() => view.frames.map((f) => f.sourceId));
const framesById = computed(() => new Map(view.frames.map((f) => [f.sourceId, f])));

// Clearing the selection ends select mode.
watch(
  () => selection.count,
  (n) => {
    if (!n) view.selectMode = false;
  },
);

/** In select mode a plain tap adds or removes, as Ctrl+click does. */
function tapped(modifier: Modifier): Modifier {
  return view.selectMode && modifier === "none" ? "toggle" : modifier;
}

function onBox(uuid: string, modifier: Modifier | "focus") {
  if (modifier === "focus") return selection.focusOnly(uuid);
  // On a narrow screen, tapping the box already in focus opens it.
  if (narrow.value && !view.selectMode && modifier === "none" && selection.focus === uuid) {
    view.pane = "inspector";
    return;
  }
  selection.click(uuid, tapped(modifier));
}

/** The selection when a drag began; the drag applies to it. */
let bandBase: ReadonlySet<string> | null = null;

function onBand(uuids: string[], mode: "replace" | "add" | "remove", phase: "move" | "end") {
  bandBase ??= new Set(selection.selected);
  selection.applyBand(uuids, mode, bandBase);
  if (phase === "end") bandBase = null;
}

function framesToBoxes(sourceIds: string[]): string[] {
  return sourceIds.flatMap((id) => framesById.value.get(id)?.boxes.map((b) => b.uuid) ?? []);
}

/** Right-click: act on the selection, selecting the target first if needed. */
function onBoxMenu(uuid: string, event: MouseEvent) {
  if (!selection.selected.has(uuid)) selection.click(uuid);
  menu.open(event);
}

function onFrameMenu(sourceId: string, event: MouseEvent) {
  const boxes = framesById.value.get(sourceId)?.boxes ?? [];
  if (!boxes.every((b) => selection.selected.has(b.uuid))) selection.clickFrame(sourceId);
  menu.open(event);
}

function onFrame(sourceId: string, modifier: Modifier | "focus") {
  const first = framesById.value.get(sourceId)?.boxes[0];
  if (modifier === "focus") {
    if (first) selection.focusOnly(first.uuid, true);
  } else if (narrow.value && !view.selectMode && modifier === "none" && selection.focused?.source_id === sourceId) {
    view.pane = "inspector";
  } else {
    selection.clickFrame(sourceId, tapped(modifier));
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

const TRI: { id: Tri; label: string }[] = [
  { id: "any", label: "Any" },
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];

/** Sort options grouped for the menu; analysis sorts once there is data. */
const sortGroups = computed(() => {
  const groups = new Map<string, typeof SORT_OPTIONS>();
  for (const o of SORT_OPTIONS) {
    const list = groups.get(o.group) ?? [];
    list.push(o);
    groups.set(o.group, list);
  }
  return [...groups.entries()];
});

function onSortChange() {
  // Similarity needs something to compare with.
  if (view.sortId === "similarity" && !Object.keys(analysis.scores).length && !results.list.some((l) => l.score != null)) {
    if (selection.count) analysis.scoreSimilarity(selection.ordered);
  }
  if (["doubt", "suggested"].includes(view.sortId) && !analysis.checked) {
    analysis.classify(view.visibleIds);
  }
}
</script>

<template>
  <main class="gallery" :class="{ phone: narrow }" :style="{ '--tile-label': `${prefs.labelSize}px` }">
    <div class="toolbar">
      <button
        v-if="coarse"
        class="btn sm select-mode"
        :class="{ on: view.selectMode }"
        title="Tap tiles to add them to the selection, or take them out"
        @click="view.selectMode = !view.selectMode"
      >
        <Icon name="check" :size="14" /> {{ view.selectMode ? "Selecting" : "Select" }}
      </button>
      <div class="filters">
        <div class="segmented tri" role="group" aria-label="Verified">
          <span class="caption">Verified</span>
          <button
            v-for="o in TRI"
            :key="o.id"
            :class="{ on: view.verified === o.id }"
            @click="view.verified = o.id"
          >
            {{ o.label }}<span v-if="o.id !== 'any'" class="n">{{ o.id === "yes" ? counts.verified : counts.unverified }}</span>
          </button>
        </div>
        <div class="segmented tri" role="group" aria-label="Training">
          <span class="caption">Training</span>
          <button
            v-for="o in TRI"
            :key="o.id"
            :class="{ on: view.training === o.id }"
            @click="view.training = o.id"
          >
            {{ o.label }}<span v-if="o.id === 'yes'" class="n">{{ counts.training }}</span>
          </button>
        </div>
        <div class="segmented tri" role="group" aria-label="Frames by sign-off">
          <span class="caption" :title="coverageTitle">Coverage</span>
          <button :class="{ on: view.coverage === 'any' }" @click="view.coverage = 'any'">Any</button>
          <button
            :class="{ on: view.coverage === 'todo' }"
            :disabled="!curation.classes.length"
            :title="curation.classes.length ? 'Frames not signed off yet for these classes, or changed since' : coverageTitle"
            @click="view.coverage = 'todo'"
          >
            To do<span class="n">{{ frameCounts.todo }}</span>
          </button>
          <button
            :class="{ on: view.coverage === 'done' }"
            :disabled="!curation.classes.length"
            :title="curation.classes.length ? 'Frames signed off for these classes' : coverageTitle"
            @click="view.coverage = 'done'"
          >
            Done<span class="n">{{ frameCounts.done }}</span>
          </button>
        </div>
        <ConfidenceFilter />
        <button
          v-if="analysis.checked"
          class="btn sm doubt"
          :class="{ on: view.doubtfulOnly }"
          title="Only boxes whose nearest neighbors across VARS suggest another label"
          @click="view.doubtfulOnly = !view.doubtfulOnly"
        >
          <Icon name="alert" :size="13" /> Doubtful <span class="n">{{ analysis.doubtful.size }}</span>
        </button>
        <button
          v-if="frameCounts.partial || view.partialOnly"
          class="btn sm doubt"
          :class="{ on: view.partialOnly }"
          title="Frames with some boxes marked for training and others not: a detector learns the unmarked ones as background"
          @click="view.partialOnly = !view.partialOnly"
        >
          <Icon name="train" :size="13" /> Partly in training <span class="n">{{ frameCounts.partial }}</span>
        </button>
        <button
          v-if="view.duplicates.length"
          class="btn sm doubt"
          :class="{ on: view.copies === 'frame' }"
          title="Boxes drawn twice: near-identical boxes on the same frame, whatever their label"
          @click="toggleCopies('frame')"
        >
          <Icon name="copy" :size="13" /> Drawn twice <span class="n">{{ view.duplicates.length }}</span>
        </button>
        <button
          v-if="curation.nearGroups.length"
          class="btn sm doubt"
          :class="{ on: view.copies === 'near' }"
          title="Boxes whose crops are nearly identical, anywhere in VARS"
          @click="toggleCopies('near')"
        >
          <Icon name="copy" :size="13" /> Near-duplicates <span class="n">{{ curation.nearGroups.length }}</span>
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
        <button :class="{ on: view.groupBy === 'map' }" title="Arranged by visual similarity (G)" @click="view.groupBy = 'map'">
          <Icon name="map" :size="14" /> Map
        </button>
      </div>
      <button
        class="btn sm check"
        :disabled="!!analysis.classifying || !view.visible.length"
        title="Ask each shown box's nearest neighbors across VARS what it is (C for the selection)"
        @click="analysis.classify(view.visibleIds)"
      >
        <Icon :name="analysis.classifying ? 'spinner' : 'sparkle'" :size="14" />
        <template v-if="analysis.classifying">
          Checking {{ analysis.classifying.done }}/{{ analysis.classifying.total }}
        </template>
        <template v-else>Check labels</template>
      </button>
      <button
        class="btn sm check"
        :disabled="curation.searching || !view.visible.length"
        :title="`Look across VARS for boxes nearly identical to the shown ones (${Math.round(prefs.duplicateThreshold * 100)}% similar or more; Settings)`"
        @click="findNear"
      >
        <Icon :name="curation.searching ? 'spinner' : 'copy'" :size="14" />
        {{ curation.searching ? "Looking..." : "Find copies" }}
      </button>
      <button
        class="btn sm ghost"
        :disabled="!view.visible.length"
        title="Download the shown boxes as a table, with scores and suggestions (TSV)"
        @click="exportShown"
      >
        <Icon name="down" :size="14" /> Export
      </button>
      <label class="search">
        <Icon name="search" class="faint" />
        <input
          id="gallery-search"
          v-model="view.text"
          placeholder="Filter loaded boxes"
          title="Filters by label, people, generator or UUID. Shift+Enter ranks by meaning instead."
          @keydown.esc="view.text = ''; ($event.target as HTMLInputElement).blur()"
          @keydown.enter.shift.prevent="rankByMeaning"
        />
        <button
          v-if="view.text"
          class="meaning"
          title="Rank this page by how well boxes match the words, by meaning (Shift+Enter)"
          @click="rankByMeaning"
        >
          <Icon :name="analysis.scoring ? 'spinner' : 'sparkle'" :size="14" />
        </button>
        <kbd v-else>/</kbd>
      </label>
      <div class="sort">
        <Icon :name="analysis.measuring || analysis.scoring ? 'spinner' : 'sort'" class="faint" />
        <select v-model="view.sortId" class="input" aria-label="Sort by" @change="onSortChange">
          <optgroup v-for="[group, options] in sortGroups" :key="group" :label="group">
            <option v-for="o in options" :key="o.id" :value="o.id">{{ o.label }}</option>
          </optgroup>
        </select>
        <button
          class="btn icon ghost"
          :title="view.descending ? 'Descending' : 'Ascending'"
          @click="view.descending = !view.descending"
        >
          <Icon name="down" :style="{ transform: view.descending ? '' : 'rotate(180deg)' }" />
        </button>
        <select v-model="view.thenId" class="input then" aria-label="Then by" title="Then by (breaks ties)">
          <option value="">then by...</option>
          <optgroup v-for="[group, options] in sortGroups" :key="group" :label="group">
            <option v-for="o in options.filter((o) => o.id !== 'query')" :key="o.id" :value="o.id">
              then {{ o.label.toLowerCase() }}
            </option>
          </optgroup>
        </select>
        <button
          v-if="view.thenId"
          class="btn icon ghost"
          :title="view.thenDescending ? 'Descending' : 'Ascending'"
          @click="view.thenDescending = !view.thenDescending"
        >
          <Icon name="down" :style="{ transform: view.thenDescending ? '' : 'rotate(180deg)' }" />
        </button>
      </div>
    </div>

    <div v-if="analysis.scoreSource && view.sortId === 'similarity'" class="filterbar">
      <Icon name="sparkle" :size="14" /> Sorted by {{ analysis.scoreSource.toLowerCase() }}
      <button class="btn ghost sm" @click="analysis.clearScores(); view.sortId = 'query'">Clear</button>
    </div>
    <div v-if="analysis.measuring" class="filterbar">
      <Icon name="spinner" :size="14" /> Measuring images {{ analysis.measuring.done }}/{{ analysis.measuring.total }}
    </div>
    <div v-if="view.doubtfulOnly && suggestedRelabels.count" class="filterbar warn">
      <Icon name="sparkle" :size="14" />
      Neighbors suggest other labels for {{ plural(suggestedRelabels.count, "box", "boxes") }}.
      <button class="btn ghost sm" title="Each box gets its own suggestion; undo works per label" @click="edits.labelEach(suggestedRelabels.assignments)">
        Relabel all as suggested
      </button>
    </div>
    <div v-if="stage.bulk" class="filterbar">
      <Icon name="spinner" :size="14" /> Loading every box on these frames {{ stage.bulk.done }}/{{ stage.bulk.total }}
    </div>
    <div v-if="view.copies !== 'none'" class="filterbar warn">
      <Icon name="copy" :size="14" />
      <template v-if="view.copies === 'frame'">
        {{ plural(view.copyGroups.length, "object") }} boxed more than once on the same frame.
      </template>
      <template v-else>
        {{ plural(view.copyGroups.length, "group") }} of near-identical boxes across VARS,
        {{ Math.round(prefs.duplicateThreshold * 100) }}% similar or more.
      </template>
      <span v-if="view.conflicts.length" title="Copies with different labels; deleting one picks a name, so it is left to you">
        {{ plural(view.conflicts.length, "group") }} disagree on the label.
      </span>
      <button
        class="btn ghost sm"
        :disabled="!view.extraCopies.length"
        title="Selects every copy but the best (verified, by a person, most confident) in groups that agree on the label; then press Delete"
        @click="selectExtras"
      >
        Select the extra copies ({{ view.extraCopies.length }})
      </button>
      <button v-if="view.copies === 'near'" class="btn ghost sm" @click="curation.clearNear(); view.copies = 'none'">Clear</button>
    </div>
    <div v-if="view.partialOnly && untrainedOnPartial.length" class="filterbar warn">
      <Icon name="train" :size="14" />
      {{ plural(untrainedOnPartial.length, "box", "boxes") }} on these frames {{ untrainedOnPartial.length === 1 ? "is" : "are" }} not marked for training.
      <button
        class="btn ghost sm"
        title="Mark every box on these frames for training, so whole frames train"
        @click="edits.training(true, untrainedOnPartial)"
      >
        Mark them for training
      </button>
    </div>
    <div v-if="view.coverage === 'todo' && frameCounts.todo" class="filterbar">
      <Icon name="signed" :size="14" />
      {{ plural(frameCounts.todo, "frame") }} of {{ frameCounts.total }} to sign off for {{ listed(curation.classes) }}.
      Box every one on a frame, then press <kbd>E</kbd> to sign it off and move on.
    </div>
    <div v-if="results.hasQueried && view.filtering" class="filterbar">
      Showing {{ plural(view.visible.length, "box", "boxes") }} of {{ results.list.length.toLocaleString() }} on this page
      <button class="btn ghost sm" @click="view.clearFilters()">Show all</button>
    </div>
    <div v-if="results.covered" class="filterbar">
      <Icon name="signed" :size="14" />
      {{ plural(results.covered, "box", "boxes") }} on frames already signed off were left out of this page.
    </div>
    <div v-if="results.skipped" class="filterbar warn">
      <Icon name="alert" :size="14" />
      {{ plural(results.skipped, "box", "boxes") }} on this page could not be shown.
      <button class="btn ghost sm" @click="edits.dialog = { kind: 'skipped' }">See why</button>
    </div>

    <div class="body">
      <EmbeddingMap v-if="view.visible.length && view.groupBy === 'map'" />
      <TileGrid
        v-else-if="view.visible.length && view.groupBy === 'box'"
        :keys="view.visibleIds"
        :tile-size="view.tileSize"
        :focus-key="selection.focus"
        :is-selected="(u: string) => selection.selected.has(u)"
        @activate="onBox"
        @open="edits.dialog = { kind: 'label' }"
        @menu="onBoxMenu"
        @band="(keys, mode, phase) => onBand(keys, mode, phase)"
      >
        <template #default="{ itemKey, width }">
          <Tile
            :loc="results.items[itemKey]"
            :size="width"
            :selected="selection.selected.has(itemKey)"
            :focused="selection.focus === itemKey"
            :pending="edits.pending.has(itemKey)"
            :score="showScores ? analysis.scoreOf(results.items[itemKey]) : null"
            :doubt="analysis.doubtful.has(itemKey) ? analysis.suggestions[itemKey]?.suggestion?.name : null"
            :note="query.list?.notes[itemKey] ?? null"
            :identity="identity.of(results.items[itemKey])"
            :outside="!results.inPage.has(itemKey)"
            :copy="view.copyOf.get(itemKey) ?? null"
          />
        </template>
      </TileGrid>
      <TileGrid
        v-else-if="view.visible.length"
        :keys="frameKeys"
        :tile-size="Math.round(view.tileSize * 1.6)"
        :ratio="0.62"
        :focus-key="selection.focused?.source_id ?? null"
        :is-selected="(k: string) => (framesById.get(k)?.boxes ?? []).every((b) => selection.selected.has(b.uuid))"
        @activate="onFrame"
        @open="edits.dialog = { kind: 'label' }"
        @menu="onFrameMenu"
        @band="(keys, mode, phase) => onBand(framesToBoxes(keys), mode, phase)"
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
.select-mode.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-strong);
}
.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.tri .caption {
  align-self: center;
  padding: 0 6px 0 8px;
  color: var(--text-faint);
  font-size: 11.5px;
}
.doubt.on,
.check:not(:disabled):hover {
  border-color: var(--warn);
  color: var(--warn);
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.sort .then {
  max-width: 130px;
  color: var(--text-dim);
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
.meaning {
  display: grid;
  place-items: center;
  padding: 2px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--accent);
  cursor: pointer;
}
.meaning:hover {
  background: var(--accent-soft);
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
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: 4px;
}
.sort select {
  width: auto;
  min-width: 0;
  max-width: 180px;
  padding-right: 4px;
}
.filterbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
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
/* Phones: one strip that scrolls sideways, search and select first. A
   desktop gallery squeezed this narrow by its panels wraps instead, since a
   mouse can't swipe a strip with no scrollbar. */
@container (max-width: 600px) {
  .phone .toolbar {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding: 6px 8px;
    scrollbar-width: none;
  }
  .phone .toolbar > *,
  .phone .filters > * {
    flex: none;
  }
  .phone .filters {
    flex-wrap: nowrap;
  }
  .phone .search {
    order: -1;
    width: 170px;
  }
  .phone .select-mode {
    order: -2;
  }
  .phone .filterbar {
    padding: 6px 10px;
  }
}
</style>
