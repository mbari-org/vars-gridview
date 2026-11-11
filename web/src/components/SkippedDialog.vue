<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "@/api/client";
import type { SkippedBox } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { copyText } from "@/lib/browser";
import { formatTimestamp, plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useResults } from "@/stores/results";
import { useToasts } from "@/stores/toasts";

const edits = useEdits();
const results = useResults();
const toasts = useToasts();
const root = ref<HTMLElement>();
const fixing = ref(false);
const expanded = ref(new Set<string>());
const PREVIEW = 50;

onMounted(() => root.value?.focus());

const HELP: Record<SkippedBox["stage"], string> = {
  box: "The box's data in VARS is malformed or out of range. GridView can fix rounding and boxes hanging off the top or left edge; anything else needs editing in VARS.",
  frame: "The box itself is fine, but there is no image or web video to draw it on. Check the media (image URL, proxy video) for these moments.",
  row: "Annosaurus returned a row GridView could not read.",
};

const groups = computed(() => {
  const byReason = new Map<string, SkippedBox[]>();
  for (const box of results.skippedBoxes) {
    const list = byReason.get(box.reason) ?? [];
    list.push(box);
    byReason.set(box.reason, list);
  }
  return [...byReason.entries()]
    .map(([reason, boxes]) => ({ reason, boxes, stage: boxes[0].stage }))
    .sort((a, b) => b.boxes.length - a.boxes.length);
});
const fixable = computed(() =>
  results.skippedBoxes.filter((b) => b.repair && b.association_uuid),
);

function shown(reason: string, boxes: SkippedBox[]) {
  return expanded.value.has(reason) ? boxes : boxes.slice(0, PREVIEW);
}

function expand(reason: string) {
  expanded.value = new Set([...expanded.value, reason]);
}

async function copy(text: string, what: string) {
  try {
    await copyText(text);
    toasts.push("info", `Copied ${what}`);
  } catch {
    toasts.push("error", "Could not copy to the clipboard");
  }
}

function copyUuids(boxes: SkippedBox[]) {
  const uuids = boxes.map((b) => b.association_uuid).filter(Boolean);
  copy(uuids.join("\n"), plural(uuids.length, "UUID"));
}

const COLUMNS: (keyof SkippedBox)[] = [
  "reason", "detail", "association_uuid", "observation_uuid", "imaged_moment_uuid", "concept",
  "observer", "video_sequence_name", "recorded_timestamp", "image_url", "video_uri", "link_value",
];

function download() {
  const clean = (v: unknown) => (v == null ? "" : String(v).replace(/[\t\n\r]+/g, " "));
  const lines = [COLUMNS.join("\t"), ...results.skippedBoxes.map((b) => COLUMNS.map((c) => clean(b[c])).join("\t"))];
  const url = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/tab-separated-values" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "gridview-skipped-boxes.tsv" });
  link.click();
  URL.revokeObjectURL(url);
}

async function fixAll() {
  fixing.value = true;
  try {
    const uuids = fixable.value.map((b) => b.association_uuid!);
    const result = await api.repairSkipped(uuids);
    if (result.repaired.length) {
      toasts.push("success", `Fixed ${plural(result.repaired.length, "box", "boxes")}`);
    }
    if (result.failures.length) {
      toasts.push(
        "error",
        `${plural(result.failures.length, "box", "boxes")} could not be fixed`,
        result.failures.slice(0, 8).map((f) => `${f.uuid.slice(0, 8)}: ${f.error}`).join("\n"),
      );
    }
    await results.reload();
    if (!results.skipped) edits.dialog = null;
  } catch (error) {
    toasts.push("error", "Fixing failed", (error as Error).message);
  } finally {
    fixing.value = false;
  }
}

function boxText(link: string | null): string {
  return link ?? "(empty)";
}
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div ref="root" class="modal skipped" role="dialog" aria-labelledby="skipped-title" tabindex="-1">
      <header id="skipped-title">
        {{ plural(results.skippedBoxes.length, "box", "boxes") }} on this page could not be shown
      </header>
      <div class="body">
        <p v-if="!groups.length" class="faint">Nothing was skipped.</p>
        <section v-for="g in groups" :key="g.reason" class="group">
          <div class="group-head">
            <div>
              <strong>{{ g.reason }}</strong>
              <span class="count">{{ g.boxes.length.toLocaleString() }}</span>
              <p class="help">{{ HELP[g.stage] }}</p>
            </div>
            <button class="btn ghost sm" title="Copy their association UUIDs" @click="copyUuids(g.boxes)">
              <Icon name="copy" :size="14" /> Copy UUIDs
            </button>
          </div>
          <ul class="rows">
            <li v-for="(b, i) in shown(g.reason, g.boxes)" :key="b.association_uuid ?? i" class="row">
              <div class="what">
                <span class="concept">{{ b.concept ?? "Unknown concept" }}</span>
                <span class="faint">
                  {{ [b.video_sequence_name, formatTimestamp(b.recorded_timestamp)].filter(Boolean).join(" · ") }}
                </span>
              </div>
              <button
                v-if="b.association_uuid"
                class="uuid mono"
                title="Copy association UUID"
                @click="copy(b.association_uuid, 'UUID')"
              >
                {{ b.association_uuid }} <Icon name="copy" :size="12" />
              </button>
              <div v-if="b.detail" class="detail">{{ b.detail }}</div>
              <div v-if="g.stage === 'box'" class="data mono">
                <span class="raw" :title="boxText(b.link_value)">{{ boxText(b.link_value) }}</span>
                <span v-if="b.repair" class="fix">
                  <Icon name="right" :size="12" />
                  x {{ b.repair.x }}, y {{ b.repair.y }}, {{ b.repair.width }} x {{ b.repair.height }}
                </span>
              </div>
              <div v-else-if="g.stage === 'frame' && (b.image_url || b.video_uri)" class="data mono faint">
                {{ b.image_url || b.video_uri }}
              </div>
            </li>
          </ul>
          <button
            v-if="g.boxes.length > PREVIEW && !expanded.has(g.reason)"
            class="btn ghost sm more"
            @click="expand(g.reason)"
          >
            Show all {{ g.boxes.length.toLocaleString() }}
          </button>
        </section>
      </div>
      <footer>
        <button class="btn" :disabled="!results.skippedBoxes.length" @click="download">
          <Icon name="down" :size="14" /> Download TSV
        </button>
        <span class="spacer" />
        <button class="btn" @click="edits.dialog = null">Close</button>
        <button
          v-if="fixable.length"
          class="btn primary"
          :disabled="fixing"
          :title="'Round coordinates and clip boxes to the frame edge, then reload this page'"
          @click="fixAll"
        >
          <Icon :name="fixing ? 'spinner' : 'check'" :size="14" />
          Fix {{ plural(fixable.length, "box", "boxes") }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.skipped {
  width: min(980px, calc(100vw - 32px));
  outline: none;
}
.group + .group {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.count {
  margin-left: 8px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(242, 194, 91, 0.12);
  color: var(--warn);
  font-size: 12px;
}
.help {
  max-width: 640px;
  margin: 4px 0 8px;
  color: var(--text-dim);
  font-size: 12.5px;
}
.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 12px;
  padding: 7px 8px;
  border-radius: var(--radius-sm);
}
.row:nth-child(odd) {
  background: rgba(255, 255, 255, 0.02);
}
.what {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.concept {
  font-weight: 600;
  white-space: nowrap;
}
.what .faint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.uuid {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-dim);
  font-size: 11.5px;
  cursor: pointer;
}
.uuid:hover {
  color: var(--accent);
}
.detail {
  grid-column: 1 / -1;
  color: var(--danger);
  font-size: 12px;
}
.data {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 11.5px;
}
.raw {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-dim);
}
.fix {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  color: var(--verified);
}
.more {
  margin-top: 6px;
}
.spacer {
  flex: 1;
}
footer .btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
