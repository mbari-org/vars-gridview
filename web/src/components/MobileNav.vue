<script setup lang="ts">
// Tab bar for narrow screens: the query, the boxes, and the box in focus.
import Icon from "@/components/Icon.vue";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useView } from "@/stores/view";

const view = useView();
const query = useQuery();
const results = useResults();
const selection = useSelection();
</script>

<template>
  <nav class="tabs" aria-label="Panes">
    <button :class="{ on: view.pane === 'query' }" @click="view.pane = 'query'">
      <Icon name="search" :size="18" />
      <span>Query<template v-if="query.filters.length"> ({{ query.filters.length }})</template></span>
    </button>
    <button :class="{ on: view.pane === 'gallery' }" @click="view.pane = 'gallery'">
      <Icon name="grid" :size="18" />
      <span>{{ results.hasQueried ? `${view.visible.length.toLocaleString()} boxes` : "Boxes" }}</span>
    </button>
    <button
      :class="{ on: view.pane === 'inspector' }"
      :disabled="!selection.focused"
      @click="view.pane = 'inspector'"
    >
      <Icon name="focus" :size="18" />
      <span>{{ selection.focused ? selection.focused.concept : "Box" }}</span>
    </button>
  </nav>
</template>

<style scoped>
.tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--line);
  background: var(--bg-panel);
  padding-bottom: env(safe-area-inset-bottom);
}
button {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  height: 54px;
  padding: 0 6px;
  border: 0;
  background: none;
  color: var(--text-dim);
  font-size: 11.5px;
  cursor: pointer;
}
button span {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
button.on {
  color: var(--accent);
}
button:disabled {
  opacity: 0.4;
}
</style>
