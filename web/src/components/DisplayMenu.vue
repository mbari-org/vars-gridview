<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "@/components/Icon.vue";
import { usePrefs } from "@/stores/prefs";

/**
 * How images look, on tiles and the frame alike. Nothing stored changes:
 * labels, boxes and embeddings always use the original pixels.
 */
const store = usePrefs();
const prefs = store.prefs;
const open = ref(false);
const root = ref<HTMLElement>();
const adjusted = computed(
  () =>
    prefs.brightness !== 1 ||
    prefs.contrast !== 1 ||
    prefs.fxColor ||
    prefs.fxFringes ||
    prefs.fxSharpen,
);

function close(event: MouseEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) open.value = false;
}
onMounted(() => document.addEventListener("mousedown", close));
onBeforeUnmount(() => document.removeEventListener("mousedown", close));
</script>

<template>
  <div ref="root" class="display">
    <button
      class="btn ghost icon"
      :class="{ on: adjusted }"
      title="Image display: brightness, contrast, color correction, sharpen"
      @click="open = !open"
    >
      <Icon name="sun" />
    </button>
    <Transition name="pop">
      <div v-if="open" class="panel">
        <div class="head">
          <strong>Image display</strong>
          <button v-if="adjusted" class="btn ghost sm" @click="store.resetDisplay()">Reset</button>
        </div>
        <label class="slider">
          <span>Brightness <strong>{{ Math.round(prefs.brightness * 100) }}%</strong></span>
          <input v-model.number="prefs.brightness" type="range" min="0.4" max="2.5" step="0.05" />
        </label>
        <label class="slider">
          <span>Contrast <strong>{{ Math.round(prefs.contrast * 100) }}%</strong></span>
          <input v-model.number="prefs.contrast" type="range" min="0.4" max="2.5" step="0.05" />
        </label>
        <label class="check">
          <input v-model="prefs.fxColor" type="checkbox" />
          <span>
            <strong>Color-correct</strong>
            <span class="faint">Removes the water's cast and restores weak reds. Tiles are measured on the crop alone; still frames can't be corrected (their image host blocks it)</span>
          </span>
        </label>
        <label class="check">
          <input v-model="prefs.fxFringes" type="checkbox" />
          <span>
            <strong>Fix color fringes</strong>
            <span class="faint">Pulls rainbow edges back together on tiles</span>
          </span>
        </label>
        <label class="check">
          <input v-model="prefs.fxSharpen" type="checkbox" />
          <span>
            <strong>Sharpen</strong>
            <span class="faint">Crisper enlarged tiles without sharpening noise; can't undo motion blur</span>
          </span>
        </label>
        <p class="faint note">Display only. Methods from the mbari-ml review tool.</p>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.display {
  position: relative;
}
.btn.on {
  color: var(--accent);
}
.panel {
  position: absolute;
  z-index: 50;
  top: calc(100% + 6px);
  right: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 300px;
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
.slider {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--text-dim);
}
.slider strong {
  margin-left: 4px;
  color: var(--text);
}
.slider input {
  accent-color: var(--accent);
}
.check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}
.check input {
  margin-top: 2px;
  accent-color: var(--accent);
}
.check > span {
  display: flex;
  flex-direction: column;
}
.note {
  margin: 0;
  font-size: 11.5px;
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
