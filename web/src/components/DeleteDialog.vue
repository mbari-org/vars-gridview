<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";

const edits = useEdits();
const alsoObservations = ref(false);
const confirm = ref<HTMLButtonElement>();
const dialog = computed(() => (edits.dialog?.kind === "delete" ? edits.dialog : null));

// Focus Delete once it is enabled, so Enter confirms.
watch(
  () => dialog.value?.dangling,
  async (dangling) => {
    if (dangling === null || dangling === undefined) return;
    await nextTick();
    confirm.value?.focus();
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="dialog" class="scrim" @mousedown.self="edits.dialog = null">
    <div class="modal" role="alertdialog" aria-labelledby="delete-title">
      <header id="delete-title">Delete {{ plural(dialog.uuids.length, "box", "boxes") }}?</header>
      <div class="body">
        <p>This removes them from VARS for everyone. It can't be undone here.</p>
        <p v-if="dialog.dangling === null" class="checking">
          <Icon name="spinner" :size="14" /> Checking their observations...
        </p>
        <label v-else-if="dialog.dangling > 0" class="option">
          <input v-model="alsoObservations" type="checkbox" />
          <span>
            Also delete the {{ plural(dialog.dangling, "observation") }} that would be left with no
            boxes
          </span>
        </label>
      </div>
      <footer>
        <button class="btn" @click="edits.dialog = null">Cancel</button>
        <button
          ref="confirm"
          class="btn danger solid"
          :disabled="dialog.dangling === null"
          @click="edits.confirmDelete(alsoObservations)"
        >
          Delete
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
p {
  margin: 0 0 10px;
}
.checking {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-faint);
}
.option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
}
.option input {
  margin-top: 2px;
  accent-color: var(--danger);
}
</style>
