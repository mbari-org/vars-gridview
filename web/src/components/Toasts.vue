<script setup lang="ts">
import Icon from "@/components/Icon.vue";
import { useToasts } from "@/stores/toasts";

const toasts = useToasts();
const ICONS = { info: "info", success: "check", error: "alert" } as const;
</script>

<template>
  <div class="toasts" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="t in toasts.toasts" :key="t.id" class="toast" :class="t.kind" role="status">
        <Icon :name="ICONS[t.kind]" class="icon" />
        <div class="text">
          <strong>{{ t.title }}</strong>
          <pre v-if="t.detail">{{ t.detail }}</pre>
        </div>
        <button
          v-if="t.action"
          class="btn ghost sm action"
          @click="t.action.run(); toasts.dismiss(t.id)"
        >
          {{ t.action.label }}
        </button>
        <button class="btn ghost icon sm" title="Dismiss" @click="toasts.dismiss(t.id)">
          <Icon name="x" :size="14" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  z-index: 60;
  right: 16px;
  bottom: 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.toast {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: min(360px, calc(100vw - 32px));
  padding: 10px 8px 10px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
  pointer-events: auto;
}
.icon {
  margin-top: 2px;
}
.action {
  margin: -3px 0;
  color: var(--accent);
  font-weight: 600;
}
.success .icon {
  color: var(--verified);
}
.info .icon {
  color: var(--accent);
}
.error {
  border-color: rgba(255, 122, 112, 0.45);
}
.error .icon {
  color: var(--danger);
}
.text {
  flex: 1;
  min-width: 0;
}
pre {
  margin: 4px 0 0;
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  color: var(--text-dim);
  font: 11.5px/1.45 var(--mono);
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
