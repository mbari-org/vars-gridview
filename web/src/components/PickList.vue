<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { rankMatches } from "@/lib/fuzzy";

const props = defineProps<{
  items: readonly string[] | null;
  multiple: boolean;
  placeholder?: string;
  autofocus?: boolean;
}>();
const model = defineModel<string[]>({ required: true });
const emit = defineEmits<{ submit: [] }>();

const text = ref("");
const active = ref(0);
const open = ref(false);
const input = ref<HTMLInputElement>();

const matches = computed(() =>
  props.items ? rankMatches(props.items, text.value, 40).filter((i) => !model.value.includes(i)) : [],
);
watch(matches, () => (active.value = 0));
// Stays enabled while the list loads: a disabled field can't take focus,
// and typing would then reach the global single-key shortcuts instead.
onMounted(() => props.autofocus && input.value?.focus());

function choose(item: string) {
  model.value = props.multiple ? [...model.value, item] : [item];
  text.value = "";
  if (!props.multiple) open.value = false;
}

/** Take what is typed: an exact match if there is one, else the best match. */
function commit(): boolean {
  const typed = text.value.trim().toLowerCase();
  if (!typed) return false;
  const exact = matches.value.find((m) => m.toLowerCase() === typed);
  const item = exact ?? matches.value[active.value] ?? matches.value[0];
  if (!item) return false;
  choose(item);
  return true;
}

defineExpose({ commit });

function onKey(event: KeyboardEvent) {
  if (event.key === "ArrowDown") {
    active.value = Math.min(active.value + 1, matches.value.length - 1);
  } else if (event.key === "ArrowUp") {
    active.value = Math.max(active.value - 1, 0);
  } else if (event.key === "Enter") {
    const item = matches.value[active.value];
    if (text.value && item) {
      choose(item);
      // One value is all a single pick needs; don't make Enter be pressed twice.
      if (!props.multiple) emit("submit");
    } else if (model.value.length) {
      emit("submit");
    }
  } else if (event.key === "Backspace" && !text.value && model.value.length) {
    model.value = model.value.slice(0, -1);
  } else if (event.key === "Escape" && open.value && text.value) {
    text.value = "";
  } else {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <div class="pick">
    <div v-if="model.length" class="chosen">
      <span v-for="item in model" :key="item" class="chip">
        {{ item }}
        <button title="Remove" @click="model = model.filter((i) => i !== item)">
          <Icon name="x" :size="12" />
        </button>
      </span>
    </div>
    <div class="field">
      <input
        ref="input"
        v-model="text"
        class="input"
        :placeholder="items ? (placeholder ?? 'Type to search') : 'Loading list...'"
        @focus="open = true"
        @blur="open = false"
        @input="open = true"
        @keydown="onKey"
      />
      <ul v-if="open && text && matches.length" class="menu" @mousedown.prevent>
        <li
          v-for="(item, i) in matches"
          :key="item"
          :class="{ active: i === active }"
          @mouseenter="active = i"
          @click="choose(item)"
        >
          {{ item }}
        </li>
      </ul>
      <div v-else-if="open && text" class="menu empty">{{ items ? "No matches" : "Loading list..." }}</div>
    </div>
  </div>
</template>

<style scoped>
.pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.chosen {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 2px 1px 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-size: 12px;
}
.chip button {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.chip button:hover {
  background: rgba(63, 208, 201, 0.2);
}
.field {
  position: relative;
}
.menu {
  position: absolute;
  z-index: 20;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 260px;
  overflow: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.menu li {
  padding: 5px 8px;
  border-radius: 4px;
  cursor: pointer;
}
.menu li.active {
  background: var(--bg-hover);
  color: var(--accent-strong);
}
.menu.empty {
  padding: 8px 10px;
  color: var(--text-faint);
}
</style>
