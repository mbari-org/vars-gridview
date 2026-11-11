<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Icon from "@/components/Icon.vue";
import { MOD } from "@/lib/keys";
import { plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";

const edits = useEdits();
const remember = ref(false);
const keep = ref<HTMLButtonElement>();
const dialog = computed(() => (edits.dialog?.kind === "delete" ? edits.dialog : null));

// Focus the safer choice once the check is done, so Enter keeps observations.
watch(
  () => dialog.value?.dangling,
  async (dangling) => {
    if (dangling === null || dangling === undefined) return;
    await nextTick();
    keep.value?.focus();
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="dialog" class="scrim" @mousedown.self="edits.dialog = null">
    <div class="modal" role="alertdialog" aria-labelledby="delete-title">
      <header id="delete-title">Delete {{ plural(dialog.uuids.length, "box", "boxes") }}</header>
      <div class="body">
        <p v-if="dialog.dangling === null" class="checking">
          <Icon name="spinner" :size="14" /> Checking their observations...
        </p>
        <template v-else>
          <p>
            {{ plural(dialog.dangling, "observation") }} would be left with no boxes. Delete
            {{ dialog.dangling === 1 ? "it" : "them" }} too? That also removes anything else
            recorded on {{ dialog.dangling === 1 ? "it" : "them" }}.
          </p>
          <label class="remember">
            <input v-model="remember" type="checkbox" />
            <span>Remember my choice (change it in the account menu)</span>
          </label>
        </template>
        <p class="hint"><Icon name="undo" :size="13" /> You can undo with {{ MOD }}+Z.</p>
      </div>
      <footer>
        <button class="btn" @click="edits.dialog = null">Cancel</button>
        <span class="spacer" />
        <button
          class="btn danger"
          :disabled="dialog.dangling === null"
          @click="edits.confirmDelete(true, remember)"
        >
          Delete observations too
        </button>
        <button
          ref="keep"
          class="btn danger solid"
          :disabled="dialog.dangling === null"
          @click="edits.confirmDelete(false, remember)"
        >
          Boxes only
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
.remember {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-dim);
  cursor: pointer;
}
.remember input {
  accent-color: var(--accent);
}
.hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 14px 0 0;
  color: var(--text-faint);
  font-size: 12px;
}
.spacer {
  flex: 1;
}
</style>
