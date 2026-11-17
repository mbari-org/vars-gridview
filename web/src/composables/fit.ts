// Shed detail until a row of controls fits, by measuring rather than by
// fixed breakpoints: what fits depends on which buttons are showing.

import { nextTick, onBeforeUnmount, ref, watch, type Ref, type WatchSource } from "vue";

/**
 * How much detail `el` must drop to fit its width: 0 shows everything and
 * each level up is more compact, up to `levels`. Re-measured when the
 * element's container resizes, when it appears, and when `content` changes.
 */
export function useFit(el: Ref<HTMLElement | null | undefined>, levels: number, content?: WatchSource) {
  const level = ref(0);
  let running = false;
  let again = false;

  const overflows = (node: HTMLElement) => node.scrollWidth > node.clientWidth + 1;

  async function fit() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    do {
      again = false;
      // All of this runs in microtasks, so nothing paints in between.
      level.value = 0;
      await nextTick();
      while (el.value && level.value < levels && overflows(el.value)) {
        level.value++;
        await nextTick();
      }
    } while (again);
    running = false;
  }

  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => fit());
  watch(
    el,
    (node, old) => {
      if (old?.parentElement) observer?.unobserve(old.parentElement);
      if (node?.parentElement) observer?.observe(node.parentElement);
      if (node) fit();
    },
    { flush: "post" },
  );
  if (content) watch(content, () => fit(), { flush: "post" });
  onBeforeUnmount(() => observer?.disconnect());

  return { level, fit };
}
