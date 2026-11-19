<script setup lang="ts">
import { onMounted, watch } from "vue";
import Icon from "@/components/Icon.vue";
import SignIn from "@/components/SignIn.vue";
import Workspace from "@/components/Workspace.vue";
import { useEdits } from "@/stores/edits";
import { useReference } from "@/stores/reference";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useSession } from "@/stores/session";
import { useStage } from "@/stores/stage";

const session = useSession();

// A new session has none of the old one's boxes loaded; drop the stale page
// so nothing is shown that can't be edited (or belongs to someone else, or
// to another VARS deployment).
watch(
  () => session.status,
  (status) => {
    if (status !== "signed-out") return;
    useResults().clear();
    useSelection().reset();
    useEdits().reset();
    useStage().reset();
    useReference().reset();
  },
);
onMounted(() => session.check().catch(() => (session.status = "signed-out")));
</script>

<template>
  <div v-if="session.status === 'checking'" class="splash">
    <Icon name="spinner" :size="22" />
  </div>
  <SignIn v-else-if="session.status === 'signed-out'" />
  <Workspace v-else />
</template>

<style scoped>
.splash {
  display: grid;
  place-items: center;
  height: 100%;
  color: var(--text-faint);
}
</style>
