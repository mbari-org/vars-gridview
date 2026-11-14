<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { copyText } from "@/lib/browser";
import { MANY, plural } from "@/lib/labels";
import { reopenStage, signOffStage } from "@/composables/coverage";
import { useAnalysis } from "@/stores/analysis";
import { listed, useCuration } from "@/stores/curation";
import { useEdits } from "@/stores/edits";
import { useMenu } from "@/stores/menu";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";
import { useView } from "@/stores/view";

/** Right-click menu: the selection's actions, where the pointer is. */
const menu = useMenu();
const selection = useSelection();
const results = useResults();
const edits = useEdits();
const analysis = useAnalysis();
const query = useQuery();
const view = useView();
const toasts = useToasts();
const curation = useCuration();
/** The stage's frame, when the menu is about one frame. */
const frame = computed(() => {
  const ids = new Set(boxes.value.map((b) => b.source_id));
  return ids.size === 1 && selection.focused && ids.has(selection.focused.source_id) ? selection.focused.source_id : null;
});
const frameDone = computed(() => !!frame.value && curation.status(frame.value).state === "done");

async function findCopies() {
  if (await curation.findNear(selection.ordered)) view.copies = "near";
}
const root = ref<HTMLElement>();
const pos = ref({ x: 0, y: 0 });
/** Hidden until measured, so it never shows (or widens the page) past an edge. */
const placed = ref(false);

const boxes = computed(() => selection.ordered.map((u) => results.items[u]).filter(Boolean));
const one = computed(() => (boxes.value.length === 1 ? boxes.value[0] : null));
/** Selected boxes the neighbors would label differently, and as what. */
const suggested = computed(() => {
  const assignments: Record<string, string> = {};
  for (const b of boxes.value) {
    const name = analysis.suggestions[b.uuid]?.suggestion?.name;
    if (name && name !== b.concept && analysis.doubtful.has(b.uuid)) assignments[b.uuid] = name;
  }
  return { assignments, count: Object.keys(assignments).length };
});
const allVerified = computed(() => boxes.value.every((b) => b.verifier));
const allTraining = computed(() => boxes.value.every((b) => b.training));
const anyGroup = computed(() => boxes.value.some((b) => b.population));
const media = computed(() => {
  const b = one.value;
  if (!b?.media_url) return null;
  if (b.source_kind === "image") return { label: "Open image", url: b.media_url };
  const s = Math.max((b.elapsed_time_millis ?? 0) / 1000, 0);
  return { label: "Open video at this moment", url: `${b.media_url}#t=${s.toFixed(3)}` };
});

// Keep the menu on screen.
watch(
  () => menu.at,
  async (at) => {
    placed.value = false;
    if (!at) return;
    pos.value = { x: 0, y: 0 };
    await nextTick();
    const r = root.value?.getBoundingClientRect();
    if (!r) return;
    pos.value = {
      x: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)),
    };
    placed.value = true;
  },
);

function run(action: () => unknown) {
  menu.close();
  action();
}

async function sortBySimilarity() {
  if (await analysis.scoreSimilarity(selection.ordered)) {
    view.sortId = "similarity";
    view.descending = true;
  }
}

async function copyUuids() {
  try {
    await copyText(selection.ordered.join("\n"));
    toasts.push("info", `Copied ${plural(selection.ordered.length, "UUID")}`);
  } catch {
    toasts.push("error", "Could not copy to the clipboard");
  }
}

function outside(event: MouseEvent) {
  if (menu.at && !root.value?.contains(event.target as Node)) menu.close();
}
function onKey(event: KeyboardEvent) {
  if (menu.at && event.key === "Escape") {
    event.stopImmediatePropagation();
    menu.close();
  }
}
onMounted(() => {
  document.addEventListener("mousedown", outside, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", menu.close);
});
onBeforeUnmount(() => {
  document.removeEventListener("mousedown", outside, true);
  window.removeEventListener("keydown", onKey, true);
  window.removeEventListener("blur", menu.close);
});
</script>

<template>
  <div
    v-if="menu.at && boxes.length"
    ref="root"
    class="context"
    role="menu"
    :style="{ left: `${pos.x}px`, top: `${pos.y}px`, visibility: placed ? 'visible' : 'hidden' }"
    @contextmenu.prevent
  >
    <div class="title faint">{{ one ? one.concept : plural(boxes.length, "box", "boxes") }}</div>
    <button role="menuitem" @click="run(() => (edits.dialog = { kind: 'label' }))">
      <Icon name="tag" :size="14" /> Label... <kbd>L</kbd>
    </button>
    <button role="menuitem" @click="run(() => edits.verify(!allVerified))">
      <Icon :name="allVerified ? 'undo' : 'check'" :size="14" /> {{ allVerified ? "Unverify" : "Verify" }}
      <kbd>{{ allVerified ? "&#x21E7;V" : "V" }}</kbd>
    </button>
    <button role="menuitem" @click="run(() => edits.training(!allTraining))">
      <Icon name="train" :size="14" /> {{ allTraining ? "Unmark for training" : "Mark for training" }}
      <kbd>{{ allTraining ? "&#x21E7;T" : "T" }}</kbd>
    </button>
    <button role="menuitem" @click="run(() => edits.verifyAndTrain())">
      <Icon name="check" :size="14" /> Accept <kbd>A</kbd>
    </button>
    <button role="menuitem" @click="run(() => (edits.dialog = { kind: 'identity' }))">
      <span class="hash">#</span> Same individual... <kbd>N</kbd>
    </button>
    <hr />
    <button role="menuitem" @click="run(() => analysis.classify(selection.ordered))">
      <Icon name="sparkle" :size="14" /> Check label <kbd>C</kbd>
    </button>
    <button role="menuitem" @click="run(sortBySimilarity)">
      <Icon name="sort" :size="14" /> Sort page by similarity <kbd>S</kbd>
    </button>
    <button role="menuitem" @click="run(() => query.findSimilar(boxes))">
      <Icon name="search" :size="14" /> Find similar across VARS <kbd>&#x21E7;S</kbd>
    </button>
    <button role="menuitem" @click="run(() => query.findSimilar(boxes, true))">
      <Icon name="search" :size="14" /> Find similar, same label
    </button>
    <button
      v-if="anyGroup"
      role="menuitem"
      title="Remove population-quantity: each box is one animal"
      @click="run(() => edits.setPopulation(selection.ordered, null))"
    >
      <Icon name="x" :size="14" /> Not a group: one animal each
    </button>
    <button
      v-else
      role="menuitem"
      title="population-quantity 999: one box around a bunch of animals, a crowd region for training"
      @click="run(() => edits.setPopulation(selection.ordered, MANY))"
    >
      <Icon name="copy" :size="14" /> Box around a group (a bunch)
    </button>
    <button role="menuitem" @click="run(findCopies)">
      <Icon name="copy" :size="14" /> Find copies across VARS
    </button>
    <button
      v-if="frame && curation.classes.length"
      role="menuitem"
      @click="run(() => (frameDone ? reopenStage() : signOffStage(false)))"
    >
      <Icon name="signed" :size="14" />
      {{ frameDone ? `Reopen ${listed(curation.classes)}` : `Sign off ${listed(curation.classes)}: all boxed` }}
      <kbd>{{ frameDone ? "&#x21E7;E" : "E" }}</kbd>
    </button>
    <button v-if="suggested.count" role="menuitem" @click="run(() => edits.labelEach(suggested.assignments))">
      <Icon name="sparkle" :size="14" />
      {{ one ? `Use suggestion: ${suggested.assignments[one.uuid]}` : `Use suggestions (${suggested.count})` }}
    </button>
    <hr />
    <button role="menuitem" @click="run(copyUuids)">
      <Icon name="copy" :size="14" /> Copy {{ one ? "UUID" : "UUIDs" }}
    </button>
    <a v-if="media" role="menuitem" :href="media.url" target="_blank" rel="noopener" @click="menu.close()">
      <Icon :name="one?.source_kind === 'video' ? 'video' : 'image'" :size="14" /> {{ media.label }}
    </a>
    <hr />
    <button role="menuitem" class="danger" @click="run(() => edits.askDelete())">
      <Icon name="trash" :size="14" /> Delete <kbd>Del</kbd>
    </button>
  </div>
</template>

<style scoped>
.context {
  position: fixed;
  z-index: 70;
  display: flex;
  flex-direction: column;
  min-width: 250px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
  font-size: 13px;
}
.title {
  overflow: hidden;
  padding: 4px 10px 6px;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
button,
a {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  text-align: left;
  text-decoration: none;
  cursor: pointer;
}
button:hover,
a:hover {
  background: var(--accent-soft);
}
kbd {
  margin-left: auto;
}
hr {
  width: 100%;
  margin: 4px 0;
  border: 0;
  border-top: 1px solid var(--line);
}
.hash {
  width: 14px;
  font: 700 13px var(--mono);
  text-align: center;
}
.danger {
  color: var(--danger);
}
</style>
