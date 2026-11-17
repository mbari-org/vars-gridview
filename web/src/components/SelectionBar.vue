<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { useFit } from "@/composables/fit";
import { conceptColor } from "@/lib/color";
import { useAnalysis } from "@/stores/analysis";
import { usePrefs } from "@/stores/prefs";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useView } from "@/stores/view";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";

const selection = useSelection();
const edits = useEdits();
const results = useResults();
const { prefs } = usePrefs();
const analysis = useAnalysis();
const query = useQuery();
const view = useView();
const similarOpen = ref(false);
const similarMenu = ref<HTMLElement>();

const chosen = () => selection.ordered.map((u) => results.items[u]).filter(Boolean);

async function sortBySimilarity() {
  similarOpen.value = false;
  if (await analysis.scoreSimilarity(selection.ordered)) {
    view.sortId = "similarity";
    view.descending = true;
  }
}

function findSimilar(sameLabel: boolean) {
  similarOpen.value = false;
  query.findSimilar(chosen(), sameLabel);
}

function closeOutside(event: MouseEvent) {
  if (similarOpen.value && !similarMenu.value?.contains(event.target as Node)) similarOpen.value = false;
}
onMounted(() => document.addEventListener("mousedown", closeOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", closeOutside));

// Offer the opposite action when everything selected already has the flag.
const allVerified = computed(() =>
  selection.ordered.every((u) => results.items[u]?.verifier),
);
const allTraining = computed(() =>
  selection.ordered.every((u) => results.items[u]?.training),
);

/** "Saving" shows only for saves that take a moment. */
const saving = ref(false);
let savingTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => edits.saving,
  (on) => {
    clearTimeout(savingTimer);
    if (on) savingTimer = setTimeout(() => (saving.value = true), 300);
    else saving.value = false;
  },
);
onBeforeUnmount(() => clearTimeout(savingTimer));

// Drop key hints, then words, then padding, then "selected", then wrap.
const bar = ref<HTMLElement>();
const { level: fit } = useFit(bar, 5, () => [
  String(selection.count).length,
  allVerified.value,
  allTraining.value,
  saving.value,
  prefs.favorites.length,
]);
</script>

<template>
  <Transition name="rise">
    <div v-if="selection.count && prefs.favorites.length" class="favorites" aria-label="Favorite labels">
      <button
        v-for="(f, i) in prefs.favorites.slice(0, 9)"
        :key="i"
        :title="`Label ${f.concept}${f.part && f.part !== 'self' ? ' ' + f.part : ''} (${i + 1})`"
        @click="edits.label(f.concept, f.part)"
      >
        <kbd>{{ i + 1 }}</kbd>
        <span class="dot" :style="{ background: conceptColor(f.concept) }" />
        {{ f.concept }}<span v-if="f.part && f.part !== 'self'" class="faint"> {{ f.part }}</span>
      </button>
    </div>
  </Transition>
  <Transition name="rise">
    <div
      v-if="selection.count"
      ref="bar"
      class="bar"
      :class="`fit-${fit}`"
      role="toolbar"
      aria-label="Selection actions"
    >
      <span class="count" aria-live="polite">
        <strong>{{ selection.count.toLocaleString() }}</strong>
        <template v-if="saving"> <Icon name="spinner" :size="13" class="saving" /> <span class="word">saving</span></template>
        <template v-else> <span class="word">selected</span></template>
      </span>
      <span class="sep" />
      <button class="btn ghost" @click="edits.dialog = { kind: 'label' }" title="Label (L)">
        <Icon name="tag" /> <span class="text">Label</span> <kbd>L</kbd>
      </button>
      <button
        v-if="!allVerified"
        class="btn ghost"
        @click="edits.verify(true)" title="Verify (V)">
        <Icon name="check" /> <span class="text">Verify</span> <kbd>V</kbd>
      </button>
      <button v-else class="btn ghost" @click="edits.verify(false)" title="Unverify (Shift+V)">
        <span class="slashed"><Icon name="check" /></span> <span class="text">Unverify</span> <kbd>&#x21E7;V</kbd>
      </button>
      <button
        v-if="!allTraining"
        class="btn ghost"
        @click="edits.training(true)" title="Mark for training (T)">
        <Icon name="train" /> <span class="text">Train</span> <kbd>T</kbd>
      </button>
      <button v-else class="btn ghost" @click="edits.training(false)" title="Unmark for training (Shift+T)">
        <span class="slashed"><Icon name="train" /></span> <span class="text">Untrain</span> <kbd>&#x21E7;T</kbd>
      </button>
      <button
        class="btn ghost accept"
       
        title="Verify and mark for training"
        @click="edits.verifyAndTrain()"
      >
        <Icon name="check" /> <span class="text">Accept</span> <kbd>A</kbd>
      </button>
      <span class="sep" />
      <button
        class="btn ghost"
        title="Ask the nearest neighbors across VARS what these are (C)"
        :disabled="!!analysis.classifying"
        @click="analysis.classify(selection.ordered)"
      >
        <Icon :name="analysis.classifying ? 'spinner' : 'sparkle'" /> <span class="text">Check</span> <kbd>C</kbd>
      </button>
      <button
        class="btn ghost"
        title="Link as one individual: identity reference (N)"
        @click="edits.dialog = { kind: 'identity' }"
      >
        <span class="hash">#</span> <span class="text">Individual</span> <kbd>N</kbd>
      </button>
      <div ref="similarMenu" class="menu-anchor">
        <button class="btn ghost" title="Similar boxes" :class="{ on: similarOpen }" @click="similarOpen = !similarOpen">
          <Icon name="map" /> <span class="text">Similar</span> <kbd>S</kbd>
        </button>
        <Transition name="pop">
          <div v-if="similarOpen" class="menu" role="menu">
            <button role="menuitem" @click="sortBySimilarity">
              <span>Sort this page by similarity</span> <kbd>S</kbd>
            </button>
            <button role="menuitem" @click="findSimilar(false)">
              <span>Find similar across VARS</span> <kbd>&#x21E7;S</kbd>
            </button>
            <button role="menuitem" @click="findSimilar(true)">
              <span>Find similar with the same label</span>
            </button>
          </div>
        </Transition>
      </div>
      <span class="sep" />
      <button class="btn ghost danger" @click="edits.askDelete()" title="Delete (Del)">
        <Icon name="trash" /> <span class="text">Delete</span> <kbd>Del</kbd>
      </button>
      <button class="btn ghost icon close" title="Clear selection (Esc)" @click="selection.clear()">
        <Icon name="x" />
      </button>
    </div>
  </Transition>
</template>

<style scoped>
/* Floats over the gallery it acts on, never over the stage. */
.bar {
  position: absolute;
  z-index: 30;
  bottom: 16px;
  left: 50%;
  max-width: calc(100% - 24px);
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 6px 6px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: rgba(16, 24, 30, 0.96);
  box-shadow: var(--shadow);
  backdrop-filter: blur(8px);
  white-space: nowrap;
}
.count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding-right: 6px;
  color: var(--text-dim);
}
.count strong {
  color: var(--text);
}
.sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--line-strong);
}
.btn kbd {
  margin-left: 2px;
}
.accept {
  color: var(--verified);
}
/* "Un-" actions: the same icon, struck through, so icons alone differ. */
.slashed {
  position: relative;
  display: inline-grid;
}
.slashed::after {
  content: "";
  position: absolute;
  top: 50%;
  left: -2px;
  right: -2px;
  height: 1.5px;
  background: currentColor;
  transform: rotate(45deg);
}
.saving {
  color: var(--accent);
}
.close {
  margin-left: 4px;
}
.favorites {
  position: absolute;
  z-index: 29;
  bottom: 68px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 4px;
  max-width: calc(100% - 24px);
}
.favorites button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px 3px 4px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: rgba(16, 24, 30, 0.94);
  color: var(--text);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.favorites button:hover {
  border-color: var(--accent);
}
.favorites .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.hash {
  width: 16px;
  font: 700 14px var(--mono);
  text-align: center;
}
.menu-anchor {
  position: relative;
}
.menu {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  min-width: 270px;
  padding: 4px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.menu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.menu button:hover {
  background: var(--accent-soft);
}
.btn.on {
  color: var(--accent);
}
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.12s, transform 0.12s;
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translate(-50%, 4px);
}
/* Measured fit (see useFit): drop key hints, then words, then padding,
   then the count's word, and wrap as a last resort. */
.bar:is(.fit-1, .fit-2, .fit-3, .fit-4, .fit-5) kbd,
.bar:is(.fit-2, .fit-3, .fit-4, .fit-5) .text,
.bar:is(.fit-4, .fit-5) .word {
  display: none;
}
.bar.fit-2 {
  padding-left: 10px;
}
.bar:is(.fit-3, .fit-4, .fit-5) {
  gap: 0;
  padding: 4px 4px 4px 8px;
}
.bar:is(.fit-3, .fit-4) .sep {
  margin: 0 1px;
}
.bar:is(.fit-3, .fit-4, .fit-5) .btn {
  padding-left: 7px;
  padding-right: 7px;
}
.bar.fit-5 {
  flex-wrap: wrap;
  justify-content: center;
}
.bar.fit-5 .sep {
  display: none;
}
/* Phones: closer to the edge, favorites just above. */
@container (max-width: 480px) {
  .bar {
    bottom: 8px;
  }
  .favorites {
    bottom: 56px;
    max-width: calc(100% - 16px);
  }
}
.rise-enter-active,
.rise-leave-active {
  transition: opacity 0.15s, transform 0.15s;
}
.rise-enter-from,
.rise-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
</style>
