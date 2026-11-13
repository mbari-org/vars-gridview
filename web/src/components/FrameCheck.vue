<script setup lang="ts">
// The stage's frame, as training data: signed off as fully boxed or not,
// and whether its boxes agree on the training flag.
import { computed } from "vue";
import Icon from "@/components/Icon.vue";
import { reopenStage, signOffStage } from "@/composables/coverage";
import { ago, plural } from "@/lib/labels";
import { useCuration } from "@/stores/curation";
import { useEdits } from "@/stores/edits";
import { useResults } from "@/stores/results";
import { useStage } from "@/stores/stage";

const props = defineProps<{ sourceId: string }>();

const curation = useCuration();
const results = useResults();
const stage = useStage();
const edits = useEdits();

const status = computed(() => curation.status(props.sourceId));
const busy = computed(() => curation.busy.has(props.sourceId));
const boxes = computed(() => results.onSameFrame(props.sourceId));
const trained = computed(() => boxes.value.filter((b) => b.training).length);
const partial = computed(() => curation.training(props.sourceId) === "partial");
const changes = computed(() =>
  [
    status.value.added ? `${status.value.added} new` : "",
    status.value.removed ? `${status.value.removed} gone` : "",
  ]
    .filter(Boolean)
    .join(", "),
);

function trainAll() {
  edits.training(true, boxes.value.filter((b) => !b.training).map((b) => b.uuid));
}
</script>

<template>
  <div class="frame-check" :class="status.state">
    <Icon :name="busy ? 'spinner' : 'signed'" :size="14" class="mark" />
    <template v-if="status.state === 'open'">
      <span class="what">Not signed off</span>
      <button
        class="btn sm"
        :disabled="busy || stage.loading.has(sourceId)"
        title="Every object on this frame is boxed: record it for everyone, then go to the next frame"
        @click="signOffStage()"
      >
        All boxed <kbd>E</kbd>
      </button>
    </template>
    <template v-else-if="status.state === 'done' && status.signoff">
      <span class="what" :title="`Signed off ${new Date(status.signoff.signed_at).toLocaleString()}`">
        Signed off by {{ status.signoff.username }}, {{ ago(status.signoff.signed_at) }}
      </span>
      <button class="btn ghost sm" :disabled="busy" title="No longer signed off (Shift+E)" @click="reopenStage()">Reopen</button>
    </template>
    <template v-else-if="status.signoff">
      <span class="what" :title="`Boxes changed since ${status.signoff.username} signed it off`">
        Changed since signed off ({{ changes }})
      </span>
      <button class="btn sm" :disabled="busy" title="Sign it off again as it is now" @click="signOffStage()">
        Sign off again <kbd>E</kbd>
      </button>
    </template>
    <span v-if="partial" class="partial" title="A detector learns unmarked boxes on a training frame as background">
      <Icon name="train" :size="13" /> {{ trained }} of {{ plural(boxes.length, "box", "boxes") }} in training
      <button class="btn ghost sm" @click="trainAll">Mark all</button>
    </span>
  </div>
</template>

<style scoped>
.frame-check {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-panel);
  color: var(--text-dim);
  font-size: 12px;
}
.mark {
  color: var(--text-faint);
}
.done .mark,
.done .what {
  color: var(--verified);
}
.changed .mark,
.changed .what,
.partial {
  color: var(--warn);
}
.what {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.partial {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
kbd {
  margin-left: 4px;
}
</style>
