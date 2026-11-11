<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { cropUrl } from "@/api/client";
import type { Localization } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { labelOf } from "@/lib/labels";

const props = defineProps<{
  loc: Localization;
  size: number;
  selected: boolean;
  focused: boolean;
}>();

const state = ref<"loading" | "ready" | "error">("loading");
const src = computed(() =>
  cropUrl(props.loc.source_id, props.loc.box, Math.ceil(props.size * (window.devicePixelRatio || 1))),
);
watch(src, () => (state.value = "loading"));

const label = computed(() => labelOf(props.loc));
const color = computed(() => conceptColor(props.loc.concept));
const tooltip = computed(() =>
  [
    label.value,
    props.loc.verifier ? `Verified by ${props.loc.verifier}` : "Not verified",
    props.loc.training ? "Marked for training" : "",
    `${props.loc.box.width} x ${props.loc.box.height} px`,
  ].filter(Boolean).join("\n"),
);
</script>

<template>
  <div
    class="tile"
    :class="[state, { selected, focused }]"
    :title="tooltip"
    :style="{ '--concept': color }"
  >
    <img
      :src="src"
      alt=""
      draggable="false"
      decoding="async"
      @load="state = 'ready'"
      @error="state = 'error'"
    />
    <div v-if="state === 'error'" class="placeholder">
      <Icon name="image" :size="22" />
      <span>No image</span>
    </div>
    <div class="badges">
      <span v-if="loc.training" class="badge training" title="Marked for training"><Icon name="train" :size="12" /></span>
      <span v-if="loc.verifier" class="badge verified" :title="`Verified by ${loc.verifier}`"><Icon name="check" :size="12" /></span>
    </div>
    <div class="check"><Icon name="check" :size="13" /></div>
    <div class="label">
      <span class="dot" />
      <span class="text">{{ label }}</span>
    </div>
  </div>
</template>

<style scoped>
.tile {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--radius);
  background: #070b0e;
  box-shadow: inset 0 0 0 1px var(--line);
  cursor: pointer;
  user-select: none;
}
.tile.loading {
  background: linear-gradient(110deg, #0b1216 30%, #121c22 50%, #0b1216 70%) 0 0 / 300% 100%;
  animation: shimmer 1.4s linear infinite;
}
@keyframes shimmer {
  to {
    background-position: -150% 0;
  }
}
img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  opacity: 0;
  transition: opacity 0.15s;
}
.ready img {
  opacity: 1;
}
.error img {
  display: none;
}
.placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: var(--text-faint);
  font-size: 11px;
}
.label {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 16px 8px 6px;
  background: linear-gradient(transparent, rgba(4, 8, 10, 0.88) 60%);
  font-size: 12px;
  font-weight: 550;
}
.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--concept);
}
.text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badges {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  gap: 4px;
}
.badge {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(4, 8, 10, 0.78);
}
.badge.verified {
  color: var(--verified);
}
.badge.training {
  color: var(--training);
}
.check {
  position: absolute;
  top: 6px;
  left: 6px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.55);
  background: rgba(4, 8, 10, 0.5);
  color: transparent;
  opacity: 0;
  transition: opacity 0.1s;
}
.tile:hover .check {
  opacity: 1;
}
.tile:hover {
  box-shadow: inset 0 0 0 1px #3a5160;
}
.selected {
  box-shadow: inset 0 0 0 2px var(--accent);
}
.selected:hover {
  box-shadow: inset 0 0 0 2px var(--accent-strong);
}
.selected::after {
  content: "";
  position: absolute;
  inset: 0;
  background: rgba(63, 208, 201, 0.12);
  pointer-events: none;
}
.selected .check {
  opacity: 1;
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-ink);
}
.focused {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}
</style>
