<script setup lang="ts">
import Icon from "@/components/Icon.vue";
import Logo from "@/components/Logo.vue";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";
import { useSession } from "@/stores/session";
import { useView } from "@/stores/view";

const session = useSession();
const results = useResults();
const query = useQuery();
const view = useView();
const edits = useEdits();
</script>

<template>
  <header class="topbar">
    <button
      class="btn ghost icon"
      :class="{ on: view.queryOpen }"
      title="Query panel ( \ )"
      @click="view.queryOpen = !view.queryOpen"
    >
      <Icon name="panelLeft" />
    </button>
    <div class="brand">
      <Logo class="logo" />
      <span>GridView</span>
    </div>

    <div class="summary" @click="view.queryOpen = true">
      <template v-if="query.summary.length">
        <span v-for="(text, i) in query.summary.slice(0, 4)" :key="i" class="chip">{{ text }}</span>
        <span v-if="query.summary.length > 4" class="chip more">+{{ query.summary.length - 4 }}</span>
      </template>
      <span v-else class="faint">No filters</span>
    </div>

    <div class="paging">
      <Icon v-if="results.loading" name="spinner" class="dim" />
      <template v-if="results.hasQueried">
        <span class="count">
          <strong>{{ results.total.toLocaleString() }}</strong>
          <span class="dim"> boxes</span>
        </span>
        <div v-if="results.pages > 1" class="pager">
          <button
            class="btn ghost icon"
            :disabled="results.page <= 1 || results.loading"
            title="Previous page ( [ )"
            @click="results.goToPage(results.page - 1)"
          >
            <Icon name="left" />
          </button>
          <span class="mono">{{ results.page }} / {{ results.pages }}</span>
          <button
            class="btn ghost icon"
            :disabled="results.page >= results.pages || results.loading"
            title="Next page ( ] )"
            @click="results.goToPage(results.page + 1)"
          >
            <Icon name="right" />
          </button>
        </div>
      </template>
    </div>

    <div class="end">
      <label class="size" title="Tile size">
        <Icon name="image" :size="14" class="faint" />
        <input
          v-model.number="view.tileSize"
          type="range"
          min="100"
          max="400"
          step="10"
          aria-label="Tile size"
        />
      </label>
      <button class="btn ghost icon" title="Keyboard shortcuts ( ? )" @click="edits.dialog = { kind: 'shortcuts' }">
        <Icon name="keyboard" />
      </button>
      <span class="user">{{ session.username }}</span>
      <button class="btn ghost icon" title="Sign out" @click="session.signOut()">
        <Icon name="logout" />
      </button>
      <button
        class="btn ghost icon"
        :class="{ on: view.inspectorOpen }"
        title="Inspector ( i )"
        @click="view.inspectorOpen = !view.inspectorOpen"
      >
        <Icon name="panelRight" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-panel);
  min-width: 0;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 650;
  letter-spacing: 0.01em;
  padding-right: 8px;
}
.logo {
  width: 22px;
  height: 22px;
}
.summary {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
}
.chip {
  flex: none;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 9px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--bg-raised);
  color: var(--text-dim);
  font-size: 12px;
}
.chip.more {
  color: var(--text-faint);
}
.paging {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.pager {
  display: flex;
  align-items: center;
  gap: 2px;
  color: var(--text-dim);
}
.end {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.size {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-right: 8px;
}
.size input {
  width: 96px;
  accent-color: var(--accent);
}
.user {
  padding: 0 6px;
  color: var(--text-dim);
}
.btn.on {
  color: var(--accent);
}
</style>
