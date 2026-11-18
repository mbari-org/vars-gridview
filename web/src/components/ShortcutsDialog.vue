<script setup lang="ts">
import { onMounted, ref } from "vue";
import { MOD } from "@/lib/keys";
import { useEdits } from "@/stores/edits";

const edits = useEdits();
const root = ref<HTMLElement>();
onMounted(() => root.value?.focus());

const groups: [string, [string, string][]][] = [
  ["Selecting", [
    ["Click", "Select one box"],
    [`${MOD}+Click`, "Add or remove a box"],
    ["Shift+Click", "Select a range"],
    ["Arrows", "Move; Shift extends"],
    ["Space", "Toggle the current box"],
    [`${MOD}+A`, "Select all shown"],
    ["Click a frame", "Select every box on it"],
    ["Esc", "Clear selection"],
  ]],
  ["Editing", [
    ["L", "Label (double-click a tile too)"],
    ["V / Shift+V", "Verify / unverify"],
    ["T / Shift+T", "Mark / unmark for training"],
    ["A", "Accept: verify and mark for training"],
    ["Del", "Delete"],
    ["1-9", "Apply a favorite label"],
    ["N", "Link as one individual (identity reference)"],
    ["E / Shift+E", "Sign off the frame for the classes being checked and go on / reopen"],
    ["Right-click", "Actions for what's under the pointer"],
    [`${MOD}+Z`, "Undo"],
    [`${MOD}+Shift+Z / ${MOD}+Y`, "Redo"],
  ]],
  ["Analysis", [
    ["C", "Check labels with neighbors across VARS"],
    ["S", "Sort the page by similarity to the selection"],
    ["Shift+S", "Find similar boxes across VARS"],
    [`${MOD}+,`, "Settings: models, favorites, services"],
  ]],
  ["Navigating", [
    [`${MOD}+Enter`, "Run query"],
    [`${MOD}+S`, "Save the query"],
    ["[ / ]", "Previous / next page"],
    ["/", "Filter loaded boxes"],
    ["\\", "Toggle query panel"],
    ["I", "Toggle inspector"],
    ["G", "Boxes, frames or map"],
    ["J / K", "Next / previous frame"],
    ["F / Z", "Stage: whole frame / zoom to box"],
    ["B", "Stage: draw new boxes"],
    ["P", "Stage: propose boxes with the object detector"],
  ]],
];
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div
      ref="root"
      class="modal wide"
      role="dialog"
      aria-label="Keyboard shortcuts"
      tabindex="-1"
    >
      <header>Keyboard shortcuts</header>
      <div class="body grid">
        <section v-for="[title, items] in groups" :key="title">
          <span class="eyebrow">{{ title }}</span>
          <dl>
            <template v-for="[keys, what] in items" :key="keys">
              <dt><kbd>{{ keys }}</kbd></dt>
              <dd>{{ what }}</dd>
            </template>
          </dl>
        </section>
      </div>
      <footer><button class="btn" @click="edits.dialog = null">Close</button></footer>
    </div>
  </div>
</template>

<style scoped>
.wide {
  width: min(820px, calc(100vw - 32px));
  outline: none;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 18px;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 10px;
  margin: 8px 0 0;
}
dd {
  margin: 0;
  color: var(--text);
}
</style>
