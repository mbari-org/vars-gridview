<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import FilterEditor from "@/components/FilterEditor.vue";
import Icon from "@/components/Icon.vue";
import { newId } from "@/lib/browser";
import { describe, FILTERS, filterDef, toConstraints, type QueryFilter } from "@/lib/filters";
import { rankMatches } from "@/lib/fuzzy";
import { MOD } from "@/lib/keys";
import { cropUrl } from "@/api/client";
import { conceptColor } from "@/lib/color";
import { describeVector, useQuery } from "@/stores/query";
import { usePrefs } from "@/stores/prefs";
import { useView } from "@/stores/view";
import { useToasts } from "@/stores/toasts";
import { parseBoxList } from "@/lib/boxlist";
import { plural } from "@/lib/labels";
import { useResults } from "@/stores/results";

const query = useQuery();
const view = useView();
const showAll = ref(false);
const fileInput = ref<HTMLInputElement>();

async function openFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const list = parseBoxList(await file.text(), file.name);
  if (!list.boxes.length) {
    useToasts().push("error", `No box UUIDs in ${file.name}`, "Expected an association_uuid (or uuid) column.");
    return;
  }
  if (list.rejected) {
    useToasts().push("info", `${plural(list.rejected, "line")} in ${file.name} named no box`);
  }
  query.openList(list);
}

/** Concepts on the loaded page, most boxes first, with how many are verified. */
const breakdown = computed(() => {
  const rows = new Map<string, { concept: string; n: number; verified: number }>();
  for (const loc of results.list) {
    const row = rows.get(loc.concept) ?? { concept: loc.concept, n: 0, verified: 0 };
    row.n++;
    if (loc.verifier) row.verified++;
    rows.set(loc.concept, row);
  }
  return [...rows.values()].sort((a, b) => b.n - a.n);
});
const { prefs } = usePrefs();

/** The description being typed, applied to the query on Enter or run. */
const description = ref(query.vector?.text ?? "");
watch(
  () => query.vector?.text,
  (text) => (description.value = text ?? ""),
);
const TEXT_MODELS = [
  { key: "siglip2", label: "SigLIP 2", hint: "Describe it in plain words" },
  { key: "bioclip2", label: "BioCLIP 2", hint: "Name taxa: \"a photo of Poeobius\"" },
];

function applyDescription() {
  const text = description.value.trim();
  if (text) query.vector = { model: prefs.searchModel, text };
  else if (query.vector?.text) query.vector = null;
}

function searchByDescription() {
  applyDescription();
  query.run();
}
const results = useResults();
const choosing = ref(false);
const kindSearch = ref("");
const editing = ref<string | null>(null);
const kindInput = ref<HTMLInputElement>();

// The autofocus attribute does nothing for inserted elements; without
// focus, typing would trigger the global single-key shortcuts.
watch(choosing, async (open) => {
  if (!open) return;
  await nextTick();
  kindInput.value?.focus();
});

const kinds = computed(() => {
  const labels = rankMatches(FILTERS.map((f) => f.label), kindSearch.value, 50);
  return labels.map((label) => FILTERS.find((f) => f.label === label)!);
});

function chooseKind(kind: string) {
  choosing.value = false;
  kindSearch.value = "";
  if (filterDef(kind).input.type === "flag") {
    addFilter({ id: newId(), kind, values: [] });
  } else {
    editing.value = kind;
  }
}

function addFilter(filter: QueryFilter) {
  // Verified and Not verified contradict; keep the newest.
  if (filter.kind === "verified" || filter.kind === "unverified") {
    query.filters = query.filters.filter((f) => f.kind !== "verified" && f.kind !== "unverified");
  }
  query.add(filter);
  editing.value = null;
}

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

const noConstraints = computed(
  () => !query.filters.flatMap(toConstraints).length && !query.vector,
);
</script>

<template>
  <aside class="panel">
    <section class="semantic">
      <div class="title">
        <span class="eyebrow">Describe</span>
        <select v-model="prefs.searchModel" class="model" title="Model that reads the description">
          <option v-for="m in TEXT_MODELS" :key="m.key" :value="m.key">{{ m.label }}</option>
        </select>
      </div>
      <div v-if="query.vector?.examples?.length" class="examples">
        <div class="thumbs">
          <img
            v-for="e in query.vector.examples.slice(0, 6)"
            :key="e.uuid"
            :src="cropUrl(e.source_id, e.box, 160)"
            :style="{ borderColor: conceptColor(e.concept) }"
            alt=""
          />
        </div>
        <span>{{ describeVector(query.vector) }}</span>
        <button class="btn ghost icon sm" title="Stop searching by example" @click="query.vector = null">
          <Icon name="x" :size="14" />
        </button>
      </div>
      <label v-else class="describe">
        <Icon name="sparkle" :size="14" class="faint" />
        <input
          v-model="description"
          :placeholder="TEXT_MODELS.find((m) => m.key === prefs.searchModel)?.hint"
          @keydown.enter.prevent="searchByDescription"
          @blur="applyDescription"
        />
        <button v-if="description" class="btn ghost icon sm" title="Clear" @click="description = ''; applyDescription()">
          <Icon name="x" :size="13" />
        </button>
      </label>
      <p class="faint hint">
        Finds the closest {{ prefs.searchLimit.toLocaleString() }} boxes across VARS, combined with the filters.
      </p>
    </section>

    <section v-if="query.list" class="listcard">
      <Icon name="copy" :size="14" />
      <div>
        <strong>{{ query.list.name }}</strong>
        <span class="faint">
          {{ Object.keys(query.list.order).length.toLocaleString() }} boxes in the file's order<template
            v-if="Object.keys(query.list.notes).length"
          >, {{ Object.keys(query.list.notes).length.toLocaleString() }} with notes</template>
        </span>
      </div>
      <button class="btn ghost icon sm" title="Close the list" @click="query.list = null; query.filters = []">
        <Icon name="x" :size="14" />
      </button>
    </section>

    <section class="filters">
      <div class="title">
        <span class="eyebrow">Filters</span>
        <button v-if="query.filters.length" class="btn ghost sm" @click="query.filters = []">Clear</button>
      </div>

      <ul v-if="query.filters.length" class="list">
        <li v-for="filter in query.filters" :key="filter.id" class="filter">
          <span class="text" :title="describe(filter)">{{ describe(filter) }}</span>
          <button class="btn ghost icon sm" title="Remove" @click="query.remove(filter.id)">
            <Icon name="x" :size="14" />
          </button>
        </li>
      </ul>
      <p v-else-if="!editing" class="faint empty">Add filters to narrow down which boxes to review.</p>

      <FilterEditor v-if="editing" :key="editing" :kind="editing" @add="addFilter" @cancel="editing = null" />

      <div v-else-if="choosing" class="chooser" @keydown.esc.stop="choosing = false">
        <input
          ref="kindInput"
          v-model="kindSearch"
          class="input"
          placeholder="Filter by..."
          @keydown.enter.prevent="kinds[0] && chooseKind(kinds[0].kind)"
        />
        <ul class="kinds">
          <li v-for="f in kinds" :key="f.kind">
            <button @click="chooseKind(f.kind)">
              <span>{{ f.label }}</span>
              <span class="faint">{{ f.hint }}</span>
            </button>
          </li>
        </ul>
      </div>

      <div v-else class="add-row">
        <button class="btn add" @click="choosing = true">
          <Icon name="plus" /> Add filter
        </button>
        <button
          class="btn add"
          title="Open a CSV or TSV of association UUIDs (with optional 'suggested' or 'note' columns), in its order"
          @click="fileInput?.click()"
        >
          <Icon name="copy" /> Open list...
        </button>
        <input ref="fileInput" type="file" accept=".csv,.tsv,.txt,text/csv" hidden @change="openFile" />
      </div>
    </section>

    <section class="run">
      <label class="size">
        <span class="dim">Boxes per page</span>
        <input v-model.number="query.pageSize" class="input" type="number" min="1" max="20000" step="500" />
      </label>
      <p v-if="noConstraints" class="warn">
        <Icon name="alert" :size="14" /> No filters: this searches every box in VARS.
      </p>
      <div class="go-row">
        <button class="btn primary go" :disabled="results.loading" @click="applyDescription(); query.run()">
          <Icon v-if="results.loading" name="spinner" />
          {{ results.loading ? "Running..." : "Run query" }}
          <kbd>{{ MOD }}+Enter</kbd>
        </button>
        <button v-if="results.loading" class="btn" title="Stop this query" @click="results.cancel()">
          Cancel
        </button>
      </div>
    </section>

    <section v-if="breakdown.length" class="breakdown">
      <span class="eyebrow">On this page</span>
      <ul>
        <li v-for="row in breakdown.slice(0, showAll ? 200 : 10)" :key="row.concept">
          <button
            :class="{ on: view.text === row.concept }"
            :title="`${row.verified} of ${row.n} verified. Click to show only these.`"
            @click="view.text = view.text === row.concept ? '' : row.concept"
          >
            <span class="dot" :style="{ background: conceptColor(row.concept) }" />
            <span class="name">{{ row.concept }}</span>
            <span class="bar"><span :style="{ width: `${(100 * row.verified) / row.n}%` }" /></span>
            <span class="n">{{ row.n }}</span>
          </button>
        </li>
      </ul>
      <button v-if="breakdown.length > 10" class="btn ghost sm" @click="showAll = !showAll">
        {{ showAll ? "Fewer" : `All ${breakdown.length} concepts` }}
      </button>
    </section>

    <section v-if="query.history.length" class="history">
      <span class="eyebrow">Recent</span>
      <ul>
        <li v-for="(saved, i) in query.history" :key="i">
          <button :title="saved.filters.map(describe).join('\n')" @click="query.restore(saved)">
            <Icon name="history" :size="14" class="faint" />
            <span class="text">{{
              [...(saved.vector ? [describeVector(saved.vector)] : []), ...saved.filters.map(describe)].join(" · ") ||
              "No filters"
            }}</span>
            <span class="faint when">{{ ago(saved.ranAt) }}</span>
          </button>
        </li>
      </ul>
    </section>
  </aside>
</template>

<style scoped>
.add-row {
  display: flex;
  gap: 6px;
}
.add-row .btn {
  flex: 1;
}
.listcard {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  font-size: 12.5px;
}
.listcard div {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.listcard strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.breakdown ul {
  margin: 6px 0 4px;
  padding: 0;
  list-style: none;
}
.breakdown li button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 44px 34px;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 3px 6px;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.breakdown li button:hover,
.breakdown li button.on {
  background: var(--bg-raised);
}
.breakdown li button.on {
  box-shadow: inset 0 0 0 1px var(--accent);
}
.breakdown .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.breakdown .name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.breakdown .bar {
  height: 4px;
  border-radius: 2px;
  background: var(--line);
}
.breakdown .bar span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--verified);
}
.breakdown .n {
  color: var(--text-dim);
  font: 11.5px var(--mono);
  text-align: right;
}
.semantic .title {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.model {
  padding: 1px 4px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  color: var(--text-dim);
  font-size: 11.5px;
}
.describe {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 0 4px 0 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
}
.describe:focus-within {
  border-color: var(--accent);
}
.describe input {
  flex: 1;
  min-width: 0;
  height: 32px;
  border: 0;
  outline: none;
  background: transparent;
}
.examples {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding: 6px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  font-size: 12.5px;
}
.examples span {
  flex: 1;
}
.thumbs {
  display: flex;
}
.thumbs img {
  width: 26px;
  height: 26px;
  margin-right: -6px;
  border: 1.5px solid;
  border-radius: 5px;
  object-fit: cover;
  background: #000;
}
.hint {
  margin: 6px 0 0;
  font-size: 11.5px;
}
.go-row {
  display: flex;
  gap: 6px;
}
.go-row .go {
  flex: 1;
}
.panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 14px 12px;
  border-right: 1px solid var(--line);
  background: var(--bg-panel);
  overflow-y: auto;
}
section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 26px;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.filter {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 3px 3px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
}
.filter .text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty {
  margin: 0;
}
.add {
  justify-content: flex-start;
  border-style: dashed;
  background: transparent;
  color: var(--text-dim);
}
.chooser {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kinds {
  margin: 0;
  padding: 4px;
  list-style: none;
  max-height: 340px;
  overflow: auto;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
}
.kinds button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.kinds button:hover,
.kinds button:focus-visible {
  background: var(--bg-hover);
  outline: none;
}
.kinds .faint {
  font-size: 11.5px;
}
.run {
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.size {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.size .input {
  width: 96px;
  text-align: right;
}
.warn {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--warn);
  font-size: 12px;
}
.go {
  height: 36px;
}
.go kbd {
  margin-left: auto;
}
.history ul {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.history button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.history button:hover {
  background: var(--bg-hover);
}
.history .text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.when {
  font-size: 11.5px;
}
</style>
