import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { load, save } from "@/lib/storage";
import { useSession } from "@/stores/session";

/** A saved concept (and part) applied with one key. */
export interface Favorite {
  concept: string;
  part: string | null;
}

const DEFAULTS = {
  /** Model for "similar to" (look-alikes). */
  similarityModel: "dinov3",
  /** Model for searching by description; must have a text encoder. */
  searchModel: "siglip2",
  /** Model whose neighbours vote on labels. */
  classifyModel: "bioclip2",
  /** Neighbours that vote on a label. */
  neighbors: 25,
  /** Share of the vote a suggestion needs. */
  threshold: 0.6,
  /** Boxes a description or example search returns. */
  searchLimit: 500,
  /** Tile label size in px. */
  labelSize: 12,
  favorites: [] as Favorite[],
  /** View-only image adjustments (nothing stored changes). */
  brightness: 1,
  contrast: 1,
  /** Server-side enhancement: underwater colour, fringe fix, sharpen. */
  fxColour: false,
  fxFringes: false,
  fxSharpen: false,
};

export type Prefs = typeof DEFAULTS;

/** Per-user preferences, kept in this browser. */
export const usePrefs = defineStore("prefs", () => {
  const session = useSession();
  const key = () => `${session.username || "anon"}:prefs`;
  const prefs = ref<Prefs>({ ...DEFAULTS });

  watch(
    () => session.username,
    () => {
      prefs.value = { ...DEFAULTS, ...load<Partial<Prefs>>(key(), {}) };
    },
    { immediate: true },
  );
  watch(prefs, (v) => save(key(), v), { deep: true });

  /** The fx parameter for crop and frame URLs. */
  const cropFx = computed(() =>
    [prefs.value.fxColour && "colour", prefs.value.fxFringes && "fringes", prefs.value.fxSharpen && "sharpen"]
      .filter(Boolean)
      .join(","),
  );
  const frameFx = computed(() => (prefs.value.fxColour ? "colour" : ""));
  /** CSS filter for brightness and contrast. */
  const imageFilter = computed(() => {
    const { brightness, contrast } = prefs.value;
    return brightness === 1 && contrast === 1 ? "" : `brightness(${brightness}) contrast(${contrast})`;
  });

  function resetDisplay() {
    Object.assign(prefs.value, {
      brightness: 1,
      contrast: 1,
      fxColour: false,
      fxFringes: false,
      fxSharpen: false,
    });
  }

  function reset() {
    prefs.value = { ...DEFAULTS, favorites: prefs.value.favorites };
  }

  return { prefs, reset, resetDisplay, cropFx, frameFx, imageFilter, DEFAULTS };
});
