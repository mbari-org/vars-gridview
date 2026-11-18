<script setup lang="ts">
// Who changed which boxes, kept by the server for everyone: review someone's
// work, or open what was done to a set, as boxes.
import { computed, onMounted, ref, watch } from "vue";
import { api } from "@/api/client";
import type { ActivityEntry } from "@/api/types";
import Icon from "@/components/Icon.vue";
import { ago, groupOf, plural } from "@/lib/labels";
import { useEdits } from "@/stores/edits";
import { useQuery } from "@/stores/query";
import { useSession } from "@/stores/session";
import { useToasts } from "@/stores/toasts";

const edits = useEdits();
const query = useQuery();
const session = useSession();
const toasts = useToasts();
const root = ref<HTMLElement>();

const KINDS: { id: string; label: string; actions: string[] }[] = [
  { id: "all", label: "Everything", actions: [] },
  { id: "verify", label: "Verified or accepted", actions: ["verify", "verify-train"] },
  { id: "label", label: "Relabeled", actions: ["label"] },
  { id: "train", label: "Training flag", actions: ["train", "untrain", "verify-train"] },
  { id: "draw", label: "Drawn, proposed or moved", actions: ["draw", "propose", "move"] },
  { id: "delete", label: "Deleted", actions: ["delete"] },
  { id: "signoff", label: "Signed off or reopened", actions: ["sign-off", "reopen"] },
  { id: "links", label: "Individuals and groups", actions: ["identity", "group"] },
];
const PERIODS = [
  { id: "day", label: "Today", days: 0 },
  { id: "week", label: "Last 7 days", days: 7 },
  { id: "month", label: "Last 30 days", days: 30 },
  { id: "all", label: "Any time", days: -1 },
];

const user = ref(session.username);
const kind = ref("all");
const period = ref("week");
const entries = ref<ActivityEntry[]>([]);
const users = ref<string[]>([]);
const loading = ref(false);
const LIMIT = 500;

function since(): string | undefined {
  const p = PERIODS.find((x) => x.id === period.value)!;
  if (p.days < 0) return undefined;
  const d = new Date();
  if (p.days === 0) d.setHours(0, 0, 0, 0);
  else d.setDate(d.getDate() - p.days);
  return d.toISOString();
}

async function load() {
  loading.value = true;
  try {
    const page = await api.activity({
      username: user.value || undefined,
      action: KINDS.find((k) => k.id === kind.value)!.actions,
      since: since(),
      limit: LIMIT,
    });
    entries.value = page.entries;
    users.value = page.users;
  } catch (error) {
    toasts.push("error", "Could not load activity", (error as Error).message);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  root.value?.focus();
  load();
});
watch([user, kind, period], load);

/** "verified 12 boxes", "relabeled 3 boxes as Nanomia", ... */
function describe(e: ActivityEntry): string {
  const n = plural(e.boxes.length, "box", "boxes");
  switch (e.action) {
    case "label":
      return `relabeled ${n} as ${e.detail}`;
    case "verify":
      return `verified ${n}`;
    case "unverify":
      return `unverified ${n}`;
    case "train":
      return `marked ${n} for training`;
    case "untrain":
      return `unmarked ${n} for training`;
    case "verify-train":
      return `accepted ${n} (verified, for training)`;
    case "move":
      return `moved or resized ${n}`;
    case "draw":
      return `drew a ${e.detail} box`;
    case "propose":
      return `added ${n} from ${e.detail} proposals`;
    case "delete":
      return `deleted ${n}`;
    case "identity":
      return e.detail === "unlinked" ? `unlinked ${n} from individuals` : `linked ${n} as individual ${e.detail}`;
    case "group":
      return e.detail === "one" ? `marked ${n} as single animals` : `marked ${n} as ${groupOf(e.detail)}`;
    case "undo":
      return `undid a change to ${n}`;
    case "redo":
      return `redid a change to ${n}`;
    case "sign-off":
      return `signed off ${e.detail} on a frame (${n})`;
    case "reopen":
      return `reopened ${e.detail} on a frame`;
    default:
      return `${e.action} ${n}`;
  }
}

const deletions = new Set(["delete"]);
const openable = computed(() => entries.value.filter((e) => !deletions.has(e.action)));
/** Each box once, noted with its newest entry. */
function noted(list: ActivityEntry[]): Map<string, string> {
  const boxes = new Map<string, string>();
  for (const e of list) {
    for (const b of e.boxes) if (!boxes.has(b)) boxes.set(b, `${e.username} ${describe(e)}, ${ago(e.at)}`);
  }
  return boxes;
}
const allBoxes = computed(() => noted(openable.value));

function open(list: ActivityEntry[]) {
  const boxes = noted(list);
  if (!boxes.size) return;
  edits.dialog = null;
  const who = user.value || "everyone";
  query.openList({
    name: `Activity: ${who}`,
    boxes: [...boxes].map(([uuid, note]) => ({ uuid, note })),
    rejected: 0,
  });
}
</script>

<template>
  <div class="scrim" @mousedown.self="edits.dialog = null">
    <div ref="root" class="modal activity" role="dialog" aria-labelledby="activity-title" tabindex="-1">
      <header id="activity-title">Activity</header>
      <div class="controls">
        <select v-model="user" class="input" aria-label="Whose work">
          <option value="">Everyone</option>
          <option v-for="u in users.includes(session.username) ? users : [session.username, ...users]" :key="u" :value="u">
            {{ u === session.username ? `${u} (you)` : u }}
          </option>
        </select>
        <select v-model="kind" class="input" aria-label="What">
          <option v-for="k in KINDS" :key="k.id" :value="k.id">{{ k.label }}</option>
        </select>
        <select v-model="period" class="input" aria-label="When">
          <option v-for="p in PERIODS" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
        <Icon v-if="loading" name="spinner" :size="14" />
      </div>
      <div class="body">
        <p v-if="!loading && !entries.length" class="faint">Nothing in this period.</p>
        <ul class="rows">
          <li v-for="e in entries" :key="e.id" class="row">
            <span class="when faint" :title="new Date(e.at).toLocaleString()">{{ ago(e.at) }}</span>
            <span class="what"><strong>{{ e.username }}</strong> {{ describe(e) }}</span>
            <button
              v-if="!deletions.has(e.action)"
              class="btn ghost sm"
              title="Open these boxes as a list"
              @click="open([e])"
            >
              Open
            </button>
          </li>
        </ul>
        <p v-if="entries.length >= LIMIT" class="faint">Showing the newest {{ LIMIT }}; narrow the period to see older ones.</p>
      </div>
      <footer>
        <span class="faint">Deleted boxes can't be opened; their entries stay.</span>
        <button class="btn ghost" @click="edits.dialog = null">Close</button>
        <button class="btn primary" :disabled="!allBoxes.size" @click="open(openable)">
          Open all {{ plural(allBoxes.size, "box", "boxes") }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.activity {
  width: min(820px, calc(100vw - 32px));
  outline: none;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 0 20px 10px;
}
.controls .input {
  width: auto;
}
.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
}
.row:nth-child(odd) {
  background: rgba(255, 255, 255, 0.02);
}
.when {
  font-size: 12px;
  white-space: nowrap;
}
.what {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
footer .faint {
  margin-right: auto;
  font-size: 12px;
}
</style>
