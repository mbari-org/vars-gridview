<script setup lang="ts">
import { computed } from "vue";
import type { Localization } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { useAnalysis } from "@/stores/analysis";
import { useEdits } from "@/stores/edits";
import { usePrefs } from "@/stores/prefs";
import { useQuery } from "@/stores/query";
import { useSelection } from "@/stores/selection";

/**
 * What a box's nearest neighbours across VARS say it is, rank by rank,
 * with one click to take a suggestion as the label.
 */
const props = defineProps<{ loc: Localization }>();

const analysis = useAnalysis();
const edits = useEdits();
const selection = useSelection();
const query = useQuery();
const { prefs } = usePrefs();

const s = computed(() => analysis.suggestions[props.loc.uuid] ?? null);
const agreement = computed(() => analysis.agreement(props.loc));
const doubtful = computed(() => analysis.doubtful.has(props.loc.uuid));
const MODEL_LABEL: Record<string, string> = { dinov3: "DINOv3", bioclip2: "BioCLIP 2", siglip2: "SigLIP 2" };

/** Label the box (and the rest of the selection, if it is part of it). */
function apply(concept: string) {
  if (!selection.selected.has(props.loc.uuid)) selection.pick(props.loc.uuid);
  edits.label(concept, null);
}

const pct = (p: number) => `${Math.round(p * 100)}%`;
</script>

<template>
  <section class="suggest">
    <div class="head">
      <span class="eyebrow"><Icon name="sparkle" :size="12" /> Neighbours across VARS</span>
      <button
        class="btn ghost sm"
        :disabled="!!analysis.classifying"
        :title="`Ask the ${prefs.neighbors} nearest boxes (${MODEL_LABEL[prefs.classifyModel]})`"
        @click="analysis.classify(selection.selected.has(loc.uuid) ? selection.ordered : [loc.uuid])"
      >
        <Icon :name="analysis.classifying ? 'spinner' : 'sparkle'" :size="13" />
        {{ s ? "Check again" : "Check label" }}
      </button>
    </div>

    <template v-if="s">
      <div v-if="s.suggestion" class="verdict" :class="{ doubtful }">
        <span class="dot" :style="{ background: conceptColor(s.suggestion.name) }" />
        <div class="what">
          <strong>{{ s.suggestion.name }}</strong>
          <span class="faint">
            {{ s.suggestion_rank === "concept" ? "" : `${s.suggestion_rank} · ` }}{{ pct(s.suggestion.p) }} of the vote
          </span>
        </div>
        <button
          v-if="s.suggestion.name !== loc.concept"
          class="btn sm primary"
          title="Label it this (also verifies)"
          @click="apply(s.suggestion.name)"
        >
          Use
        </button>
        <span v-else class="agree"><Icon name="check" :size="13" /> Agrees</span>
      </div>
      <p v-if="s.relation === 'refines' && loc.concept === s.at" class="faint note">
        More specific than the current label.
      </p>
      <p v-else-if="s.relation === 'contains' && loc.concept === s.at" class="faint note">
        The current label falls under it, so they agree.
      </p>
      <p v-else class="faint none">Neighbours don't agree on any label above {{ pct(prefs.threshold) }}.</p>
      <p v-if="agreement !== null" class="faint support">
        {{ pct(agreement) }} back the current label, {{ loc.concept }}.
      </p>

      <ul class="votes">
        <li v-for="v in s.concepts" :key="v.name">
          <button :disabled="v.name === loc.concept" :title="`Label it ${v.name}`" @click="apply(v.name)">
            <span class="dot" :style="{ background: conceptColor(v.name) }" />
            <span class="name">{{ v.name }}</span>
            <span class="bar"><span :style="{ width: pct(v.p) }" /></span>
            <span class="p">{{ pct(v.p) }}</span>
          </button>
        </li>
      </ul>

      <details v-if="s.ranks.length" class="ranks">
        <summary>Taxonomy</summary>
        <ul>
          <li v-for="r in s.ranks" :key="r.rank">
            <span class="rank">{{ r.rank }}</span>
            <button class="taxon" :title="`Label it ${r.name}`" @click="apply(r.name)">{{ r.name }}</button>
            <span class="bar"><span :style="{ width: pct(r.p) }" /></span>
            <span class="p">{{ pct(r.p) }}</span>
          </li>
        </ul>
      </details>
    </template>

    <div class="similar">
      <button class="btn sm ghost" title="Search VARS for boxes like this one" @click="query.findSimilar([loc])">
        <Icon name="search" :size="13" /> Find similar
      </button>
      <button
        class="btn sm ghost"
        title="Search VARS for boxes like this one, labeled the same"
        @click="query.findSimilar([loc], true)"
      >
        Same label
      </button>
    </div>
  </section>
</template>

<style scoped>
.suggest {
  gap: 8px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.head .btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.verdict {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
}
.verdict.doubtful {
  border-color: rgba(242, 194, 91, 0.5);
  background: rgba(242, 194, 91, 0.06);
}
.what {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.what strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.what .faint {
  font-size: 12px;
}
.agree {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--verified);
  font-size: 12px;
}
.dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.none,
.note,
.support {
  margin: 0;
  font-size: 12px;
}
.votes,
.ranks ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.votes button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 70px 36px;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.votes button:hover:not(:disabled) {
  background: var(--bg-raised);
}
.votes button:disabled {
  cursor: default;
  opacity: 0.75;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar {
  height: 5px;
  border-radius: 3px;
  background: var(--line);
}
.bar span {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
}
.p {
  color: var(--text-dim);
  font: 11.5px var(--mono);
  text-align: right;
}
.ranks summary {
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
}
.ranks li {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) 60px 36px;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  font-size: 12px;
}
.rank {
  color: var(--text-faint);
}
.taxon {
  overflow: hidden;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.taxon:hover {
  color: var(--accent);
}
.similar {
  display: flex;
  gap: 4px;
}
.similar .btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
