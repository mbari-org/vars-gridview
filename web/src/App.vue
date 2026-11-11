<script setup lang="ts">
import { onMounted } from "vue";
import Icon from "@/components/Icon.vue";
import SignIn from "@/components/SignIn.vue";
import Workspace from "@/components/Workspace.vue";
import { useSession } from "@/stores/session";

const session = useSession();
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
