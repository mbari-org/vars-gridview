// Screen size and input kind, as reactive flags shared by every component.

import { readonly, ref, type Ref } from "vue";

function media(query: string): Readonly<Ref<boolean>> {
  if (typeof window === "undefined" || !window.matchMedia) return readonly(ref(false));
  const list = window.matchMedia(query);
  const flag = ref(list.matches);
  list.addEventListener("change", (event) => (flag.value = event.matches));
  return readonly(flag);
}

/** Phones and portrait tablets: one pane at a time, with a tab bar. */
export const narrow = media("(max-width: 899px)");
/** Small laptops and landscape tablets: the query panel slides over. */
export const compact = media("(max-width: 1199px)");
/** A finger, not a mouse: no hover, long-press for menus, taps for selection. */
export const coarse = media("(pointer: coarse)");
