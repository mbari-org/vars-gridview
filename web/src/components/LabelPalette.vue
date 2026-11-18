<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { api } from "@/api/client";
import type { Box } from "@/api/types";
import { topLabels } from "@/lib/classify";
import { conceptColor } from "@/lib/color";
import { rankMatches } from "@/lib/fuzzy";
import { labelOf } from "@/lib/labels";
import { load, save } from "@/lib/storage";
import { useEdits } from "@/stores/edits";
import { usePrefs } from "@/stores/prefs";
import { useProposals } from "@/stores/proposals";
import { useReference } from "@/stores/reference";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";

const edits = useEdits();
const { prefs } = usePrefs();
const reference = useReference();
const selection = useSelection();
const results = useResults();
const proposals = useProposals();

const text = ref("");
const partText = ref("");
const part = ref<string | null>(null);
const active = ref(0);
const field = ref<"concept" | "part">("concept");
const conceptInput = ref<HTMLInputElement>();
const partInput = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const recents = ref<string[]>(load("recentConcepts", []));
const error = ref("");

onMounted(() => {
  conceptInput.value?.focus();
  reference.ensure("concepts").catch((e) => (error.value = e.message));
  reference.ensure("parts").catch(() => undefined);
  if (creating.value) suggestNew(creating.value.sourceId, creating.value.box);
});

/** For a box just drawn: what its nearest neighbors across VARS are, best
 * first, so Enter takes the top one without typing. */
const drawnSuggested = ref<{ name: string; p: number }[]>([]);
const drawnSuggesting = ref(false);
async function suggestNew(sourceId: string, box: Box) {
  drawnSuggesting.value = true;
  try {
    const [s] = await api.suggestFor(sourceId, [box], prefs.classifyModel, prefs.neighbors, prefs.threshold);
    drawnSuggested.value = topLabels(s);
  } catch {
    // No vector search here, or it failed: the palette works as before.
  } finally {
    drawnSuggesting.value = false;
  }
}

/** Labeling an object proposal, rather than a box in VARS. */
const proposal = computed(() =>
  edits.dialog?.kind === "proposal" ? (proposals.proposals.find((p) => p.key === (edits.dialog as { key: string }).key) ?? null) : null,
);
const suggested = computed(() => (proposal.value ? topLabels(proposals.suggestions[proposal.value.key] ?? null) : drawnSuggested.value));
const suggesting = computed(() =>
  proposal.value ? proposals.suggesting && !(proposal.value.key in proposals.suggestions) : drawnSuggesting.value,
);

/** The selection's current labels, most common first. */
const current = computed(() => {
  const counts = new Map<string, number>();
  // A new box: what is already on its frame is the likeliest label.
  const boxes =
    edits.dialog?.kind === "create"
      ? results.onSameFrame(edits.dialog.sourceId)
      : [...selection.selected].map((u) => results.items[u]).filter(Boolean);
  for (const l of boxes) counts.set(l.concept, (counts.get(l.concept) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
});

/** Vote shares of suggested labels shown in the list, by name. */
const shares = computed(() => new Map(suggested.value.map((s) => [s.name, s.p])));

const options = computed(() => {
  if (field.value === "part") {
    const parts = reference.parts ?? [];
    return rankMatches(parts, partText.value, 30);
  }
  const concepts = reference.concepts ?? [];
  if (!text.value.trim()) {
    const seen = new Set<string>();
    return [...suggested.value.map((s) => s.name), ...recents.value, ...current.value]
      .filter((c) => !seen.has(c) && seen.add(c))
      .slice(0, 12 + suggested.value.length);
  }
  return rankMatches(concepts, text.value, 40);
});
/** Where the list's sections start, when nothing is typed. */
const browsing = computed(() => field.value === "concept" && !text.value.trim());
watch(options, () => (active.value = 0));
watch(active, async () => {
  await nextTick();
  list.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
});

function close() {
  edits.dialog = null;
}

/** Naming a box just drawn on the stage, rather than relabeling. */
const creating = computed(() => (edits.dialog?.kind === "create" ? edits.dialog : null));

/** Favorites are concept + part; the palette's part field decides which. */
function favoriteIndex(concept: string) {
  return prefs.favorites.findIndex((f) => f.concept === concept && (f.part ?? null) === (part.value ?? null));
}
const isFavorite = (concept: string) => favoriteIndex(concept) >= 0;
function favoriteKey(concept: string) {
  const i = favoriteIndex(concept);
  return i >= 0 && i < 9 ? String(i + 1) : "";
}
function toggleFavorite(concept: string) {
  const i = favoriteIndex(concept);
  prefs.favorites =
    i >= 0
      ? prefs.favorites.filter((_, j) => j !== i)
      : [...prefs.favorites, { concept, part: part.value ?? null }];
}

function apply(concept: string | null) {
  const p = proposal.value;
  if (p) {
    if (!concept) return;
    recents.value = [concept, ...recents.value.filter((c) => c !== concept)].slice(0, 8);
    save("recentConcepts", recents.value);
    proposals.setLabel(p.key, concept);
    close();
    return;
  }
  if (!concept && !part.value) return;
  const drawn = creating.value;
  if (drawn) {
    // A new box needs a concept; the part is optional.
    if (!concept) return;
    recents.value = [concept, ...recents.value.filter((c) => c !== concept)].slice(0, 8);
    save("recentConcepts", recents.value);
    close();
    edits.create(drawn.sourceId, drawn.box, concept, part.value);
    return;
  }
  if (concept) {
    recents.value = [concept, ...recents.value.filter((c) => c !== concept)].slice(0, 8);
    save("recentConcepts", recents.value);
  }
  close();
  edits.label(concept, part.value);
}

function choose(option: string) {
  if (field.value === "part") {
    part.value = option;
    partText.value = "";
    field.value = "concept";
    conceptInput.value?.focus();
  } else {
    apply(option);
  }
}

function onKey(event: KeyboardEvent) {
  const n = options.value.length;
  if (event.key === "ArrowDown") active.value = Math.min(active.value + 1, n - 1);
  else if (event.key === "ArrowUp") active.value = Math.max(active.value - 1, 0);
  else if (event.key === "Enter") {
    const option = options.value[active.value];
    if (option) choose(option);
    else if (field.value === "concept" && !text.value.trim() && part.value) apply(null);
  } else if (event.key === "Tab" && !proposal.value) {
    field.value = field.value === "concept" ? "part" : "concept";
    nextTick(() => (field.value === "part" ? partInput : conceptInput).value?.focus());
  } else if (event.key === "Escape") close();
  else return;
  event.preventDefault();
}
</script>

<template>
  <div class="scrim" @mousedown.self="close">
    <div
      class="palette"
      role="dialog"
      :aria-label="proposal ? 'Label the proposal' : creating ? 'Name the new box' : 'Label boxes'"
      @keydown="onKey"
    >
      <div class="head">
        <template v-if="proposal">
          <span>
            Proposal <span class="faint mono">{{ proposal.box.width }} x {{ proposal.box.height }}, {{ proposal.confidence.toFixed(2) }}</span>
          </span>
          <span v-if="proposal.label" class="faint">now {{ proposal.label }}{{ proposal.weak ? " (best guess)" : "" }}</span>
          <button class="btn ghost sm remove" title="Leave this proposal out" @click="proposals.remove(proposal.key); close()">
            <Icon name="trash" :size="13" /> Remove
          </button>
        </template>
        <span v-else-if="creating">
          New box <span class="faint mono">{{ creating.box.width }} x {{ creating.box.height }}</span>
        </span>
        <span v-else>Label {{ selection.count.toLocaleString() }} {{ selection.count === 1 ? "box" : "boxes" }}</span>
        <span v-if="current.length && !creating && !proposal" class="faint">
          now {{ current.slice(0, 3).join(", ") }}{{ current.length > 3 ? ", ..." : "" }}
        </span>
      </div>
      <div class="fields">
        <label class="field concept" :class="{ on: field === 'concept' }">
          <Icon name="search" class="faint" />
          <input
            ref="conceptInput"
            v-model="text"
            placeholder="Concept"
            @focus="field = 'concept'"
          />
        </label>
        <label v-if="!proposal" class="field part" :class="{ on: field === 'part' }">
          <span class="faint">Part</span>
          <input
            ref="partInput"
            v-model="partText"
            :placeholder="part ?? (creating ? 'self' : 'unchanged')"
            @focus="field = 'part'"
          />
          <button v-if="part" class="clear" title="Leave part unchanged" @click="part = null">
            <Icon name="x" :size="12" />
          </button>
        </label>
      </div>
      <p v-if="error" class="error">{{ error }}</p>
      <ul ref="list" class="options">
        <li v-if="browsing && suggesting && !suggested.length" class="section faint">
          <Icon name="spinner" :size="12" /> Asking similar boxes across VARS...
        </li>
        <template v-for="(option, i) in options" :key="option">
        <li v-if="browsing && i === 0 && shares.has(option)" class="section faint">Suggested by similar boxes</li>
        <li
          v-if="browsing && !shares.has(option) && (i === 0 || shares.has(options[i - 1]))"
          class="section faint"
        >
          Recent and current
        </li>
        <li
          :class="{ active: i === active }"
          @mouseenter="active = i"
          @mousedown.prevent="choose(option)"
        >
          <span
            v-if="field === 'concept'"
            class="dot"
            :style="{ background: conceptColor(option) }"
          />
          <span class="name">{{ option }}</span>
          <span v-if="browsing && shares.has(option)" class="share faint">{{ Math.round(shares.get(option)! * 100) }}%</span>
          <span v-if="field === 'concept' && part" class="faint">{{ labelOf({ concept: option, part }) }}</span>
          <button
            v-if="field === 'concept'"
            class="star"
            :class="{ on: isFavorite(option) }"
            :title="isFavorite(option) ? 'Remove from favorites' : 'Add to favorites (apply with 1-9)'"
            @mousedown.prevent.stop="toggleFavorite(option)"
          >
            &#9733;<span v-if="favoriteKey(option)" class="key">{{ favoriteKey(option) }}</span>
          </button>
        </li>
        </template>
        <li v-if="!options.length && (text || partText)" class="none faint">No matches</li>
        <li v-if="!reference.concepts && !error" class="none faint">
          <Icon name="spinner" :size="14" /> Loading concepts...
        </li>
      </ul>
      <div class="foot faint">
        <span><kbd>&uarr;</kbd><kbd>&darr;</kbd> choose</span>
        <span><kbd>Enter</kbd> apply</span>
        <span v-if="!proposal"><kbd>Tab</kbd> part</span>
        <span><kbd>Esc</kbd> cancel</span>
        <span class="note">
          {{ proposal ? "Saved unverified when accepted" : creating ? "Saved as verified by you" : "Labeling also verifies" }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.palette {
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 32px));
  max-height: 70vh;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
  overflow: hidden;
}
.head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 12px 14px 0;
  font-weight: 600;
}
.head .faint {
  font-weight: 400;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fields {
  display: flex;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
}
.field {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--bg-input);
}
.field.on {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.field input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 15px;
}
.concept {
  flex: 1;
}
.part {
  width: 190px;
}
.part input {
  font-size: 13px;
}
@media (max-width: 599px) {
  .fields {
    flex-wrap: wrap;
  }
  .part {
    width: 100%;
  }
}
@media (pointer: coarse) {
  .foot {
    display: none;
  }
}
.clear {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: var(--bg-hover);
  cursor: pointer;
}
.options {
  flex: 1;
  min-height: 60px;
  overflow-y: auto;
  margin: 0;
  padding: 6px;
  list-style: none;
}
.options li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.options li.active {
  background: var(--bg-hover);
}
.options li.active .name {
  color: var(--accent-strong);
}
.options .section,
.options .none {
  cursor: default;
  font-size: 12px;
}
.name {
  flex: 1;
}
.head .remove {
  margin-left: auto;
}
.share {
  font: 11px var(--mono);
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.foot {
  display: flex;
  gap: 14px;
  padding: 8px 14px;
  border-top: 1px solid var(--line);
  font-size: 12px;
}
.note {
  margin-left: auto;
}
.error {
  margin: 0;
  padding: 8px 14px 0;
  color: var(--danger);
}
.star {
  margin-left: auto;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--text-faint);
  font-size: 14px;
  cursor: pointer;
  opacity: 0;
}
li:hover .star,
li.active .star,
.star.on {
  opacity: 1;
}
.star.on {
  color: var(--warn);
}
.star .key {
  margin-left: 2px;
  font: 10px var(--mono);
}
</style>
