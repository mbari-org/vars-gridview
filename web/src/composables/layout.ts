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

/** Width of the docked query panel (keep in step with Workspace's grid). */
export const QUERY_WIDTH = 300;
/** Narrowest the gallery may get when the inspector is dragged wide: two
 * tiles across and room for its toolbars. */
export const MIN_GALLERY = 360;
