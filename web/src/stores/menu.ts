import { defineStore } from "pinia";
import { ref } from "vue";

/** Where the right-click menu is open, if it is. It acts on the selection. */
export const useMenu = defineStore("menu", () => {
  const at = ref<{ x: number; y: number } | null>(null);

  function open(event: MouseEvent) {
    event.preventDefault();
    at.value = { x: event.clientX, y: event.clientY };
  }

  function close() {
    at.value = null;
  }

  return { at, open, close };
});
