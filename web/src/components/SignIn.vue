<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { api, type SignInOptions } from "@/api/client";
import Logo from "@/components/Logo.vue";
import { deploymentName, useSession } from "@/stores/session";
import { load, save } from "@/lib/storage";

const session = useSession();
const username = ref(load("username", ""));
const password = ref("");
/** The Raziel URL to sign in through; empty is the server's default. */
const razielUrl = ref(load("razielUrl", ""));
/** Raziel URLs signed in through before, newest first. */
const used = ref<string[]>(load("razielUrls", []));
const options = ref<SignInOptions | null>(null);
const choosing = ref(false);
const error = ref("");
const busy = ref(false);
const userInput = ref<HTMLInputElement>();
const passwordInput = ref<HTMLInputElement>();
const urlInput = ref<HTMLInputElement>();

const target = computed(() => razielUrl.value.trim() || options.value?.default_url || "");
/** Deployments to offer: the server's, then ones used here before (if allowed). */
const offered = computed(() => {
  const listed = options.value?.urls ?? [];
  return options.value?.any_url ? [...new Set([...listed, ...used.value])] : listed;
});
/** Only worth a control when there is a choice. */
const canChoose = computed(() => !!options.value && (options.value.any_url || options.value.urls.length > 1));

onMounted(async () => {
  options.value = await api.signInOptions().catch(() => null);
  // A remembered deployment this server no longer offers falls back to its default.
  if (options.value && !options.value.any_url && !options.value.urls.includes(razielUrl.value)) razielUrl.value = "";
  await nextTick();
  (username.value ? passwordInput : userInput).value?.focus();
});

async function choose() {
  choosing.value = true;
  if (!razielUrl.value) razielUrl.value = options.value?.default_url ?? "";
  await nextTick();
  urlInput.value?.select();
}

async function submit() {
  if (busy.value || !username.value || !password.value) return;
  busy.value = true;
  error.value = "";
  try {
    const url = razielUrl.value.trim();
    await session.signIn(username.value.trim(), password.value, url || undefined);
    save("username", username.value.trim());
    // The server says where it signed in (normalized); remember that.
    const chosen = session.razielUrl === options.value?.default_url ? "" : session.razielUrl;
    save("razielUrl", chosen);
    if (chosen) save("razielUrls", [chosen, ...used.value.filter((u) => u !== chosen)].slice(0, 8));
  } catch (e) {
    error.value = (e as Error).message;
    password.value = "";
    passwordInput.value?.focus();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="signin">
    <form class="card" @submit.prevent="submit">
      <Logo class="logo" />
      <h1>Sign in to GridView</h1>
      <p class="dim">Use your VARS account.</p>
      <p v-if="session.expired" class="notice">Your session ended. Sign in again to continue.</p>
      <label>
        <span>Username</span>
        <input ref="userInput" v-model="username" class="input" autocomplete="username" />
      </label>
      <label>
        <span>Password</span>
        <input
          ref="passwordInput"
          v-model="password"
          class="input"
          type="password"
          autocomplete="current-password"
        />
      </label>
      <label v-if="choosing">
        <span>VARS configuration (Raziel URL)</span>
        <input
          v-if="options?.any_url"
          ref="urlInput"
          v-model="razielUrl"
          class="input mono"
          type="url"
          list="raziel-urls"
          placeholder="https://host/config"
          spellcheck="false"
          autocomplete="off"
        />
        <select v-else v-model="razielUrl" class="input">
          <option v-for="u in offered" :key="u" :value="u === options?.default_url ? '' : u">{{ u }}</option>
        </select>
        <datalist id="raziel-urls">
          <option v-for="u in offered" :key="u" :value="u" />
        </datalist>
      </label>
      <p v-else-if="target" class="where faint">
        <span :title="target">VARS at {{ deploymentName(target) }}</span>
        <button v-if="canChoose" type="button" class="link" @click="choose">Change</button>
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button class="btn primary" :disabled="busy || !username || !password">
        {{ busy ? "Signing in..." : "Sign in" }}
      </button>
    </form>
  </main>
</template>

<style scoped>
.signin {
  display: grid;
  place-items: center;
  height: 100%;
  background:
    radial-gradient(1200px 600px at 50% -10%, rgba(63, 208, 201, 0.09), transparent 60%),
    var(--bg);
}
.card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(340px, calc(100vw - 32px));
  padding: 28px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--bg-raised);
  box-shadow: var(--shadow);
}
.logo {
  width: 40px;
  height: 40px;
}
h1 {
  margin: 6px 0 0;
  font-size: 18px;
}
p {
  margin: 0;
}
label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--text-dim);
}
.mono {
  font-size: 12px;
}
.where {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}
.where span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.link {
  flex: none;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
}
.link:hover {
  text-decoration: underline;
}
.btn {
  height: 34px;
  margin-top: 4px;
}
.error {
  color: var(--danger);
}
.notice {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: rgba(242, 194, 91, 0.1);
  color: var(--warn);
}
</style>
