<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Localization } from "@/api/types";
import { anyFx, paintTile } from "@/backend/tileFx";
import { tileUrl } from "@/backend/tiles";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { groupBadge, groupOf, labelOf } from "@/lib/labels";
import { usePrefs } from "@/stores/prefs";

const props = defineProps<{
  loc: Localization;
  size: number;
  selected: boolean;
  focused: boolean;
  pending?: boolean;
  /** Match or similarity score to show, if the page is ranked by one. */
  score?: number | null;
  /** A different label the neighbors suggest, if they doubt this one. */
  doubt?: string | null;
  /** A note from an opened list. */
  note?: string | null;
  /** Identity reference: which individual this is, within its dive. */
  identity?: string | null;
  /** Its group of copies, and whether it is the copy to keep. */
  copy?: { n: number; best: boolean } | null;
  /** Not among the boxes the query returned (a copy found elsewhere). */
  outside?: boolean;
}>();

const prefsStore = usePrefs();
const state = ref<"loading" | "ready" | "error">("loading");
// Straight from Skimmer, which allows reading the pixels (for the effects).
const src = computed(() => tileUrl(props.loc) ?? "");
watch(src, () => (state.value = "loading"));

// Effects run here, on the crop, so crop URLs stay the same and cache well.
const img = ref<HTMLImageElement>();
const canvas = ref<HTMLCanvasElement>();
const corrected = ref(false);
const fx = computed(() => ({
  color: prefsStore.prefs.fxColor,
  fringes: prefsStore.prefs.fxFringes,
  sharpen: prefsStore.prefs.fxSharpen,
}));
let painting = 0;
async function paint() {
  const turn = ++painting;
  const wanted = fx.value;
  if (!anyFx(wanted) || !img.value || !canvas.value) {
    corrected.value = false;
    return;
  }
  const target = Math.ceil(props.size * (window.devicePixelRatio || 1));
  try {
    const ok = await paintTile(img.value, canvas.value, wanted, target);
    if (turn === painting) corrected.value = ok;
  } catch {
    if (turn === painting) corrected.value = false;
  }
}
function loaded() {
  state.value = "ready";
  paint();
}
watch(fx, () => state.value === "ready" && paint());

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
    :class="[state, { selected, focused, pending }]"
    :title="tooltip"
    :style="{ '--concept': color }"
  >
    <img
      ref="img"
      :src="src || undefined"
      crossorigin="anonymous"
      :class="{ hidden: corrected }"
      :style="{ filter: prefsStore.imageFilter || undefined }"
      alt=""
      draggable="false"
      decoding="async"
      @load="loaded"
      @error="state = 'error'"
    />
    <canvas v-show="corrected && state === 'ready'" ref="canvas" :style="{ filter: prefsStore.imageFilter || undefined }" />
    <div v-if="state === 'error'" class="placeholder">
      <Icon name="image" :size="22" />
      <span>No image</span>
    </div>
    <TransitionGroup tag="div" name="badge-pop" class="badges">
      <span
        v-if="copy"
        key="c"
        class="badge copy"
        :class="{ best: copy.best }"
        :title="copy.best ? `Group ${copy.n}: the copy to keep (verified, by a person, most confident)` : `Group ${copy.n}: an extra copy`"
      >{{ copy.n }}{{ copy.best ? " keep" : "" }}</span>
      <span v-if="outside" key="o" class="badge outside" title="Not in your query's results: found on the same frame or as a copy">+</span>
      <span
        v-if="loc.population"
        key="g"
        class="badge group"
        :title="`Drawn around ${groupOf(loc.population)} (population-quantity): a crowd region for training`"
      >{{ groupBadge(loc.population) }}</span>
      <span v-if="identity" key="i" class="badge ident" :title="`Individual #${identity} in this dive`">#{{ identity }}</span>
      <span v-if="loc.training" key="t" class="badge training" title="Marked for training"><Icon name="train" :size="12" /></span>
      <span v-if="loc.verifier" key="v" class="badge verified" :title="`Verified by ${loc.verifier}`"><Icon name="check" :size="12" /></span>
    </TransitionGroup>
    <div class="check"><Icon name="check" :size="13" /></div>
    <span v-if="note" class="note" :title="note">{{ note }}</span>
    <span v-else-if="doubt" class="doubt" :title="`Neighbors suggest ${doubt}`">
      <Icon name="alert" :size="11" /> {{ doubt }}
    </span>
    <div class="label">
      <span class="dot" />
      <span class="text">{{ label }}</span>
      <span v-if="score != null" class="score" :title="`Score ${score.toFixed(3)}`">{{ score.toFixed(2) }}</span>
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
  cursor: pointer;
  user-select: none;
}
/* The ring and selection tint sit above the crop, not under it. */
.tile::after {
  content: "";
  position: absolute;
  z-index: 3;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--line);
  pointer-events: none;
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
.error img,
img.hidden {
  display: none;
}
canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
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
  font-size: var(--tile-label, 12px);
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
.badge.copy {
  width: auto;
  padding: 0 6px;
  border-radius: 999px;
  color: var(--warn);
  font: 600 11px var(--mono);
}
.badge.copy.best {
  color: var(--verified);
}
.badge.outside {
  color: var(--warn);
  font: 700 13px var(--mono);
}
.badge.ident {
  width: auto;
  padding: 0 6px;
  border-radius: 999px;
  color: var(--accent-strong);
  font: 600 11px var(--mono);
}
.badge.group {
  width: auto;
  padding: 0 6px;
  border-radius: 999px;
  color: var(--warn);
  font: 600 11px var(--mono);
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
.tile:hover::after {
  box-shadow: inset 0 0 0 1px #3a5160;
}
.selected::after {
  background: rgba(63, 208, 201, 0.12);
  box-shadow: inset 0 0 0 2px var(--accent);
}
.selected:hover::after {
  box-shadow: inset 0 0 0 2px var(--accent-strong);
}
.selected .check {
  opacity: 1;
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-ink);
}
/* In the label bar, right-aligned: clear of the selection circle. */
.score {
  flex: none;
  margin-left: auto;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(4, 8, 10, 0.8);
  color: var(--accent);
  font: 600 11px/1.5 var(--mono);
}
.note {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 30px;
  overflow: hidden;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(8, 30, 40, 0.92);
  color: var(--accent-strong);
  font-size: 11px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
/* Above the label: what the neighbors think it is instead. */
.doubt {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 30px;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(40, 28, 4, 0.9);
  color: var(--warn);
  font-size: 11px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.focused {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}
/* Saving: a thin sweep along the bottom edge, delayed so fast saves stay quiet. */
.pending .label::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--accent), transparent) 0 0 / 50% 100% no-repeat;
  animation: sweep 1s linear infinite 0.25s both;
}
@keyframes sweep {
  from {
    background-position: -100% 0;
  }
  to {
    background-position: 200% 0;
  }
}
.badge {
  transition: transform 0.18s cubic-bezier(0.3, 1.6, 0.5, 1);
}
.badge-pop-enter-from,
.badge-pop-leave-to {
  transform: scale(0.3);
  opacity: 0;
}
.badge-pop-enter-active,
.badge-pop-leave-active {
  transition: transform 0.18s cubic-bezier(0.3, 1.6, 0.5, 1), opacity 0.15s;
}
</style>
