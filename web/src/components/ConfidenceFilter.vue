<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "@/components/Icon.vue";
import { plural } from "@/lib/labels";
import { confidence01 } from "@/lib/view";
import { useResults } from "@/stores/results";
import { useView } from "@/stores/view";

/**
 * Show only boxes whose detector confidence is in a range, to review one
 * band at a time (mbari-ml's confidence slider). View only.
 */
const view = useView();
const results = useResults();
const open = ref(false);
const root = ref<HTMLElement>();

const lo = computed({
  get: () => view.confidence[0],
  set: (v: number) => (view.confidence = [Math.min(clamp(v), view.confidence[1]), view.confidence[1]]),
});
const hi = computed({
  get: () => view.confidence[1],
  set: (v: number) => (view.confidence = [view.confidence[0], Math.max(clamp(v), view.confidence[0])]),
});
const active = computed(() => view.confidence[0] > 0 || view.confidence[1] < 1);
const withConfidence = computed(() => results.list.filter((l) => confidence01(l) !== null).length);
/** What the range hides on this page, of all boxes and of those with a score. */
const hidden = computed(() => {
  if (!active.value) return 0;
  return results.list.filter((l) => {
    const c = confidence01(l);
    return c === null || c < view.confidence[0] || c > view.confidence[1];
  }).length;
});

function clamp(v: number) {
  return Math.round(Math.min(Math.max(Number(v) || 0, 0), 1) * 100) / 100;
}

function close(event: MouseEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) open.value = false;
}
onMounted(() => document.addEventListener("mousedown", close));
onBeforeUnmount(() => document.removeEventListener("mousedown", close));
</script>

<template>
  <div ref="root" class="conf">
    <button
      class="btn sm"
      :class="{ on: active }"
      title="Show only boxes whose detector confidence is in a range"
      @click="open = !open"
    >
      <Icon name="sliders" :size="13" />
      <template v-if="active">{{ lo.toFixed(2) }}–{{ hi.toFixed(2) }}</template>
      <template v-else>Confidence</template>
    </button>
    <Transition name="pop">
      <div v-if="open" class="panel">
        <div class="head">
          <strong>Detector confidence</strong>
          <button v-if="active" class="btn ghost sm" @click="view.confidence = [0, 1]">Reset</button>
        </div>
        <div class="dual">
          <div class="track">
            <span class="fill" :style="{ left: `${lo * 100}%`, right: `${(1 - hi) * 100}%` }" />
          </div>
          <input v-model.number="lo" type="range" min="0" max="1" step="0.01" aria-label="Lowest confidence" />
          <input v-model.number="hi" type="range" min="0" max="1" step="0.01" aria-label="Highest confidence" />
        </div>
        <div class="nums">
          <input v-model.number="lo" class="input" type="number" min="0" max="1" step="0.01" />
          <span class="faint">to</span>
          <input v-model.number="hi" class="input" type="number" min="0" max="1" step="0.01" />
        </div>
        <p class="faint">
          <template v-if="active">
            Hiding {{ plural(hidden, "box", "boxes") }} of {{ results.list.length.toLocaleString() }} on this page.
          </template>
          <template v-else>{{ withConfidence.toLocaleString() }} boxes on this page have a confidence.</template>
          Boxes without one show only at the full range. Arrow keys move a handle by 0.01.
        </p>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.conf {
  position: relative;
}
.conf > .btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}
.conf > .btn.on {
  border-color: var(--accent);
  color: var(--accent);
}
.panel {
  position: absolute;
  z-index: 40;
  top: calc(100% + 6px);
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 280px;
  padding: 12px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
  font-size: 12.5px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dual {
  position: relative;
  height: 22px;
}
.track {
  position: absolute;
  top: 9px;
  left: 0;
  right: 0;
  height: 4px;
  border-radius: 2px;
  background: var(--line-strong);
}
.fill {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 2px;
  background: var(--accent);
}
/* Two ranges on one track: only their thumbs take the pointer. */
.dual input {
  position: absolute;
  inset: 0;
  width: 100%;
  margin: 0;
  background: none;
  pointer-events: none;
  appearance: none;
  -webkit-appearance: none;
}
.dual input::-webkit-slider-thumb {
  width: 14px;
  height: 14px;
  border: 2px solid var(--bg-raised);
  border-radius: 50%;
  background: var(--accent);
  pointer-events: auto;
  cursor: pointer;
  -webkit-appearance: none;
}
.dual input::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 2px solid var(--bg-raised);
  border-radius: 50%;
  background: var(--accent);
  pointer-events: auto;
  cursor: pointer;
}
.nums {
  display: flex;
  align-items: center;
  gap: 8px;
}
.nums .input {
  width: 80px;
}
p {
  margin: 0;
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
</style>
