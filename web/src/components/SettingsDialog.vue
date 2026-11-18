<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { labelOf } from "@/lib/labels";
import { useAnalysis } from "@/stores/analysis";
import { type DanglingPolicy, useEdits } from "@/stores/edits";
import { usePrefs } from "@/stores/prefs";
import { useSession } from "@/stores/session";
import { webgpuBlocked } from "@/lib/webgpu";

const edits = useEdits();
const analysis = useAnalysis();
const session = useSession();
const webgpuWhyNot = webgpuBlocked();
const store = usePrefs();
const prefs = store.prefs;
const tab = ref<"analysis" | "editing" | "appearance" | "services">("analysis");
const root = ref<HTMLElement>();

onMounted(() => {
  root.value?.focus();
  analysis.loadStatus();
});

const MODELS = computed(
  () =>
    analysis.status?.models ?? [
      { key: "dinov3", label: "DINOv3", blurb: "", text: false },
      { key: "bioclip2", label: "BioCLIP 2", blurb: "", text: true },
      { key: "siglip2", label: "SigLIP 2", blurb: "", text: true },
    ],
);
const ROLES: { key: "similarityModel" | "classifyModel" | "searchModel"; label: string; hint: string; text?: boolean }[] = [
  { key: "similarityModel", label: "Similarity and map", hint: "Sort by similarity, find similar, the map" },
  { key: "classifyModel", label: "Label checks", hint: "Whose neighbors vote on labels" },
  { key: "searchModel", label: "Descriptions", hint: "Reads what you type; needs a text model", text: true },
];
const POLICIES: { id: DanglingPolicy; label: string }[] = [
  { id: "ask", label: "Ask each time" },
  { id: "keep", label: "Keep them" },
  { id: "delete", label: "Delete them" },
];

function removeFavorite(i: number) {
  prefs.favorites = prefs.favorites.filter((_, j) => j !== i);
}

function moveFavorite(i: number, by: -1 | 1) {
  const list = [...prefs.favorites];
  const j = i + by;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  prefs.favorites = list;
}
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div ref="root" class="modal settings" role="dialog" aria-labelledby="settings-title" tabindex="-1">
      <header id="settings-title">Settings</header>
      <div class="layout">
        <nav>
          <button :class="{ on: tab === 'analysis' }" @click="tab = 'analysis'">
            <Icon name="sparkle" :size="14" /> Analysis
          </button>
          <button :class="{ on: tab === 'editing' }" @click="tab = 'editing'">
            <Icon name="tag" :size="14" /> Editing
          </button>
          <button :class="{ on: tab === 'appearance' }" @click="tab = 'appearance'">
            <Icon name="image" :size="14" /> Appearance
          </button>
          <button :class="{ on: tab === 'services' }" @click="tab = 'services'">
            <Icon name="sliders" :size="14" /> Services
          </button>
        </nav>

        <div class="body">
          <template v-if="tab === 'analysis'">
            <section v-for="role in ROLES" :key="role.key">
              <h3>{{ role.label }} <span class="faint">{{ role.hint }}</span></h3>
              <div class="models">
                <label
                  v-for="m in MODELS.filter((m) => !role.text || m.text)"
                  :key="m.key"
                  class="model"
                  :class="{ on: prefs[role.key] === m.key }"
                >
                  <input v-model="prefs[role.key]" type="radio" :value="m.key" />
                  <strong>{{ m.label }}</strong>
                  <span class="faint">{{ m.blurb }}</span>
                </label>
              </div>
            </section>
            <section class="sliders">
              <label>
                <span>Neighbors that vote <strong>{{ prefs.neighbors }}</strong></span>
                <input v-model.number="prefs.neighbors" type="range" min="5" max="100" step="5" />
              </label>
              <label>
                <span>Share of the vote a suggestion needs <strong>{{ Math.round(prefs.threshold * 100) }}%</strong></span>
                <input v-model.number="prefs.threshold" type="range" min="0.3" max="0.95" step="0.05" />
              </label>
              <label>
                <span>Boxes a description or example search returns <strong>{{ prefs.searchLimit }}</strong></span>
                <input v-model.number="prefs.searchLimit" type="range" min="50" max="5000" step="50" />
              </label>
              <label>
                <span>Similarity at which boxes count as copies (Find copies) <strong>{{ Math.round(prefs.duplicateThreshold * 100) }}%</strong></span>
                <input v-model.number="prefs.duplicateThreshold" type="range" min="0.8" max="0.99" step="0.01" />
              </label>
            </section>
            <p class="faint note">
              Label checks read labels from the vector database, which can lag VARS by a little.
              They are hints for a person, never applied on their own.
            </p>
            <template v-if="session.detector">
              <h3 class="group">Object proposals</h3>
              <section class="sliders">
                <label>
                  <span>Confidence a proposal needs <strong>{{ prefs.proposalConf.toFixed(2) }}</strong></span>
                  <input v-model.number="prefs.proposalConf" type="range" min="0.01" max="0.95" step="0.01" />
                </label>
                <label>
                  <span>Overlap at which two proposals are one object <strong>{{ prefs.proposalIou.toFixed(2) }}</strong></span>
                  <input v-model.number="prefs.proposalIou" type="range" min="0.1" max="0.95" step="0.01" />
                </label>
                <label>
                  <span>Overlap with a box already there that leaves a proposal out <strong>{{ prefs.proposalOverlap.toFixed(2) }}</strong></span>
                  <input v-model.number="prefs.proposalOverlap" type="range" min="0.05" max="0.95" step="0.01" />
                </label>
              </section>
              <p class="faint note">
                Where each frame starts; tune a frame on its own while reviewing its proposals. The detector
                ({{ session.detector.name }}) finds objects, not taxa: start low and let people and the
                suggested labels filter.
              </p>
            </template>
          </template>

          <template v-else-if="tab === 'editing'">
            <section>
              <h3>Favorite labels <span class="faint">Apply to the selection with 1-9</span></h3>
              <ul v-if="prefs.favorites.length" class="favorites">
                <li v-for="(f, i) in prefs.favorites" :key="i">
                  <kbd>{{ i < 9 ? i + 1 : "" }}</kbd>
                  <span class="dot" :style="{ background: conceptColor(f.concept) }" />
                  <span class="name">{{ labelOf({ concept: f.concept, part: f.part ?? "self" }) }}</span>
                  <button class="btn ghost icon sm" title="Move up" :disabled="i === 0" @click="moveFavorite(i, -1)">
                    <Icon name="down" :size="13" style="transform: rotate(180deg)" />
                  </button>
                  <button
                    class="btn ghost icon sm"
                    title="Move down"
                    :disabled="i === prefs.favorites.length - 1"
                    @click="moveFavorite(i, 1)"
                  >
                    <Icon name="down" :size="13" />
                  </button>
                  <button class="btn ghost icon sm" title="Remove" @click="removeFavorite(i)">
                    <Icon name="x" :size="13" />
                  </button>
                </li>
              </ul>
              <p v-else class="faint">
                None yet. In the label palette (L), star a concept to make it a favorite.
              </p>
            </section>
            <section>
              <h3>Going box by box</h3>
              <label class="check">
                <input v-model="prefs.advance" type="checkbox" />
                After V, T, A or 1-9 on a single box, move to the next box
              </label>
            </section>
            <section>
              <h3>When a delete leaves observations with no boxes</h3>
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
            </section>
          </template>

          <template v-else-if="tab === 'appearance'">
            <section class="sliders">
              <label>
                <span>Tile label size <strong>{{ prefs.labelSize }}px</strong></span>
                <input v-model.number="prefs.labelSize" type="range" min="9" max="18" step="1" />
              </label>
            </section>
            <p class="faint note">Tile size is the slider in the top bar. Concept colors follow the Qt app's.</p>
          </template>

          <template v-else>
            <p v-if="!analysis.status" class="faint"><Icon name="spinner" :size="14" /> Checking...</p>
            <template v-else>
              <section>
                <h3>Embedding server</h3>
                <p v-if="!analysis.status.embeddings" class="faint">Not configured.</p>
                <dl v-else>
                  <dt>Address</dt>
                  <dd class="mono">{{ analysis.status.embeddings.url }}</dd>
                  <dt>Status</dt>
                  <dd :class="analysis.status.embeddings.ok ? 'ok' : 'bad'">
                    {{ analysis.status.embeddings.ok ? "Healthy" : analysis.status.embeddings.error ?? "Unavailable" }}
                  </dd>
                  <template v-if="analysis.status.embeddings.ready">
                    <dt>Models</dt>
                    <dd>{{ Object.keys(analysis.status.embeddings.ready).join(", ") }}</dd>
                  </template>
                </dl>
              </section>
              <section>
                <h3>Vector database</h3>
                <p v-if="!analysis.status.qdrant" class="faint">Not configured.</p>
                <dl v-else>
                  <dt>Address</dt>
                  <dd class="mono">{{ analysis.status.qdrant.url }}</dd>
                  <dt>Collection</dt>
                  <dd class="mono">{{ analysis.status.qdrant.collection }}</dd>
                  <dt>Status</dt>
                  <dd :class="analysis.status.qdrant.ok ? 'ok' : 'bad'">
                    {{ analysis.status.qdrant.ok ? "Ready" : analysis.status.qdrant.error ?? "Unavailable" }}
                  </dd>
                  <template v-if="analysis.status.qdrant.points">
                    <dt>Boxes</dt>
                    <dd>{{ analysis.status.qdrant.points.toLocaleString() }}</dd>
                    <dt>Vectors</dt>
                    <dd>{{ analysis.status.qdrant.vectors?.join(", ") }}</dd>
                  </template>
                </dl>
              </section>
              <section>
                <h3>Object detector</h3>
                <p v-if="!session.detector" class="faint">Not configured.</p>
                <dl v-else>
                  <dt>Model</dt>
                  <dd class="mono">{{ session.detector.name }}</dd>
                  <dt>Input size</dt>
                  <dd>{{ session.detector.input_size }} px</dd>
                  <dt>Runs on</dt>
                  <dd :class="webgpuWhyNot ? 'bad' : 'ok'">
                    {{ webgpuWhyNot ? `CPU (WebAssembly): ${webgpuWhyNot}` : "WebGPU (this computer's GPU)" }}
                  </dd>
                </dl>
              </section>
              <p class="faint note">
                These live outside the VARS stack, so they are set on the GridView server:
                <code>GRIDVIEW_EMBEDDINGS_URL</code>, <code>GRIDVIEW_QDRANT_URL</code>,
                <code>GRIDVIEW_QDRANT_COLLECTION</code>, <code>GRIDVIEW_QDRANT_API_KEY</code> and
                <code>GRIDVIEW_DETECTOR_PATH</code>.
              </p>
            </template>
          </template>
        </div>
      </div>
      <footer>
        <button class="btn ghost" title="Back to defaults (favorites stay)" @click="store.reset()">Reset</button>
        <span class="spacer" />
        <button class="btn primary" @click="edits.dialog = null">Done</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.settings {
  width: min(760px, calc(100vw - 32px));
  outline: none;
}
.layout {
  display: flex;
  flex: 1;
  min-height: 0;
}
nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 160px;
  flex: none;
  padding: 8px;
  border-right: 1px solid var(--line);
}
nav button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-dim);
  text-align: left;
  cursor: pointer;
}
nav button.on {
  background: var(--accent-soft);
  color: var(--accent-strong);
}
.body {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 12px 18px;
}
section + section {
  margin-top: 16px;
}
h3 {
  margin: 0 0 8px;
  color: var(--text);
  font-size: 13px;
}
h3.group {
  margin-top: 20px;
}
h3 .faint {
  margin-left: 6px;
  font-weight: 400;
}
.models {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 6px;
}
.model {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}
.model.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.model input {
  display: none;
}
.model strong {
  color: var(--text);
  font-size: 13px;
}
.sliders label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
  color: var(--text-dim);
}
.sliders strong {
  margin-left: 6px;
  color: var(--text);
}
.sliders input {
  accent-color: var(--accent);
}
.note {
  font-size: 12px;
}
.favorites {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.favorites li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 4px;
}
.favorites kbd {
  width: 20px;
  text-align: center;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.name {
  flex: 1;
}
dl {
  display: grid;
  grid-template-columns: 100px 1fr;
  gap: 4px 12px;
  margin: 0;
}
dt {
  color: var(--text-faint);
}
dd {
  margin: 0;
  color: var(--text);
  overflow-wrap: anywhere;
}
.ok {
  color: var(--verified);
}
.bad {
  color: var(--danger);
}
code {
  font-family: var(--mono);
  font-size: 11.5px;
}
.spacer {
  flex: 1;
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-dim);
}
</style>
