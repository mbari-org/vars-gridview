import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { useFit } from "@/composables/fit";

/** A row whose content shrinks by `step` px per level, in a box `room` wide. */
function harness(content: number, room: number, step: number, levels = 3) {
  const words = ref(content);
  const Row = defineComponent({
    setup() {
      const el = ref<HTMLElement>();
      const { level } = useFit(el, levels, () => words.value);
      return () =>
        h("div", [
          h("div", {
            ref: (node) => {
              const div = node as HTMLElement | null;
              if (div && !("fitted" in div.dataset)) {
                div.dataset.fitted = "";
                Object.defineProperty(div, "clientWidth", { get: () => room });
                Object.defineProperty(div, "scrollWidth", { get: () => words.value - step * level.value });
              }
              el.value = div ?? undefined;
            },
            class: `fit-${level.value}`,
          }),
          h("span", { id: "level" }, String(level.value)),
        ]);
    },
  });
  return { wrapper: mount(Row), words };
}

async function settle() {
  for (let i = 0; i < 10; i++) await nextTick();
}

describe("useFit", () => {
  it("stays at full detail when the row fits", async () => {
    const { wrapper } = harness(200, 300, 100);
    await settle();
    expect(wrapper.find("#level").text()).toBe("0");
  });

  it("sheds just enough detail to fit", async () => {
    const { wrapper } = harness(480, 300, 100);
    await settle();
    expect(wrapper.find("#level").text()).toBe("2");
  });

  it("stops at the most compact level", async () => {
    const { wrapper } = harness(5000, 300, 100);
    await settle();
    expect(wrapper.find("#level").text()).toBe("3");
  });

  it("measures again when the content changes, in both directions", async () => {
    const { wrapper, words } = harness(250, 300, 100);
    await settle();
    expect(wrapper.find("#level").text()).toBe("0");
    words.value = 390;
    await settle();
    expect(wrapper.find("#level").text()).toBe("1");
    words.value = 250;
    await settle();
    expect(wrapper.find("#level").text()).toBe("0");
  });
});
