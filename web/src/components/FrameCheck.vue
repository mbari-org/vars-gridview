<script setup lang="ts">
// The stage's frame, as training data: checked per class (every object of
// the class boxed, or none there), and whether its boxes agree on the
// training flag.
import { computed, onMounted } from "vue";
import Icon from "@/components/Icon.vue";
import PickList from "@/components/PickList.vue";
import { reopenStage, signOffStage } from "@/composables/coverage";
import type { ClassStatus } from "@/lib/coverage";
import { ago, plural } from "@/lib/labels";
import { useCuration } from "@/stores/curation";
import { useEdits } from "@/stores/edits";
import { useReference } from "@/stores/reference";
import { useResults } from "@/stores/results";
import { useStage } from "@/stores/stage";

const props = defineProps<{ sourceId: string }>();

const curation = useCuration();
const results = useResults();
const stage = useStage();
const edits = useEdits();
const reference = useReference();

onMounted(() => reference.ensure("concepts").catch(() => {}));

const status = computed(() => curation.status(props.sourceId));
const busy = computed(() => curation.busy.has(props.sourceId));
const boxes = computed(() => results.onSameFrame(props.sourceId));
const trained = computed(() => boxes.value.filter((b) => b.training).length);
const partial = computed(() => curation.training(props.sourceId) === "partial");
const todo = computed(() => status.value.classes.filter((c) => c.state !== "done"));
const signed = computed(() => status.value.classes.some((c) => c.signoff));

function describe(c: ClassStatus): string {
  if (!c.signoff) return c.count ? `not checked, ${plural(c.count, "box", "boxes")}` : "not checked";
  const by = `${c.signoff.username}, ${ago(c.signoff.signed_at)}`;
  if (c.state === "changed") {
    const what = [c.added ? `${c.added} new` : "", c.removed ? `${c.removed} gone` : ""].filter(Boolean).join(", ");
    return `changed since signed off (${what}) · ${by}`;
  }
  const groups = boxes.value.filter((b) => b.concept === c.concept && b.population).length;
  const crowd = groups ? ` (${groups} around groups)` : "";
  return `${c.count ? `all ${plural(c.count, "box", "boxes")}${crowd}` : "none here"} · ${by}`;
}

function trainAll() {
  edits.training(true, boxes.value.filter((b) => !b.training).map((b) => b.uuid));
}
</script>

<template>
  <div class="frame-check" :class="status.state">
    <div class="head">
      <Icon :name="busy ? 'spinner' : 'signed'" :size="14" class="mark" />
      <span class="label" title="Exact concepts, not their descendants">Checking</span>
      <PickList
        v-model="curation.classes"
        class="classes"
        :items="reference.concepts"
        multiple
        placeholder="Add a class"
      />
      <button
        v-if="todo.length"
        class="btn sm"
        :disabled="busy || stage.loading.has(sourceId)"
        title="Every object of these classes on the frame is boxed, or none is there: record it for everyone, then go to the next frame"
        @click="signOffStage()"
      >
        {{ todo.some((c) => c.signoff) ? "Sign off again" : "All boxed" }} <kbd>E</kbd>
      </button>
      <button v-if="signed" class="btn ghost sm" :disabled="busy" title="No longer signed off for these classes (Shift+E)" @click="reopenStage()">
        Reopen
      </button>
    </div>
    <ul v-if="status.classes.length" class="rows">
      <li v-for="c in status.classes" :key="c.concept" :class="c.state">
        <strong>{{ c.concept }}</strong> {{ describe(c) }}
      </li>
    </ul>
    <p v-if="status.others.length" class="others">
      Also checked:
      <span v-for="(s, i) in status.others" :key="s.concept" :title="`${s.username}, ${ago(s.signed_at)}`">
        {{ s.concept }}{{ s.boxes.length ? "" : " (none)" }}{{ i < status.others.length - 1 ? ", " : "" }}
      </span>
    </p>
    <span v-if="partial" class="partial" title="A detector learns unmarked boxes on a training frame as background">
      <Icon name="train" :size="13" /> {{ trained }} of {{ plural(boxes.length, "box", "boxes") }} in training
      <button class="btn ghost sm" @click="trainAll">Mark all</button>
    </span>
  </div>
</template>

<style scoped>
.frame-check {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-panel);
  color: var(--text-dim);
  font-size: 12px;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mark {
  flex: none;
  color: var(--text-faint);
}
.done .mark {
  color: var(--verified);
}
.changed .mark {
  color: var(--warn);
}
.label {
  flex: none;
}
/* PickList's root, laid out in a row here. */
.head .classes {
  flex: 1 1 auto;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
}
.classes :deep(.input) {
  min-width: 120px;
  padding: 2px 6px;
  font-size: 12px;
}
.rows {
  margin: 0;
  padding: 0 0 0 22px;
  list-style: none;
}
.rows li {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rows strong {
  color: var(--text);
  font-weight: 500;
}
.rows .done {
  color: var(--verified);
}
.rows .changed,
.partial {
  color: var(--warn);
}
.others {
  margin: 0 0 0 22px;
  color: var(--text-faint);
}
.partial {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 22px;
}
kbd {
  margin-left: 4px;
}
</style>
