<script setup lang="ts">
// The stage's frame as training data: whether its boxes agree on the
// training flag (a detector learns unmarked boxes there as background).
import { computed } from "vue";
import Icon from "@/components/Icon.vue";
import { plural } from "@/lib/labels";
import { useCuration } from "@/stores/curation";
import { useEdits } from "@/stores/edits";
import { useResults } from "@/stores/results";

const props = defineProps<{ sourceId: string }>();

const curation = useCuration();
const results = useResults();
const edits = useEdits();

const boxes = computed(() => results.onSameFrame(props.sourceId));
const trained = computed(() => boxes.value.filter((b) => b.training).length);
const partial = computed(() => curation.training(props.sourceId) === "partial");

function trainAll() {
  edits.training(true, boxes.value.filter((b) => !b.training).map((b) => b.uuid));
}
</script>

<template>
  <div v-if="partial" class="frame-training" title="A detector learns unmarked boxes on a training frame as background">
    <Icon name="train" :size="13" /> {{ trained }} of {{ plural(boxes.length, "box", "boxes") }} in training
    <button class="btn ghost sm" @click="trainAll">Mark all</button>
  </div>
</template>

<style scoped>
.frame-training {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-panel);
  color: var(--warn);
  font-size: 12px;
}
</style>
