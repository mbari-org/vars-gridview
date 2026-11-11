import { defineStore } from "pinia";
import { ref } from "vue";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  title: string;
  detail?: string;
}

let nextId = 1;

export const useToasts = defineStore("toasts", () => {
  const toasts = ref<Toast[]>([]);

  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  function push(kind: Toast["kind"], title: string, detail?: string) {
    const id = nextId++;
    toasts.value = [...toasts.value.slice(-3), { id, kind, title, detail }];
    // Errors stay until dismissed; they usually need reading.
    if (kind !== "error") setTimeout(() => dismiss(id), detail ? 6000 : 3000);
  }

  return { toasts, push, dismiss };
});
