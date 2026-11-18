<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from "vue";
import DeleteDialog from "@/components/DeleteDialog.vue";
import Gallery from "@/components/Gallery.vue";
import Inspector from "@/components/Inspector.vue";
import LabelPalette from "@/components/LabelPalette.vue";
import QueryPanel from "@/components/QueryPanel.vue";
import ShortcutsDialog from "@/components/ShortcutsDialog.vue";
import ContextMenu from "@/components/ContextMenu.vue";
import IdentityDialog from "@/components/IdentityDialog.vue";
import ActivityDialog from "@/components/ActivityDialog.vue";
import MobileNav from "@/components/MobileNav.vue";
import { compact, MIN_GALLERY, narrow, QUERY_WIDTH } from "@/composables/layout";
import BalanceDialog from "@/components/BalanceDialog.vue";
import SettingsDialog from "@/components/SettingsDialog.vue";
import SkippedDialog from "@/components/SkippedDialog.vue";
import Toasts from "@/components/Toasts.vue";
import TopBar from "@/components/TopBar.vue";
import { isTyping, primaryModifier } from "@/lib/keys";
import { useAnalysis } from "@/stores/analysis";
import { usePrefs } from "@/stores/prefs";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useLibrary } from "@/stores/library";
import { openLinkedQuery } from "@/composables/queryFiles";
import { reopenStage, signOffStage } from "@/composables/coverage";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useView } from "@/stores/view";

const view = useView();
const edits = useEdits();
const selection = useSelection();
const results = useResults();
const query = useQuery();
const analysis = useAnalysis();
const { prefs } = usePrefs();

const selectedLocs = () => selection.ordered.map((u) => results.items[u]).filter(Boolean);

async function sortBySimilarity() {
  if (await analysis.scoreSimilarity(selection.ordered)) {
    view.sortId = "similarity";
    view.descending = true;
  }
}

/**
 * With "advance" on, a keyboard action on a single box moves to the next
 * shown box, so triage goes box by box without reaching for the arrows.
 */
function advancing(act: () => unknown) {
  const ids = view.visibleIds;
  const current = selection.count === 1 ? selection.ordered[0] : null;
  const next = prefs.advance && current ? ids[ids.indexOf(current) + 1] : undefined;
  act();
  if (next) selection.click(next);
}

function onKey(event: KeyboardEvent) {
  const mod = primaryModifier(event);
  if (mod && event.key === "Enter") {
    event.preventDefault();
    // Leaving a field applies what was typed in it (the description).
    (document.activeElement as HTMLElement | null)?.blur?.();
    query.run();
    return;
  }
  if (mod && event.key.toLowerCase() === "s" && !edits.dialog) {
    event.preventDefault();
    view.queryOpen = true;
    library.saveRequests++;
    return;
  }
  if (mod && event.key === ",") {
    event.preventDefault();
    edits.dialog = { kind: "settings" };
    return;
  }
  if (edits.dialog && event.key === "Escape") {
    event.preventDefault();
    edits.dialog = null;
    return;
  }
  if (edits.dialog || isTyping(event) || event.altKey && !["ArrowLeft", "ArrowRight"].includes(event.key)) {
    return;
  }
  const has = selection.count > 0;
  // Letters go by Shift, not case, so Caps Lock can't turn verify into unverify.
  const letter = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const shift = event.shiftKey;
  const handled = (() => {
    if (mod && letter === "a") return selection.selectAll(), true;
    if (mod && letter === "z") return (shift ? edits.redo() : edits.undo()), true;
    if (mod && letter === "y") return edits.redo(), true;
    if (mod || event.metaKey || event.ctrlKey) return false;
    switch (letter) {
      case "Escape":
        return selection.clear(), true;
      case "l":
        return has && ((edits.dialog = { kind: "label" }), true);
      case "v":
        return has && (advancing(() => edits.verify(!shift)), true);
      case "t":
        return has && (advancing(() => edits.training(!shift)), true);
      case "a":
        return has && !shift && (advancing(() => edits.verifyAndTrain()), true);
      case "e":
        if (!selection.focused) return false;
        if (shift) reopenStage();
        else signOffStage();
        return true;
      case "Delete":
      case "Backspace":
        return has && (edits.askDelete(), true);
      case "[":
        return results.step(-1), true;
      case "]":
        return results.step(1), true;
      case "ArrowLeft":
      case "ArrowRight":
        if (!event.altKey) return false;
        return results.step(event.key === "ArrowLeft" ? -1 : 1), true;
      case "g": {
        const order = ["box", "frame", "map"] as const;
        view.groupBy = order[(order.indexOf(view.groupBy) + 1) % order.length];
        return true;
      }
      case "s":
        if (!has) return false;
        if (shift) query.findSimilar(selectedLocs());
        else sortBySimilarity();
        return true;
      case "c":
        return has && (analysis.classify(selection.ordered), true);
      case "n":
        return has && ((edits.dialog = { kind: "identity" }), true);
      case "1": case "2": case "3": case "4": case "5": case "6": case "7": case "8": case "9": {
        const favorite = prefs.favorites[Number(letter) - 1];
        if (!has || !favorite) return false;
        advancing(() => edits.label(favorite.concept, favorite.part));
        return true;
      }
      case "j":
        return selection.stepFrame(1), true;
      case "k":
        return selection.stepFrame(-1), true;
      case "\\":
        return (view.queryOpen = !view.queryOpen), true;
      case "i":
        return (view.inspectorOpen = !view.inspectorOpen), true;
      case "/":
        return document.getElementById("gallery-search")?.focus(), true;
      case "?":
        return (edits.dialog = { kind: "shortcuts" }), true;
      default:
        return false;
    }
  })();
  if (handled) event.preventDefault();
}

// Closing the tab while edits are still on their way would lose them.
function onBeforeUnload(event: BeforeUnloadEvent) {
  if (edits.saving) event.preventDefault();
}

const library = useLibrary();

// A query that ran shows its boxes: leave the query pane or drawer.
watch(
  () => results.resultSet,
  () => {
    if (narrow.value && view.pane === "query" && results.hasQueried) view.pane = "gallery";
    else if (compact.value && !narrow.value) view.queryOpen = false;
  },
);

onMounted(() => {
  window.addEventListener("keydown", onKey);
  window.addEventListener("hashchange", openLinkedQuery);
  openLinkedQuery();
  window.addEventListener("beforeunload", onBeforeUnload);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("hashchange", openLinkedQuery);
  window.removeEventListener("beforeunload", onBeforeUnload);
});
</script>

<template>
  <div
    class="workspace"
    :class="{
      'query-open': view.queryOpen && !compact,
      'inspector-open': view.inspectorOpen,
      narrow,
      drawer: compact && !narrow && view.queryOpen,
    }"
    :style="{
      '--inspector-width': `min(${view.inspectorWidth}px, calc(100vw - ${(view.queryOpen && !compact ? QUERY_WIDTH : 0) + MIN_GALLERY}px))`,
    }"
  >
    <TopBar class="top" />
    <QueryPanel v-if="narrow ? view.pane === 'query' : view.queryOpen" class="query" />
    <div v-if="compact && !narrow && view.queryOpen" class="drawer-scrim" @click="view.queryOpen = false" />
    <Gallery v-show="!narrow || view.pane === 'gallery'" class="gallery" />
    <Inspector v-if="narrow ? view.pane === 'inspector' : view.inspectorOpen" class="inspector" />
    <MobileNav v-if="narrow" class="nav" />
    <LabelPalette v-if="edits.dialog?.kind === 'label' || edits.dialog?.kind === 'create' || edits.dialog?.kind === 'proposal'" />
    <DeleteDialog v-if="edits.dialog?.kind === 'delete'" />
    <ShortcutsDialog v-if="edits.dialog?.kind === 'shortcuts'" />
    <SkippedDialog v-if="edits.dialog?.kind === 'skipped'" />
    <SettingsDialog v-if="edits.dialog?.kind === 'settings'" />
    <IdentityDialog v-if="edits.dialog?.kind === 'identity'" />
    <ActivityDialog v-if="edits.dialog?.kind === 'activity'" />
    <BalanceDialog v-if="edits.dialog?.kind === 'balance'" />
    <ContextMenu />
    <Toasts />
  </div>
</template>

<style scoped>
.workspace {
  display: grid;
  grid-template-rows: 48px minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: "top" "gallery";
  height: 100%;
}
.workspace.query-open {
  grid-template-columns: 300px minmax(0, 1fr);
  grid-template-areas: "top top" "query gallery";
}
.workspace.inspector-open {
  grid-template-columns: minmax(0, 1fr) var(--inspector-width);
  grid-template-areas: "top top" "gallery inspector";
}
.workspace.query-open.inspector-open {
  grid-template-columns: 300px minmax(0, 1fr) var(--inspector-width);
  grid-template-areas: "top top top" "query gallery inspector";
}
.top {
  grid-area: top;
}
/* Narrow: one pane at a time over a tab bar. */
.workspace.narrow {
  grid-template-rows: 48px minmax(0, 1fr) auto;
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: "top" "main" "nav";
}
.workspace.narrow .query,
.workspace.narrow .gallery,
.workspace.narrow .inspector {
  grid-area: main;
  width: auto;
  border: 0;
}
.nav {
  grid-area: nav;
}
/* Compact: the query panel slides over the gallery. */
.workspace {
  position: relative;
}
.workspace.drawer .query {
  position: absolute;
  z-index: 40;
  top: 48px;
  bottom: 0;
  left: 0;
  width: min(340px, 90vw);
  box-shadow: var(--shadow);
}
.drawer-scrim {
  position: absolute;
  z-index: 39;
  inset: 48px 0 0;
  background: rgba(0, 0, 0, 0.35);
}
.query {
  grid-area: query;
}
.gallery {
  grid-area: gallery;
}
.inspector {
  grid-area: inspector;
}
</style>
