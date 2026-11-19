<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import DisplayMenu from "@/components/DisplayMenu.vue";
import Icon from "@/components/Icon.vue";
import Logo from "@/components/Logo.vue";
import { narrow } from "@/composables/layout";
import { MOD } from "@/lib/keys";
import { type DanglingPolicy, useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";
import { deploymentName, useSession } from "@/stores/session";
import { useView } from "@/stores/view";

const session = useSession();
const results = useResults();
const query = useQuery();
const view = useView();
const edits = useEdits();

const menuOpen = ref(false);
const jumping = ref(false);
const target = ref(1);
const pageInput = ref<HTMLInputElement>();

async function startJump() {
  target.value = results.page;
  jumping.value = true;
  await nextTick();
  pageInput.value?.select();
}

function jump() {
  const page = Math.round(Number(target.value));
  jumping.value = false;
  if (page >= 1 && page !== results.page) results.goTo(page);
}
const menu = ref<HTMLElement>();
const POLICIES: { id: DanglingPolicy; label: string }[] = [
  { id: "ask", label: "Ask" },
  { id: "keep", label: "Keep" },
  { id: "delete", label: "Delete" },
];

function closeOutside(event: MouseEvent) {
  if (menuOpen.value && !menu.value?.contains(event.target as Node)) menuOpen.value = false;
}
onMounted(() => document.addEventListener("mousedown", closeOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", closeOutside));
</script>

<template>
  <header class="topbar">
    <button
      v-if="!narrow"
      class="btn ghost icon"
      :class="{ on: view.queryOpen }"
      title="Query panel ( \ )"
      @click="view.queryOpen = !view.queryOpen"
    >
      <Icon name="panelLeft" />
    </button>
    <div class="brand">
      <Logo class="logo" />
      <span v-if="!narrow">GridView</span>
    </div>

    <div v-if="narrow" class="spacer" />
    <div v-else class="summary" @click="view.queryOpen = true">
      <template v-if="query.summary.length">
        <span v-for="(text, i) in query.summary.slice(0, 4)" :key="i" class="chip">{{ text }}</span>
        <span v-if="query.summary.length > 4" class="chip more">+{{ query.summary.length - 4 }}</span>
      </template>
      <span v-else class="faint">No filters</span>
    </div>

    <div class="paging">
      <Icon v-if="results.loading" name="spinner" class="dim" />
      <template v-if="results.hasQueried">
        <span class="count" :title="`${view.frames.length.toLocaleString()} frames shown on this page`">
          <strong>{{ results.total.toLocaleString() }}</strong>
          <span class="dim"> boxes</span>
          <span class="faint frames"> · {{ view.frames.length.toLocaleString() }} frames</span>
        </span>
        <div v-if="results.pages > 1" class="pager">
          <button
            class="btn ghost icon"
            :disabled="results.page <= 1 || results.loading"
            title="Previous page ( [ )"
            @click="results.step(-1)"
          >
            <Icon name="left" />
          </button>
          <input
            v-if="jumping"
            ref="pageInput"
            v-model.number="target"
            class="jump mono"
            type="number"
            min="1"
            :max="results.pages"
            @keydown.enter.prevent="jump"
            @keydown.esc.prevent="jumping = false"
            @blur="jumping = false"
          />
          <button v-else class="page mono" title="Go to page..." @click="startJump">
            {{ results.page }} / {{ results.pages }}
          </button>
          <button
            class="btn ghost icon"
            :disabled="results.page >= results.pages || results.loading"
            title="Next page ( ] )"
            @click="results.step(1)"
          >
            <Icon name="right" />
          </button>
        </div>
      </template>
    </div>

    <div class="history">
      <button
        class="btn ghost icon"
        :disabled="!edits.canUndo"
        :title="edits.nextUndo ? `Undo: ${edits.nextUndo} (${MOD}+Z)` : 'Nothing to undo'"
        @click="edits.undo()"
      >
        <Icon name="undo" />
      </button>
      <button
        class="btn ghost icon"
        :disabled="!edits.canRedo"
        :title="edits.nextRedo ? `Redo: ${edits.nextRedo} (${MOD}+Shift+Z)` : 'Nothing to redo'"
        @click="edits.redo()"
      >
        <Icon name="redo" />
      </button>
      <span class="saving" :class="{ on: edits.saving }" title="Saving to VARS">
        <span class="pulse" />
      </span>
    </div>

    <div class="end">
      <DisplayMenu />
      <label v-if="!narrow" class="size" title="Tile size">
        <Icon name="image" :size="14" class="faint" />
        <input
          v-model.number="view.tileSize"
          type="range"
          min="60"
          max="400"
          step="10"
          aria-label="Tile size"
        />
      </label>
      <template v-if="!narrow">
      <button class="btn ghost icon" title="Training set: boxes per concept across VARS" @click="edits.dialog = { kind: 'balance' }">
        <Icon name="bars" />
      </button>
      <button class="btn ghost icon" title="Activity: who changed which boxes" @click="edits.dialog = { kind: 'activity' }">
        <Icon name="history" />
      </button>
      <button class="btn ghost icon" title="Keyboard shortcuts ( ? )" @click="edits.dialog = { kind: 'shortcuts' }">
        <Icon name="keyboard" />
      </button>
      </template>
      <div ref="menu" class="account">
        <button
          class="btn ghost user"
          :class="{ on: menuOpen }"
          :title="`${session.username} on VARS at ${deploymentName(session.razielUrl)}`"
          @click="menuOpen = !menuOpen"
        >
          <Icon :name="narrow ? 'more' : 'user'" :size="15" /> <template v-if="!narrow">{{ session.username }}</template>
        </button>
        <Transition name="pop">
          <div v-if="menuOpen" class="menu" role="menu">
            <span class="eyebrow">Signed in as {{ session.username }}</span>
            <span class="where faint" :title="session.razielUrl">VARS at {{ deploymentName(session.razielUrl) }}</span>
            <hr />
            <template v-if="narrow">
              <label class="size wide">
                <Icon name="image" :size="14" class="faint" />
                <input v-model.number="view.tileSize" type="range" min="60" max="400" step="10" aria-label="Tile size" />
              </label>
              <button class="btn ghost item" @click="menuOpen = false; edits.dialog = { kind: 'balance' }">
                <Icon name="bars" /> Training set
              </button>
              <button class="btn ghost item" @click="menuOpen = false; edits.dialog = { kind: 'activity' }">
                <Icon name="history" /> Activity
              </button>
              <hr />
            </template>
            <span class="eyebrow">Observations left with no boxes</span>
            <div class="segmented">
              <button
                v-for="p in POLICIES"
                :key="p.id"
                :class="{ on: edits.danglingPolicy === p.id }"
                @click="edits.danglingPolicy = p.id"
              >
                {{ p.label }}
              </button>
            </div>
            <button class="btn ghost item" @click="menuOpen = false; edits.dialog = { kind: 'settings' }">
              <Icon name="sliders" /> Settings <kbd class="push">{{ MOD }}+,</kbd>
            </button>
            <hr />
            <button class="btn ghost item" @click="session.signOut()">
              <Icon name="logout" /> Sign out
            </button>
          </div>
        </Transition>
      </div>
      <button
        v-if="!narrow"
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
.where {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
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
.page {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--text-dim);
  cursor: pointer;
}
.page:hover {
  background: var(--bg-raised);
  color: var(--text);
}
.jump {
  width: 64px;
  padding: 1px 4px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--bg-input);
  color: var(--text);
}
@media (max-width: 1100px) {
  .frames {
    display: none;
  }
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
.size.wide input {
  flex: 1;
}
.spacer {
  flex: 1;
}
@media (max-width: 899px) {
  .topbar {
    gap: 4px;
    padding: 0 4px;
  }
  .brand {
    padding-right: 0;
  }
  .count .dim,
  .frames {
    display: none;
  }
  .history {
    padding: 0 2px;
  }
  .menu {
    width: min(300px, calc(100vw - 16px));
  }
}
.history {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  padding: 0 6px;
  border-left: 1px solid var(--line);
  border-right: 1px solid var(--line);
}
.saving {
  display: grid;
  place-items: center;
  width: 14px;
}
.pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  opacity: 0;
  transition: opacity 0.3s;
}
.saving.on .pulse {
  opacity: 1;
  animation: pulse 1s ease-in-out infinite 0.3s both;
}
@keyframes pulse {
  50% {
    transform: scale(0.5);
    opacity: 0.4;
  }
}
.account {
  position: relative;
}
.user {
  color: var(--text-dim);
}
.menu {
  position: absolute;
  z-index: 50;
  top: calc(100% + 6px);
  right: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 300px;
  padding: 12px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.menu .segmented {
  display: flex;
}
.menu .segmented button {
  flex: 1;
}
.menu hr {
  width: 100%;
  margin: 2px 0;
  border: 0;
  border-top: 1px solid var(--line);
}
.item {
  justify-content: flex-start;
}
.push {
  margin-left: auto;
}
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.12s, transform 0.12s;
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.btn.on {
  color: var(--accent);
}
</style>
