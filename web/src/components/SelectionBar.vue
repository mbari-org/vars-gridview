<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/Icon.vue";
import { useEdits } from "@/stores/edits";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";

const selection = useSelection();
const edits = useEdits();
const results = useResults();

// Offer the opposite action when everything selected already has the flag.
const allVerified = computed(() =>
  selection.ordered.every((u) => results.items[u]?.verifier),
);
const allTraining = computed(() =>
  selection.ordered.every((u) => results.items[u]?.training),
);
</script>

<template>
  <Transition name="rise">
    <div v-if="selection.count" class="bar" role="toolbar" aria-label="Selection actions">
      <span class="count">
        <strong>{{ selection.count.toLocaleString() }}</strong> selected
      </span>
      <span class="sep" />
      <button class="btn ghost" @click="edits.dialog = { kind: 'label' }" title="Label (L)">
        <Icon name="tag" /> <span class="text">Label</span> <kbd>L</kbd>
      </button>
      <button
        v-if="!allVerified"
        class="btn ghost"
        @click="edits.verify(true)" title="Verify (V)">
        <Icon name="check" /> <span class="text">Verify</span> <kbd>V</kbd>
      </button>
      <button v-else class="btn ghost" @click="edits.verify(false)" title="Unverify (Shift+V)">
        <Icon name="undo" /> <span class="text">Unverify</span> <kbd>&#x21E7;V</kbd>
      </button>
      <button
        v-if="!allTraining"
        class="btn ghost"
        @click="edits.training(true)" title="Mark for training (T)">
        <Icon name="train" /> <span class="text">Train</span> <kbd>T</kbd>
      </button>
      <button v-else class="btn ghost" @click="edits.training(false)" title="Unmark for training (Shift+T)">
        <Icon name="undo" /> <span class="text">Untrain</span> <kbd>&#x21E7;T</kbd>
      </button>
      <button
        class="btn ghost accept"
       
        title="Verify and mark for training"
        @click="edits.verifyAndTrain()"
      >
        <Icon name="check" /> <span class="text">Accept</span> <kbd>A</kbd>
      </button>
      <span class="sep" />
      <button class="btn ghost danger" @click="edits.askDelete()" title="Delete (Del)">
        <Icon name="trash" /> <span class="text">Delete</span> <kbd>Del</kbd>
      </button>
      <span class="busy" :class="{ on: edits.saving }" aria-live="polite">
        <Icon name="spinner" :size="14" /> Saving
      </span>
      <button class="btn ghost icon close" title="Clear selection (Esc)" @click="selection.clear()">
        <Icon name="x" />
      </button>
    </div>
  </Transition>
</template>

<style scoped>
/* Floats over the gallery it acts on, never over the stage. */
.bar {
  position: absolute;
  z-index: 30;
  bottom: 16px;
  left: 50%;
  max-width: calc(100% - 24px);
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 6px 6px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: rgba(16, 24, 30, 0.96);
  box-shadow: var(--shadow);
  backdrop-filter: blur(8px);
  white-space: nowrap;
}
.count {
  padding-right: 6px;
  color: var(--text-dim);
}
.count strong {
  color: var(--text);
}
.sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--line-strong);
}
.btn kbd {
  margin-left: 2px;
}
.accept {
  color: var(--verified);
}
.busy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 0;
  overflow: hidden;
  color: var(--accent);
  font-size: 12px;
  opacity: 0;
  transition: opacity 0.2s, width 0.2s;
}
.busy.on {
  width: 72px;
  padding-left: 8px;
  opacity: 1;
  transition-delay: 0.3s;
}
.close {
  margin-left: 4px;
}
/* Narrow gallery: drop key hints, then words; titles still say it all. */
@container (max-width: 820px) {
  .bar kbd {
    display: none;
  }
}
@container (max-width: 600px) {
  .bar .text,
  .busy {
    display: none;
  }
  .bar {
    padding-left: 10px;
  }
}
.rise-enter-active,
.rise-leave-active {
  transition: opacity 0.15s, transform 0.15s;
}
.rise-enter-from,
.rise-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
</style>
