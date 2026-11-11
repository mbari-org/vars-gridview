<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "@/api/client";
import PickList from "@/components/PickList.vue";
import { newId } from "@/lib/browser";
import { filterDef, isComplete, parseUuids, type QueryFilter } from "@/lib/filters";
import { useReference } from "@/stores/reference";

const props = defineProps<{ kind: string }>();
const emit = defineEmits<{ add: [filter: QueryFilter]; cancel: [] }>();

const reference = useReference();
const def = computed(() => filterDef(props.kind));
const values = ref<string[]>([]);
const text = ref("");
const min = ref<number | null>(null);
const max = ref<number | null>(null);
const error = ref("");
const busy = ref(false);
const textInput = ref<HTMLInputElement | HTMLTextAreaElement>();
const pickList = ref<InstanceType<typeof PickList>>();

const items = computed(() => {
  const input = def.value.input;
  return input.type === "pick" ? reference[input.source] : null;
});

onMounted(() => {
  const input = def.value.input;
  if (input.type === "pick") {
    reference.ensure(input.source).catch((e) => (error.value = `Could not load list: ${e.message}`));
  } else {
    textInput.value?.focus();
  }
});

function draft(): QueryFilter {
  const input = def.value.input;
  const id = newId();
  if (input.type === "text") {
    const vals = text.value.split(/\s*[,\n]\s*/).map((v) => v.trim()).filter(Boolean);
    return { id, kind: props.kind, values: vals };
  }
  if (input.type === "range") return { id, kind: props.kind, values: [], min: min.value, max: max.value };
  return { id, kind: props.kind, values: values.value };
}

async function add() {
  error.value = "";
  const input = def.value.input;
  // Typed but not picked from the list yet: take the match.
  if (input.type === "pick") pickList.value?.commit();
  if (input.type === "uuids") {
    const { valid, invalid } = parseUuids(text.value);
    if (invalid.length) {
      error.value = `Not UUIDs: ${invalid.slice(0, 3).join(", ")}${invalid.length > 3 ? "..." : ""}`;
      return;
    }
    values.value = valid;
  }
  if (input.type === "range" && min.value != null && max.value != null && min.value > max.value) {
    error.value = "Minimum is greater than maximum";
    return;
  }
  const filter = draft();
  if (!isComplete(filter)) {
    error.value =
      input.type === "pick" ? "Type and pick a value from the list" : "Enter a value first";
    return;
  }
  if (def.value.expandsDescendants) {
    busy.value = true;
    try {
      filter.expanded = await api.descendants(filter.values[0]);
    } catch (e) {
      error.value = `Could not load descendants: ${(e as Error).message}`;
      return;
    } finally {
      busy.value = false;
    }
  }
  emit("add", filter);
}
</script>

<template>
  <div class="editor" @keydown.esc.stop="emit('cancel')">
    <div class="head">
      <strong>{{ def.label }}</strong>
      <span class="faint">{{ def.hint }}</span>
    </div>

    <PickList
      v-if="def.input.type === 'pick'"
      ref="pickList"
      v-model="values"
      :items="items"
      :multiple="def.input.multiple"
      autofocus
      @submit="add"
    />
    <input
      v-else-if="def.input.type === 'text'"
      ref="textInput"
      v-model="text"
      class="input"
      :placeholder="def.input.placeholder"
      @keydown.enter.prevent="add"
    />
    <textarea
      v-else-if="def.input.type === 'uuids'"
      ref="textInput"
      v-model="text"
      class="input"
      rows="5"
      placeholder="One UUID per line"
      @keydown.enter.ctrl.prevent="add"
    />
    <div v-else-if="def.input.type === 'range'" class="range">
      <input v-model.number="min" class="input" type="number" placeholder="Min" @keydown.enter.prevent="add" />
      <span class="faint">to</span>
      <input v-model.number="max" class="input" type="number" placeholder="Max" @keydown.enter.prevent="add" />
      <span class="faint">{{ def.input.unit }}</span>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <div class="actions">
      <button class="btn sm ghost" @click="emit('cancel')">Cancel</button>
      <button class="btn sm primary" :disabled="busy" @click="add">{{ busy ? "Loading..." : "Add filter" }}</button>
    </div>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--bg-raised);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.head {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.head .faint {
  font-size: 12px;
}
.range {
  display: flex;
  align-items: center;
  gap: 6px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
</style>
