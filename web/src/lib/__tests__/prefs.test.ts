import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

vi.mock("@/api/client", () => ({
  api: {
    prefs: vi.fn(async () => ({ fxColor: true, searchLimit: 200 })),
    setPrefs: vi.fn(async () => ({})),
  },
  onUnauthorized: vi.fn(),
  ApiError: class extends Error {},
}));

import { usePrefs } from "@/stores/prefs";
import { useSession } from "@/stores/session";

const settle = async () => {
  for (let i = 0; i < 5; i++) await nextTick();
};

describe("prefs", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("a component's prefs object stays live after the server's arrive", async () => {
    const store = usePrefs();
    // Components take the object once, before sign-in finishes.
    const { prefs } = store;
    const session = useSession();
    session.username = "kevin";
    session.status = "signed-in";
    await settle();

    expect(prefs.fxColor).toBe(true);
    expect(prefs.searchLimit).toBe(200);
    prefs.fxSharpen = true;
    expect(store.cropFx).toBe("sharpen");
    expect(store.frameFx).toBe("color");
    store.reset();
    expect(prefs.fxColor).toBe(false);
  });
});
