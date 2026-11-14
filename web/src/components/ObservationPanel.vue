<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "@/api/client";
import type { Localization, ObservationInfo } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { describeAssociation, ORDER, type ShownAssociation } from "@/lib/associations";
import { conceptColor } from "@/lib/color";
import { formatTimestamp, groupOf, MANY, plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useIdentity } from "@/stores/identity";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";

/**
 * The focused box's observation as VARS has it: which individual it is,
 * comments, and every other association, each shown by its shape.
 */
const props = defineProps<{ loc: Localization }>();

const edits = useEdits();
const identity = useIdentity();
const results = useResults();
const selection = useSelection();
const info = ref<ObservationInfo | null>(null);
const loading = ref(false);
const failed = ref(false);

async function load(uuid: string) {
  loading.value = true;
  failed.value = false;
  try {
    const got = await api.observation(uuid);
    if (props.loc.uuid === uuid) info.value = got;
  } catch {
    if (props.loc.uuid === uuid) failed.value = true;
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.loc.uuid,
  (uuid) => {
    info.value = null;
    load(uuid);
  },
  { immediate: true },
);
// Reload once an edit to this observation (label, identity) has landed.
watch(
  () => [props.loc.concept, identity.of(props.loc)],
  () => {
    if (!edits.saving) load(props.loc.uuid);
  },
);

const shown = computed<ShownAssociation[]>(() => {
  const list = (info.value?.associations ?? [])
    .map(describeAssociation)
    .filter((a): a is ShownAssociation => a !== null);
  return list.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
});
const of = (kind: ShownAssociation["kind"]) => shown.value.filter((a) => a.kind === kind);
// population-quantity has its own row; the box keeps it current after edits.
const counts = computed(() => of("count").filter((a) => a.name !== "population-quantity"));

/** Group size being typed. */
const count = ref("");
watch(
  () => props.loc.uuid,
  () => (count.value = ""),
);

/** Mark this box, or the selection it is part of, as drawn around a group. */
function setGroup(value: string | null) {
  const uuids = selection.selected.has(props.loc.uuid) ? selection.ordered : [props.loc.uuid];
  edits.setPopulation(uuids, value);
  count.value = "";
}

function setCount() {
  const n = Number(count.value.trim());
  if (Number.isInteger(n) && n >= 1 && n <= 999999) setGroup(String(n));
}
const number = computed(() => identity.of(props.loc) ?? of("identity")[0]?.value ?? null);
const certainty = computed(() => of("certainty")[0]?.value ?? null);

/**
 * Other boxes on this page that are the same individual. Real dives reuse
 * a number across concepts (VARS annotation offers old numbers per
 * concept), so the concept must match too.
 */
const sightings = computed(() => {
  const n = number.value;
  if (!n) return [];
  return results.list.filter(
    (l) =>
      l.video_sequence_name === props.loc.video_sequence_name &&
      l.concept === props.loc.concept &&
      identity.of(l) === n,
  );
});

function selectSightings() {
  selection.clear();
  for (const l of sightings.value) selection.click(l.uuid, "toggle");
}

function link() {
  if (!selection.selected.has(props.loc.uuid)) selection.pick(props.loc.uuid);
  edits.dialog = { kind: "identity" };
}

const duration = computed(() => {
  const ms = info.value?.duration_millis;
  return ms ? `${(ms / 1000).toFixed(1)} s` : "";
});
</script>

<template>
  <section class="observation">
    <span class="eyebrow">
      Observation
      <Icon v-if="loading" name="spinner" :size="11" />
    </span>

    <div class="identity" :class="{ linked: number }">
      <div class="who">
        <template v-if="number">
          <span class="num">#{{ number }}</span>
          <span class="faint">
            individual in {{ loc.video_sequence_name }}<template v-if="certainty"> · {{ certainty }}</template>
          </span>
        </template>
        <span v-else class="faint">Not linked to an individual</span>
      </div>
      <button
        v-if="sightings.length > 1"
        class="btn sm ghost"
        title="Select every sighting of this individual on the page"
        @click="selectSightings"
      >
        {{ plural(sightings.length, "sighting") }}
      </button>
      <button class="btn sm" title="Link to an individual (N)" @click="link">
        {{ number ? "Change" : "Link" }}
      </button>
    </div>

    <div class="group" :class="{ on: loc.population }">
      <span class="faint what">{{ loc.population ? `Box around ${groupOf(loc.population)}` : "Box around one animal" }}</span>
      <input
        v-model="count"
        class="input"
        inputmode="numeric"
        placeholder="How many"
        title="population-quantity: how many animals the box holds; Enter to set"
        @keydown.enter.prevent="setCount"
      />
      <button class="btn sm" title="population-quantity 999: a bunch, not counted" @click="setGroup(MANY)">A bunch</button>
      <button v-if="loc.population" class="btn sm ghost" title="Remove population-quantity" @click="setGroup(null)">One</button>
    </div>

    <blockquote v-for="(a, i) in of('text')" :key="`t${i}`" :title="a.name">
      {{ a.value }}
    </blockquote>

    <div v-if="of('relation').length" class="relations">
      <span v-for="(a, i) in of('relation')" :key="`r${i}`" class="relation">
        <span class="faint">{{ a.name }}</span>
        <span class="dot" :style="{ background: conceptColor(a.target!) }" />
        <strong>{{ a.target }}</strong>
        <span v-if="a.value" class="faint">({{ a.value }})</span>
      </span>
    </div>

    <div v-if="of('descriptor').length || of('behavior').length || counts.length" class="chips">
      <span v-for="(a, i) in counts" :key="`c${i}`" class="chip count">
        {{ a.name }} <strong>{{ a.value ?? "yes" }}</strong>
      </span>
      <span v-for="(a, i) in of('descriptor')" :key="`d${i}`" class="chip">
        {{ a.name }} <strong>{{ a.value }}</strong>
      </span>
      <span v-for="(a, i) in of('behavior')" :key="`b${i}`" class="chip behavior">{{ a.name }}</span>
    </div>

    <div v-if="of('sample').length" class="samples">
      <span v-for="(a, i) in of('sample')" :key="`s${i}`">
        <Icon name="tag" :size="12" />
        {{ a.name }}
        <strong>{{ [a.target, a.value].filter(Boolean).join(" · ") }}</strong>
      </span>
    </div>

    <dl v-if="info" class="meta">
      <template v-if="info.observation_timestamp">
        <dt>Annotated</dt>
        <dd>{{ formatTimestamp(info.observation_timestamp) }}</dd>
      </template>
      <template v-if="info.activity">
        <dt>Activity</dt>
        <dd>{{ info.activity }}</dd>
      </template>
      <template v-if="duration">
        <dt>Duration</dt>
        <dd>{{ duration }}</dd>
      </template>
      <template v-if="info.boxes > 1">
        <dt>Boxes</dt>
        <dd>{{ info.boxes }} on this observation</dd>
      </template>
    </dl>
    <p v-if="failed" class="faint">Could not load the observation from VARS.</p>
    <p v-else-if="info && !shown.length" class="faint none">No other associations.</p>
  </section>
</template>

<style scoped>
.observation {
  gap: 8px;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.group {
  display: flex;
  align-items: center;
  gap: 6px;
}
.group .what {
  flex: 1 1 auto;
  min-width: 0;
}
.group.on .what {
  color: var(--warn);
}
.group .input {
  width: 84px;
  padding: 2px 6px;
  font-size: 12px;
}
.identity {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
}
.identity.linked {
  border-style: solid;
  border-color: rgba(63, 208, 201, 0.4);
  background: var(--accent-soft);
}
.who {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
}
.num {
  color: var(--accent-strong);
  font: 700 16px var(--mono);
}
blockquote {
  margin: 0;
  padding: 6px 10px;
  border-left: 3px solid var(--warn);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  background: rgba(242, 194, 91, 0.06);
  color: var(--text);
  font-size: 13px;
}
.relations {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
}
.relation {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.chip {
  padding: 2px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  color: var(--text-dim);
  font-size: 12px;
}
.chip strong {
  margin-left: 2px;
  color: var(--text);
  font-weight: 600;
}
.chip.behavior {
  border-style: dashed;
  color: var(--text);
}
.chip.count {
  border-color: rgba(107, 216, 142, 0.35);
}
.samples {
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--text-dim);
  font-size: 12.5px;
}
.samples span {
  display: flex;
  align-items: center;
  gap: 6px;
}
.samples strong {
  color: var(--text);
  font-weight: 600;
}
.meta {
  display: grid;
  grid-template-columns: 90px 1fr;
  gap: 3px 10px;
  margin: 0;
  font-size: 12.5px;
}
.meta dt {
  color: var(--text-faint);
}
.meta dd {
  margin: 0;
}
.none {
  margin: 0;
  font-size: 12px;
}
</style>
