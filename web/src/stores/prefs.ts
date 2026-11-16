import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { api } from "@/api/client";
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
  /** Model whose neighbors vote on labels. */
  classifyModel: "bioclip2",
  /** Neighbors that vote on a label. */
  neighbors: 25,
  /** Share of the vote a suggestion needs. */
  threshold: 0.6,
  /** Similarity at which two crops count as copies of one picture. */
  duplicateThreshold: 0.95,
  /** After acting on a single box from the keyboard, move to the next one. */
  advance: false,
  /** Boxes a description or example search returns. */
  searchLimit: 500,
  /** Tile label size in px. */
  labelSize: 12,
  favorites: [] as Favorite[],
  /** View-only image adjustments (nothing stored changes). */
  brightness: 1,
  contrast: 1,
  /** Server-side enhancement: underwater color, fringe fix, sharpen. */
  fxColor: false,
  fxFringes: false,
  fxSharpen: false,
  /** Whether deleting a box's last box also deletes its observation. */
  danglingPolicy: "ask" as "ask" | "delete" | "keep",
};

export type Prefs = typeof DEFAULTS;

/** Keys that were renamed: old name -> new name. */
const RENAMED: Record<string, keyof Prefs> = { fxColour: "fxColor" };

/** Stored prefs under their current names. */
export function upgradePrefs(stored: Record<string, unknown>): Partial<Prefs> {
  const out = { ...stored };
  for (const [old, now] of Object.entries(RENAMED)) {
    if (old in out) {
      if (!(now in out)) out[now] = out[old];
      delete out[old];
    }
  }
  return out as Partial<Prefs>;
}

/**
 * Per-user preferences. The server keeps them so they follow the user to
 * any browser; this browser keeps a copy so the app starts with them.
 */
export const usePrefs = defineStore("prefs", () => {
  const session = useSession();
  const key = () => `${session.username || "anon"}:prefs`;
  const prefs = ref<Prefs>({ ...DEFAULTS });
  /** What the server has, as JSON, so unchanged prefs aren't sent back. */
  let synced = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Replace the values in place. Components hold the prefs object itself
   * (`const { prefs } = usePrefs()`), so it must never be swapped out.
   */
  function replace(next: Prefs) {
    const target = prefs.value as Record<string, unknown>;
    for (const k of Object.keys(target)) if (!(k in next)) delete target[k];
    Object.assign(target, next);
  }

  function fromBrowser(): Partial<Prefs> {
    const stored = upgradePrefs(load<Record<string, unknown>>(key(), {}));
    // Kept on its own before it was a preference.
    const policy = load<Prefs["danglingPolicy"] | null>("danglingPolicy", null);
    return policy && !stored.danglingPolicy ? { ...stored, danglingPolicy: policy } : stored;
  }

  async function fromServer() {
    const local = fromBrowser();
    try {
      const remote = upgradePrefs(await api.prefs());
      if (Object.keys(remote).length) {
        replace({ ...DEFAULTS, ...remote });
        synced = JSON.stringify(prefs.value);
      } else if (Object.keys(local).length) {
        // First sign-in since prefs moved to the server: bring this browser's.
        await push();
      }
    } catch {
      // Offline or an old server: this browser's copy will do.
    }
  }

  async function push() {
    const json = JSON.stringify(prefs.value);
    if (json === synced || session.status !== "signed-in") return;
    try {
      // Old names are removed on the server as the new ones are written.
      const gone = Object.fromEntries(Object.keys(RENAMED).map((k) => [k, null]));
      await api.setPrefs({ ...gone, ...JSON.parse(json) });
      synced = json;
    } catch {
      // Tried again on the next change.
    }
  }

  watch(
    () => [session.status, session.username] as const,
    ([status]) => {
      replace({ ...DEFAULTS, ...fromBrowser() });
      synced = "";
      if (status === "signed-in") fromServer();
    },
    { immediate: true },
  );
  watch(
    prefs,
    (v) => {
      save(key(), v);
      clearTimeout(timer);
      timer = setTimeout(push, 600);
    },
    { deep: true },
  );

  /** The fx parameter for crop URLs. Crops come from Skimmer; color
   * correction needs the whole frame, so it applies to the frame only. */
  const cropFx = computed(() =>
    [prefs.value.fxFringes && "fringes", prefs.value.fxSharpen && "sharpen"].filter(Boolean).join(","),
  );
  const frameFx = computed(() => (prefs.value.fxColor ? "color" : ""));
  /** CSS filter for brightness and contrast. */
  const imageFilter = computed(() => {
    const { brightness, contrast } = prefs.value;
    return brightness === 1 && contrast === 1 ? "" : `brightness(${brightness}) contrast(${contrast})`;
  });

  function resetDisplay() {
    Object.assign(prefs.value, {
      brightness: 1,
      contrast: 1,
      fxColor: false,
      fxFringes: false,
      fxSharpen: false,
    });
  }

  function reset() {
    replace({ ...DEFAULTS, favorites: prefs.value.favorites });
  }

  return { prefs, reset, resetDisplay, cropFx, frameFx, imageFilter, DEFAULTS };
});
