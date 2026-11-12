<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { conceptColor } from "@/lib/color";
import { plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useIdentity } from "@/stores/identity";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";

/**
 * Link the selected boxes as one individual: a new number for the dive, a
 * number already used there (the selection's concepts first), or none.
 */
const edits = useEdits();
const identity = useIdentity();
const results = useResults();
const selection = useSelection();
const text = ref("");
const active = ref(0);
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();

const boxes = computed(() => selection.ordered.map((u) => results.items[u]).filter(Boolean));
const sequences = computed(() => [...new Set(boxes.value.map((b) => b.video_sequence_name).filter(Boolean))] as string[]);
const sequence = computed(() => (sequences.value.length === 1 ? sequences.value[0] : null));
const dive = computed(() => identity.dive(sequence.value));
const concepts = computed(() => new Set(boxes.value.map((b) => b.concept)));
const current = computed(() => [...new Set(boxes.value.map((b) => identity.of(b)).filter(Boolean))] as string[]);

onMounted(async () => {
  if (sequence.value) identity.load(sequence.value, true);
  await nextTick();
  input.value?.focus();
});

interface Option {
  key: string;
  label: string;
  detail: string;
  run: () => void;
  concepts?: [string, number][];
  danger?: boolean;
}

const options = computed<Option[]>(() => {
  const d = dive.value;
  if (!d) return [];
  const typed = text.value.trim().replace(/^#/, "");
  const out: Option[] = [];
  const existing = d.numbers.filter((n) => !typed || n.value.startsWith(typed));
  // The selection's own concepts first: that is usually the individual.
  existing.sort((a, b) => {
    const mine = (n: typeof a) => Object.keys(n.concepts).some((c) => concepts.value.has(c));
    return Number(mine(b)) - Number(mine(a));
  });
  if (!typed) {
    out.push({
      key: "new",
      label: `New individual #${d.next}`,
      detail: "The next number in this dive",
      run: () => edits.setIdentity(selection.ordered, { new: true }),
    });
  } else if (!d.numbers.some((n) => n.value === typed)) {
    out.push({
      key: `use-${typed}`,
      label: `Use #${typed}`,
      detail: "Not used in this dive yet",
      run: () => edits.setIdentity(selection.ordered, { value: typed }),
    });
  }
  for (const n of existing.slice(0, 60)) {
    const total = Object.values(n.concepts).reduce((a, b) => a + b, 0);
    out.push({
      key: n.value,
      label: `#${n.value}`,
      detail: `${plural(total, "observation")}${current.value.includes(n.value) ? " · selected boxes" : ""}`,
      concepts: Object.entries(n.concepts).sort((a, b) => b[1] - a[1]),
      run: () => edits.setIdentity(selection.ordered, { value: n.value }),
    });
  }
  if (current.value.length && !typed) {
    out.push({
      key: "unlink",
      label: "Unlink",
      detail: `Remove ${current.value.map((v) => `#${v}`).join(", ")} from the selected boxes`,
      danger: true,
      run: () => edits.setIdentity(selection.ordered, { value: null }),
    });
  }
  return out;
});

watch(options, () => (active.value = 0));
watch(active, async () => {
  await nextTick();
  list.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
});

function choose(option: Option) {
  edits.dialog = null;
  option.run();
}

function onKey(event: KeyboardEvent) {
  const n = options.value.length;
  if (event.key === "ArrowDown") active.value = Math.min(active.value + 1, n - 1);
  else if (event.key === "ArrowUp") active.value = Math.max(active.value - 1, 0);
  else if (event.key === "Enter") {
    const option = options.value[active.value];
    if (option) choose(option);
  } else if (event.key === "Escape") edits.dialog = null;
  else return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div class="palette" role="dialog" aria-label="Link as one individual" @keydown="onKey">
      <div class="head">
        <span>
          Same individual
          <span class="faint">· {{ plural(boxes.length, "box", "boxes") }}</span>
        </span>
        <span v-if="sequence" class="faint">{{ sequence }}</span>
      </div>
      <p v-if="sequences.length > 1" class="warn">
        <Icon name="alert" :size="14" />
        Numbers belong to one dive; these boxes are from {{ sequences.length }}. Select boxes from a single dive.
      </p>
      <template v-else>
        <label class="field">
          <span class="faint">#</span>
          <input ref="input" v-model="text" placeholder="Type a number, or pick below" inputmode="numeric" />
        </label>
        <ul ref="list" class="options">
          <li v-if="!dive" class="none faint"><Icon name="spinner" :size="14" /> Loading this dive's numbers...</li>
          <li
            v-for="(o, i) in options"
            :key="o.key"
            :class="{ active: i === active, danger: o.danger }"
            @mouseenter="active = i"
            @mousedown.prevent="choose(o)"
          >
            <strong class="label">{{ o.label }}</strong>
            <span class="concepts">
              <span v-for="[c, k] in (o.concepts ?? []).slice(0, 3)" :key="c" class="concept">
                <span class="dot" :style="{ background: conceptColor(c) }" />{{ c }}<span v-if="k > 1" class="faint"> ×{{ k }}</span>
              </span>
              <span v-if="!o.concepts" class="faint">{{ o.detail }}</span>
            </span>
            <span v-if="o.concepts" class="faint detail">{{ o.detail }}</span>
          </li>
        </ul>
      </template>
      <div class="foot faint">
        <span><kbd>&uarr;</kbd><kbd>&darr;</kbd> choose</span>
        <span><kbd>Enter</kbd> link</span>
        <span><kbd>Esc</kbd> cancel</span>
        <span class="note">Numbers are per dive, as in VARS annotation</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.palette {
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 32px));
  max-height: 70vh;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 8px;
  font-weight: 600;
}
.head .faint {
  font-weight: 400;
}
.field {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 12px 8px;
  padding: 0 10px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
}
.field input {
  flex: 1;
  height: 34px;
  border: 0;
  outline: none;
  background: transparent;
  font: 14px var(--mono);
}
.options {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 0 6px 6px;
  list-style: none;
}
.options li {
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.options li.active {
  background: var(--accent-soft);
}
.options li.danger .label {
  color: var(--danger);
}
.label {
  font-family: var(--mono);
}
.concepts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
  font-size: 12.5px;
}
.concept {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.detail {
  font-size: 12px;
  white-space: nowrap;
}
.none {
  padding: 8px 10px;
}
.warn {
  display: flex;
  gap: 6px;
  margin: 0 14px 12px;
  color: var(--warn);
}
.foot {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 14px;
  border-top: 1px solid var(--line);
  font-size: 12px;
}
.note {
  margin-left: auto;
}
</style>
