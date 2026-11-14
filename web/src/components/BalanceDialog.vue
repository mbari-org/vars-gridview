<script setup lang="ts">
// Class balance: training boxes per concept across VARS (or within the
// query's filters), with how many are verified and how many frames are
// signed off for each, to see what is over- and under-represented.
import { computed, onMounted, ref, watch } from "vue";
import { api } from "@/api/client";
import type { ConceptBalance } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { newId } from "@/lib/browser";
import { conceptColor } from "@/lib/color";
import { toConstraints } from "@/lib/filters";
import { plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useToasts } from "@/stores/toasts";

const edits = useEdits();
const query = useQuery();
const toasts = useToasts();
const root = ref<HTMLElement>();

type Key = "concept" | "training" | "verified" | "exhaustive" | "negative";
const scope = ref<"all" | "query">("all");
const rows = ref<ConceptBalance[]>([]);
const loading = ref(false);
const text = ref("");
const sortKey = ref<Key>("training");
const descending = ref(true);
/** Fewer than this share of the median count is called rare. */
const RARE = 0.1;

const hasFilters = computed(() => query.filters.length > 0);

async function load() {
  loading.value = true;
  try {
    const constraints = scope.value === "query" ? query.filters.flatMap(toConstraints) : [];
    rows.value = await api.balance(constraints);
  } catch (error) {
    toasts.push("error", "Could not count training boxes", (error as Error).message);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  root.value?.focus();
  load();
});
watch(scope, load);

const trained = computed(() => rows.value.filter((r) => r.training > 0));
const total = computed(() => trained.value.reduce((n, r) => n + r.training, 0));
const median = computed(() => {
  const counts = trained.value.map((r) => r.training).sort((a, b) => a - b);
  if (!counts.length) return 0;
  const mid = Math.floor(counts.length / 2);
  return counts.length % 2 ? counts[mid] : (counts[mid - 1] + counts[mid]) / 2;
});
const most = computed(() => Math.max(1, ...rows.value.map((r) => r.training)));
const rare = (r: ConceptBalance) => r.training > 0 && r.training < median.value * RARE;

const shown = computed(() => {
  const needle = text.value.trim().toLowerCase();
  const list = needle ? rows.value.filter((r) => r.concept.toLowerCase().includes(needle)) : [...rows.value];
  const k = sortKey.value;
  const dir = descending.value ? -1 : 1;
  return list.sort((a, b) =>
    k === "concept" ? dir * a.concept.localeCompare(b.concept) : dir * (a[k] - b[k]) || a.concept.localeCompare(b.concept),
  );
});

function sortBy(key: Key) {
  if (sortKey.value === key) descending.value = !descending.value;
  else {
    sortKey.value = key;
    descending.value = key !== "concept";
  }
}

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "");

/** Open the concept's training boxes as a query (within the filters, if scoped). */
function open(concept: string) {
  const kept = scope.value === "query" ? query.filters.filter((f) => f.kind !== "concept" && f.kind !== "concept-tree") : [];
  query.filters = [
    ...kept.filter((f) => f.kind !== "training"),
    { id: newId(), kind: "concept", values: [concept] },
    { id: newId(), kind: "training", values: [] },
  ];
  query.vector = null;
  edits.dialog = null;
  query.run();
}
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div ref="root" class="modal balance" role="dialog" aria-labelledby="balance-title" tabindex="-1">
      <header id="balance-title">Training set</header>
      <div class="controls">
        <div class="segmented" role="group" aria-label="Which boxes">
          <button :class="{ on: scope === 'all' }" @click="scope = 'all'">All of VARS</button>
          <button
            :class="{ on: scope === 'query' }"
            :disabled="!hasFilters"
            :title="hasFilters ? query.summary.join(', ') : 'The query has no filters'"
            @click="scope = 'query'"
          >
            Within the query's filters
          </button>
        </div>
        <input v-model="text" class="input find" placeholder="Find a concept" />
        <Icon v-if="loading" name="spinner" :size="14" />
      </div>
      <p class="summary faint">
        {{ total.toLocaleString() }} training {{ total === 1 ? "box" : "boxes" }} in {{ plural(trained.length, "concept") }}.
        <template v-if="trained.length > 1">
          Median {{ median.toLocaleString() }} per concept; under {{ Math.ceil(median * RARE).toLocaleString() }} is marked rare.
        </template>
        <template v-if="scope === 'query'"> Frames signed off are counted across all of VARS.</template>
      </p>
      <div class="body">
        <table>
          <thead>
            <tr>
              <th class="name" @click="sortBy('concept')">Concept</th>
              <th @click="sortBy('training')">Training boxes</th>
              <th @click="sortBy('verified')" title="Of the training boxes, how many a person verified">Verified</th>
              <th @click="sortBy('exhaustive')" title="Frames signed off with every box of the concept drawn">Frames boxed</th>
              <th @click="sortBy('negative')" title="Frames signed off as checked, with none of the concept there">Frames without</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in shown" :key="r.concept" :class="{ rare: rare(r) }">
              <td class="name">
                <span class="dot" :style="{ background: conceptColor(r.concept) }" />
                {{ r.concept }}
                <span v-if="rare(r)" class="tag" title="Far fewer training boxes than most concepts">rare</span>
              </td>
              <td>
                <div class="count">
                  <span class="bar"><span :style="{ width: `${(r.training / most) * 100}%` }" /></span>
                  <span class="mono">{{ r.training.toLocaleString() }}</span>
                </div>
              </td>
              <td class="mono">
                {{ r.verified.toLocaleString() }} <span class="faint">{{ pct(r.verified, r.training) }}</span>
              </td>
              <td class="mono">{{ r.exhaustive ? r.exhaustive.toLocaleString() : "" }}</td>
              <td class="mono">{{ r.negative ? r.negative.toLocaleString() : "" }}</td>
              <td>
                <button v-if="r.training" class="btn ghost sm" title="Query this concept's training boxes" @click="open(r.concept)">
                  Open
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!loading && !rows.length" class="faint">No boxes are marked for training here.</p>
      </div>
      <footer>
        <button class="btn ghost" @click="edits.dialog = null">Close</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.balance {
  width: min(900px, calc(100vw - 32px));
  outline: none;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 0 20px 6px;
}
.find {
  width: 200px;
}
.summary {
  margin: 0;
  padding: 0 20px 8px;
  font-size: 12.5px;
}
.body {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
th {
  position: sticky;
  top: 0;
  padding: 6px 8px;
  background: var(--bg-raised);
  color: var(--text-dim);
  font-weight: 500;
  text-align: right;
  white-space: nowrap;
  cursor: pointer;
}
td {
  padding: 4px 8px;
  text-align: right;
  white-space: nowrap;
}
.name {
  text-align: left;
}
tbody tr:nth-child(odd) {
  background: rgba(255, 255, 255, 0.02);
}
.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
}
.count {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.bar {
  width: 120px;
  height: 6px;
  border-radius: 3px;
  background: var(--bg-hover);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--training);
}
@media (max-width: 599px) {
  .bar {
    display: none;
  }
  .find {
    width: 100%;
  }
}
.rare .bar span {
  background: var(--warn);
}
.tag {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 999px;
  background: rgba(242, 194, 91, 0.12);
  color: var(--warn);
  font-size: 11px;
}
</style>
