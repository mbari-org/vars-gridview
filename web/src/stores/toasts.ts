import { defineStore } from "pinia";
import { ref } from "vue";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

let nextId = 1;

export const useToasts = defineStore("toasts", () => {
  const toasts = ref<Toast[]>([]);

  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  function push(
    kind: Toast["kind"],
    title: string,
    detail?: string,
    action?: Toast["action"],
  ): number {
    const id = nextId++;
    toasts.value = [...toasts.value.slice(-3), { id, kind, title, detail, action }];
    // Errors stay until dismissed; they usually need reading.
    if (kind !== "error") setTimeout(() => dismiss(id), detail || action ? 6000 : 2500);
    return id;
  }

  return { toasts, push, dismiss };
});
