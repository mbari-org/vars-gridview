<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { StoredQuery } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { copyJson, copyLink, draggingOut, dragQuery, exportAll, exportQuery, openFiles } from "@/composables/queryFiles";
import { ago } from "@/lib/labels";
import { MOD } from "@/lib/keys";
import { summarize } from "@/lib/querydoc";
import { useLibrary } from "@/stores/library";
import { useQuery } from "@/stores/query";

/**
 * Saved queries (named, ordered by dragging, shared as files or links)
 * and recent runs. Click opens a query in the builder; double-click runs it.
 */
const library = useLibrary();
const query = useQuery();
// Saved first when there are any, until the user picks a tab.
const chosen = ref<"saved" | "recent" | null>(null);
const tab = computed({
  get: () => chosen.value ?? (library.saved.length ? "saved" : "recent"),
  set: (v) => (chosen.value = v),
});
const search = ref("");
const fileInput = ref<HTMLInputElement>();

// Saving the builder's query (or naming a recent one).
const naming = ref<{ id: string | null; name: string; description: string } | null>(null);
const nameInput = ref<HTMLInputElement>();
// Renaming in place.
const renaming = ref<{ id: string; name: string } | null>(null);
const renameInput = ref<HTMLInputElement>();
const menuFor = ref<string | null>(null);


const matches = (q: StoredQuery) => {
  const s = search.value.trim().toLowerCase();
  return !s || [q.name, q.description, ...summarize(q.body)].some((t) => t.toLowerCase().includes(s));
};
const saved = computed(() => library.saved.filter(matches));
const recent = computed(() => library.recent.filter(matches));
const showSearch = computed(() => library.saved.length + library.recent.length > 8);

function summaryOf(q: StoredQuery) {
  return summarize(q.body).join(" · ") || "No filters";
}

function suggestedName() {
  return query.summary[0]?.replace(/^"|"$/g, "").slice(0, 80) || "My query";
}

async function startSave(from: StoredQuery | null = null) {
  tab.value = "saved";
  naming.value = {
    id: from?.id ?? null,
    name: from ? summarize(from.body)[0]?.slice(0, 80) || "My query" : suggestedName(),
    description: "",
  };
  await nextTick();
  nameInput.value?.select();
}
// Asked for from elsewhere (the keyboard shortcut).
watch(
  () => library.saveRequests,
  () => startSave(),
);

async function commitSave() {
  const n = naming.value;
  if (!n?.name.trim()) return;
  naming.value = null;
  const item = { name: n.name.trim(), description: n.description.trim() };
  const result = n.id
    ? await library.update(n.id, item)
    : await library.saveQuery({ ...item, body: query.body });
  if (result && !n.id) query.origin = result.id;
}

async function updateOrigin() {
  const q = query.originQuery;
  if (q) await library.update(q.id, { body: query.body });
}

async function startRename(q: StoredQuery) {
  menuFor.value = null;
  renaming.value = { id: q.id, name: q.name };
  await nextTick();
  renameInput.value?.select();
}

async function commitRename() {
  const r = renaming.value;
  renaming.value = null;
  if (r?.name.trim()) await library.update(r.id, { name: r.name.trim() });
}

function open(q: StoredQuery) {
  return query.restore(q.body, q.kind === "saved" ? q.id : null);
}

async function run(q: StoredQuery) {
  await open(q);
  await query.run();
}

function act(fn: () => unknown) {
  menuFor.value = null;
  fn();
}

async function duplicate(q: StoredQuery) {
  const copy = await library.saveQuery({ name: `${q.name} (copy)`, description: q.description, body: q.body });
  if (copy) startRename(copy);
}

async function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (files.length) await openFiles(files);
}

// Reordering saved queries by dragging them.
const dragging = ref<string | null>(null);
const dropAt = ref<{ id: string; after: boolean } | null>(null);

function onDragStart(event: DragEvent, q: StoredQuery) {
  menuFor.value = null;
  dragQuery(event, q);
  if (q.kind === "saved") dragging.value = q.id;
}

function onDragOver(event: DragEvent, q: StoredQuery) {
  if (!dragging.value) return;
  event.preventDefault();
  event.stopPropagation();
  const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
  dropAt.value = { id: q.id, after: event.clientY > r.top + r.height / 2 };
}

function onDrop(event: DragEvent) {
  const from = dragging.value;
  const at = dropAt.value;
  if (!from || !at) return;
  event.preventDefault();
  event.stopPropagation();
  dragEnd();
  if (from === at.id) return;
  const ids = library.saved.map((q) => q.id).filter((id) => id !== from);
  ids.splice(ids.indexOf(at.id) + (at.after ? 1 : 0), 0, from);
  library.reorder(ids);
}

function dragEnd() {
  draggingOut.value = false;
  dragging.value = null;
  dropAt.value = null;
}

function outside(event: MouseEvent) {
  if (menuFor.value && !(event.target as HTMLElement).closest(".menu, .more")) menuFor.value = null;
}
onMounted(() => document.addEventListener("mousedown", outside, true));
onBeforeUnmount(() => {
  document.removeEventListener("mousedown", outside, true);
});
</script>

<template>
  <section class="library">
    <div class="head">
      <div class="tabs" role="tablist">
        <button role="tab" :class="{ on: tab === 'saved' }" @click="tab = 'saved'">
          Saved <span class="n">{{ library.saved.length }}</span>
        </button>
        <button role="tab" :class="{ on: tab === 'recent' }" @click="tab = 'recent'">
          Recent <span class="n">{{ library.recent.length }}</span>
        </button>
      </div>
      <div class="tools">
        <button class="btn ghost icon sm" :title="`Save the query being built (${MOD}+S)`" @click="startSave()">
          <Icon name="bookmark" :size="14" />
        </button>
        <button class="btn ghost icon sm" title="Open query files (.json), or box lists (.csv)" @click="fileInput?.click()">
          <Icon name="upload" :size="14" />
        </button>
        <button
          v-if="tab === 'saved'"
          class="btn ghost icon sm"
          title="Export every saved query as one file"
          :disabled="!library.saved.length"
          @click="exportAll(library.saved)"
        >
          <Icon name="download" :size="14" />
        </button>
        <button
          v-else
          class="btn ghost icon sm"
          title="Clear recent queries"
          :disabled="!library.recent.length"
          @click="library.clearRecent()"
        >
          <Icon name="trash" :size="14" />
        </button>
        <input ref="fileInput" type="file" accept=".json,.csv,.tsv,.txt,application/json,text/csv" multiple hidden @change="pickFiles" />
      </div>
    </div>

    <div v-if="query.originQuery && query.modified && !naming" class="drift">
      <span class="faint">Changed from <strong>{{ query.originQuery.name }}</strong></span>
      <button class="btn sm" @click="updateOrigin">Update</button>
      <button class="btn ghost sm" @click="startSave()">Save as new</button>
    </div>

    <form v-if="naming" class="naming" @submit.prevent="commitSave" @keydown.esc.stop="naming = null">
      <input ref="nameInput" v-model="naming.name" class="input" placeholder="Name" maxlength="200" />
      <textarea v-model="naming.description" class="input" rows="2" placeholder="Notes (optional)" maxlength="4000" />
      <div class="row">
        <span class="faint">{{ naming.id ? "Keep this recent query" : "Save the query being built" }}</span>
        <button type="button" class="btn ghost sm" @click="naming = null">Cancel</button>
        <button type="submit" class="btn primary sm" :disabled="!naming.name.trim()">Save</button>
      </div>
    </form>

    <input v-if="showSearch" v-model="search" class="input search" placeholder="Find a query..." />

    <ul v-if="tab === 'saved'" class="items" @dragleave.self="dropAt = null">
      <li
        v-for="q in saved"
        :key="q.id"
        :class="{
          active: query.origin === q.id,
          dragging: dragging === q.id,
          above: dropAt?.id === q.id && !dropAt.after,
          below: dropAt?.id === q.id && dropAt.after,
        }"
        draggable="true"
        @dragstart="onDragStart($event, q)"
        @dragend="dragEnd"
        @dragover="onDragOver($event, q)"
        @drop="onDrop"
      >
        <Icon name="grip" :size="14" class="grip" />
        <button class="main" :title="[q.description, ...summarize(q.body)].filter(Boolean).join('\n')" @click="open(q)" @dblclick="run(q)">
          <input
            v-if="renaming?.id === q.id"
            :ref="(el) => (renameInput = el as HTMLInputElement)"
            v-model="renaming.name"
            class="rename"
            @click.stop
            @keydown.enter.prevent="commitRename"
            @keydown.esc.stop="renaming = null"
            @blur="commitRename"
          />
          <span v-else class="name">
            {{ q.name }}<span v-if="query.origin === q.id && query.modified" class="dot" title="Changed since opened" />
          </span>
          <span class="summary faint">{{ summaryOf(q) }}</span>
          <span v-if="q.last_run_at" class="when faint">
            ran {{ ago(q.last_run_at) }}<template v-if="q.run_count > 1"> · {{ q.run_count }}×</template>
          </span>
        </button>
        <div class="actions">
          <button class="btn ghost icon sm" title="Open and run" @click="run(q)"><Icon name="play" :size="13" /></button>
          <button class="btn ghost icon sm more" title="More" @click="menuFor = menuFor === q.id ? null : q.id">
            <Icon name="more" :size="16" />
          </button>
        </div>
        <div v-if="menuFor === q.id" class="menu" role="menu">
          <button role="menuitem" @click="startRename(q)"><Icon name="pencil" :size="14" /> Rename</button>
          <button role="menuitem" :disabled="!query.filters.length && !query.vector" @click="act(() => library.update(q.id, { body: query.body }))">
            <Icon name="bookmark" :size="14" /> Replace with the query being built
          </button>
          <button role="menuitem" @click="act(() => duplicate(q))"><Icon name="copy" :size="14" /> Duplicate</button>
          <hr />
          <button role="menuitem" @click="act(() => copyLink(q.body))"><Icon name="link" :size="14" /> Copy link</button>
          <button role="menuitem" @click="act(() => copyJson(q))"><Icon name="copy" :size="14" /> Copy as JSON</button>
          <button role="menuitem" @click="act(() => exportQuery(q))"><Icon name="download" :size="14" /> Export file</button>
          <hr />
          <button role="menuitem" class="danger" @click="act(() => library.remove(q.id))"><Icon name="trash" :size="14" /> Delete</button>
        </div>
      </li>
      <li v-if="!library.saved.length" class="empty faint">
        Save a query to keep it here. Drop <code>.json</code> query files anywhere in this panel to open them; drag
        saved ones out to share.
      </li>
      <li v-else-if="!saved.length" class="empty faint">No saved query matches.</li>
    </ul>

    <ul v-else class="items">
      <li v-for="q in recent" :key="q.id" draggable="true" @dragstart="onDragStart($event, q)" @dragend="dragEnd">
        <Icon name="history" :size="14" class="grip" />
        <button class="main" :title="summarize(q.body).join('\n')" @click="open(q)" @dblclick="run(q)">
          <span class="summary">{{ summaryOf(q) }}</span>
          <span v-if="q.last_run_at" class="when faint">
            {{ ago(q.last_run_at) }}<template v-if="q.run_count > 1"> · {{ q.run_count }}×</template>
          </span>
        </button>
        <div class="actions">
          <button class="btn ghost icon sm" title="Open and run" @click="run(q)"><Icon name="play" :size="13" /></button>
          <button class="btn ghost icon sm" title="Save" @click="startSave(q)"><Icon name="bookmark" :size="13" /></button>
          <button class="btn ghost icon sm" title="Forget" @click="library.forget(q.id)"><Icon name="x" :size="13" /></button>
        </div>
      </li>
      <li v-if="!library.recent.length" class="empty faint">Queries you run show up here, on any browser you sign in to.</li>
      <li v-else-if="!recent.length" class="empty faint">No recent query matches.</li>
    </ul>
    <p v-if="tab === 'saved' && library.saved.length > 1" class="faint hint">
      Click to open, double-click to run, drag to reorder or onto your desktop.
    </p>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tabs {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: var(--bg-input);
}
.tabs button {
  padding: 3px 10px;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
}
.tabs button.on {
  background: var(--bg-raised);
  color: var(--text);
  box-shadow: 0 0 0 1px var(--line-strong);
}
.tabs .n {
  margin-left: 2px;
  color: var(--text-faint);
  font: 11px var(--mono);
}
.tools {
  display: flex;
  gap: 2px;
}
.drift {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid rgba(242, 194, 91, 0.35);
  border-radius: var(--radius-sm);
  font-size: 12px;
}
.drift .faint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.naming {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
}
.naming textarea {
  resize: vertical;
  font: inherit;
  font-size: 12.5px;
}
.naming .row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.naming .row .faint {
  flex: 1;
}
.search {
  width: 100%;
}
.items {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.items li {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: var(--radius-sm);
}
.items li:hover,
.items li.active {
  background: var(--bg-hover);
}
.items li.active {
  box-shadow: inset 2px 0 0 var(--accent);
}
.items li.dragging {
  opacity: 0.4;
}
.items li.above {
  box-shadow: inset 0 2px 0 var(--accent);
}
.items li.below {
  box-shadow: inset 0 -2px 0 var(--accent);
}
.grip {
  flex: none;
  margin-left: 4px;
  color: var(--text-faint);
  cursor: grab;
}
.main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  padding: 5px 4px;
  border: 0;
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.name {
  overflow: hidden;
  font-weight: 600;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name .dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--warn);
  vertical-align: middle;
}
.rename {
  width: 100%;
  padding: 1px 4px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  outline: none;
  background: var(--bg-input);
  font-weight: 600;
}
.summary {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.when {
  font-size: 11px;
}
.actions {
  display: none;
  flex: none;
  padding-right: 2px;
}
.items li:hover .actions,
.items li:focus-within .actions {
  display: flex;
}
.menu {
  position: absolute;
  top: calc(100% - 4px);
  right: 4px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 230px;
  padding: 4px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.menu button:hover:not(:disabled) {
  background: var(--accent-soft);
}
.menu button:disabled {
  opacity: 0.45;
  cursor: default;
}
.menu button.danger {
  color: var(--danger);
}
.menu hr {
  width: 100%;
  margin: 3px 0;
  border: 0;
  border-top: 1px solid var(--line);
}
.empty {
  display: block !important;
  padding: 8px 6px;
  font-size: 12px;
  line-height: 1.45;
}
.empty:hover {
  background: none !important;
}
.hint {
  margin: 0;
  font-size: 11.5px;
}
</style>
