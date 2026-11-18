<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useProposals } from "@/stores/proposals";
import { useSession } from "@/stores/session";

/** Review object proposals on the stage's frame: tune, relabel, accept. */
const proposals = useProposals();
const edits = useEdits();
const session = useSession();

const SLIDERS = [
  { key: "conf", label: "Confidence", hint: "Keep detections scoring above this", min: 0.01, max: 0.95 },
  { key: "iou", label: "Overlap (NMS)", hint: "Two proposals overlapping more than this are one object", min: 0.1, max: 0.95 },
  { key: "overlap", label: "Overlap with boxes", hint: "A proposal overlapping a box already on the frame by more than this is left out", min: 0.05, max: 0.95 },
] as const;

const backendName = computed(() => (proposals.ran?.backend === "webgpu" ? "WebGPU" : "CPU (WebAssembly)"));
const labeling = computed(
  () => proposals.suggesting && proposals.proposals.some((p) => !(p.key in proposals.suggestions)),
);
</script>

<template>
  <section class="proposals" aria-label="Object proposals">
    <header>
      <span class="eyebrow"><Icon name="sparkle" :size="12" /> Object proposals</span>
      <button class="btn ghost icon sm" title="Close proposals (Esc)" @click="proposals.close()">
        <Icon name="x" :size="14" />
      </button>
    </header>

    <p v-if="proposals.status === 'running'" class="dim">
      <Icon name="spinner" :size="13" /> Running {{ session.detector?.name }} on this frame...
    </p>
    <p v-else-if="proposals.status === 'error'" class="error">{{ proposals.error }}</p>
    <template v-else-if="proposals.status === 'ready'">
      <p class="faint ran">
        {{ session.detector?.name }} on {{ backendName }}, {{ Math.round(proposals.ran?.ms ?? 0) }} ms
      </p>
      <p v-if="proposals.ran?.fallback" class="warn">{{ proposals.ran.fallback }}.</p>
      <div class="sliders">
        <label v-for="s in SLIDERS" :key="s.key" class="slider" :title="s.hint">
          <span class="name">{{ s.label }}</span>
          <input v-model.number="proposals.settings[s.key]" type="range" :min="s.min" :max="s.max" step="0.01" />
          <span class="value mono">{{ proposals.settings[s.key].toFixed(2) }}</span>
        </label>
      </div>
      <div class="preset">
        <button class="btn ghost sm" :disabled="proposals.atPreset" title="Start every frame with these" @click="proposals.savePreset()">
          Save as default
        </button>
        <button class="btn ghost sm" :disabled="proposals.atPreset" @click="proposals.resetToPreset()">Reset</button>
      </div>

      <p class="summary">
        {{ plural(proposals.proposals.length, "proposal") }}
        <span v-if="proposals.alreadyBoxed" class="faint"> · {{ proposals.alreadyBoxed }} already boxed</span>
        <span v-if="labeling" class="faint"> · <Icon name="spinner" :size="11" /> suggesting labels</span>
      </p>
      <p v-if="proposals.noSuggestions" class="warn">Labels can't be suggested here; choose each one.</p>

      <footer>
        <span v-if="proposals.unlabeled" class="warn">{{ proposals.unlabeled }} without a label</span>
        <span v-else class="faint">Saved unverified, for review</span>
        <button
          class="btn primary sm"
          :disabled="!proposals.proposals.length || proposals.unlabeled > 0"
          @click="proposals.accept()"
        >
          <Icon name="check" :size="13" /> Accept {{ proposals.proposals.length || "" }}
        </button>
      </footer>
      <ul class="list">
        <li
          v-for="p in proposals.proposals"
          :key="p.key"
          :class="{ hot: proposals.hovered === p.key }"
          @pointerenter="proposals.hovered = p.key"
          @pointerleave="proposals.hovered === p.key && (proposals.hovered = null)"
        >
          <button class="row" title="Choose its label" @click="edits.dialog = { kind: 'proposal', key: p.key }">
            <span class="dot" :style="{ background: p.label ? conceptColor(p.label) : 'var(--line-strong)' }" />
            <span class="label" :class="{ weak: p.weak, none: !p.label }">
              {{ p.label ?? "No label yet" }}<template v-if="p.weak"> ?</template>
            </span>
            <span class="conf mono faint">{{ p.confidence.toFixed(2) }}</span>
          </button>
          <button class="btn ghost icon sm" title="Leave this one out" @click="proposals.remove(p.key)">
            <Icon name="x" :size="12" />
          </button>
        </li>
      </ul>

    </template>
  </section>
</template>

<style scoped>
.proposals {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 20px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--accent-soft);
}
header,
footer,
.preset {
  display: flex;
  align-items: center;
  gap: 8px;
}

header .eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
header button,
footer button {
  margin-left: auto;
}
p {
  margin: 0;
}
.ran {
  font-size: 12px;
}
.sliders {
  display: grid;
  gap: 4px;
}
.slider {
  display: grid;
  grid-template-columns: minmax(0, 11em) minmax(60px, 1fr) 3.2em;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.slider .name {
  overflow: hidden;
  color: var(--text-dim);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.slider input {
  width: 100%;
  min-width: 0;
}
.value {
  text-align: right;
}
.summary {
  font-size: 12.5px;
}
.warn {
  color: var(--warn);
  font-size: 12px;
}
.error {
  color: var(--danger);
}
.list {
  display: flex;
  flex-direction: column;
  max-height: 220px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.list li {
  display: flex;
  align-items: center;
  border-radius: 6px;
}
.list li.hot {
  background: rgba(255, 255, 255, 0.05);
}
.row {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 6px;
  border: 0;
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.label.weak {
  color: var(--text-dim);
  font-style: italic;
}
.label.none {
  color: var(--text-faint);
}
.conf {
  font-size: 11.5px;
}
</style>
