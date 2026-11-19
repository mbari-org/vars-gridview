<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { api, type SignInOptions, type VectorChoice } from "@/api/client";
import Logo from "@/components/Logo.vue";
import { deploymentName, useSession } from "@/stores/session";
import { remember, type Remembered, vectorsFor } from "@/lib/deployments";
import { load, save } from "@/lib/storage";

const session = useSession();
const username = ref(load("username", ""));
const password = ref("");
/** The Raziel URL to sign in through; empty is the server's default. */
const razielUrl = ref(load("razielUrl", ""));
/** Raziel URLs signed in through before, newest first. */
const used = ref<string[]>(load("razielUrls", []));
const options = ref<SignInOptions | null>(null);
/** Vector services chosen per deployment, when not the server's. */
let rememberedVectors = load<Remembered>("vectorsFor", {});
/** The vector database and embedding server for this sign-in. */
const vectors = ref<VectorChoice>({ qdrant_url: "", qdrant_collection: "", embeddings_url: "" });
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
const canChoose = computed(() => !!options.value);
const embeddingsAt = computed(() => (vectors.value.qdrant_url.trim() ? deploymentName(vectors.value.qdrant_url) : ""));

/** Start from what was chosen for this deployment before, else the server's. */
function loadVectors() {
  if (options.value) vectors.value = vectorsFor(rememberedVectors, target.value, options.value.vectors);
}

onMounted(async () => {
  options.value = await api.signInOptions().catch(() => null);
  // A remembered deployment this server no longer offers falls back to its default.
  if (options.value && !options.value.any_url && !options.value.urls.includes(razielUrl.value)) razielUrl.value = "";
  loadVectors();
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
    await session.signIn(username.value.trim(), password.value, url || undefined, options.value ? vectors.value : null);
    save("username", username.value.trim());
    // The server says where it signed in (normalized); remember that.
    const chosen = session.razielUrl === options.value?.default_url ? "" : session.razielUrl;
    save("razielUrl", chosen);
    if (chosen) save("razielUrls", [chosen, ...used.value.filter((u) => u !== chosen)].slice(0, 8));
    if (options.value) {
      rememberedVectors = remember(rememberedVectors, session.razielUrl, vectors.value, options.value.vectors);
      save("vectorsFor", rememberedVectors);
    }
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
          @change="loadVectors"
        />
        <select v-else v-model="razielUrl" class="input" @change="loadVectors">
          <option v-for="u in offered" :key="u" :value="u === options?.default_url ? '' : u">{{ u }}</option>
        </select>
        <datalist id="raziel-urls">
          <option v-for="u in offered" :key="u" :value="u" />
        </datalist>
      </label>
      <fieldset v-if="choosing" class="vectors">
        <legend>Embeddings (until Raziel lists them)</legend>
        <label>
          <span>Vector database (Qdrant URL)</span>
          <input v-model="vectors.qdrant_url" class="input mono" placeholder="Empty turns embeddings off" spellcheck="false" autocomplete="off" />
        </label>
        <label>
          <span>Collection</span>
          <input v-model="vectors.qdrant_collection" class="input mono" spellcheck="false" autocomplete="off" />
        </label>
        <label>
          <span>Embedding server</span>
          <input v-model="vectors.embeddings_url" class="input mono" placeholder="Empty turns search by description off" spellcheck="false" autocomplete="off" />
        </label>
        <button
          v-if="options"
          type="button"
          class="link reset"
          @click="vectors = { ...options.vectors }"
        >
          Use this server's
        </button>
      </fieldset>
      <div v-else-if="target" class="where faint">
        <p>
          <span :title="target">VARS at {{ deploymentName(target) }}</span>
          <button v-if="canChoose" type="button" class="link" @click="choose">Change</button>
        </p>
        <p v-if="options">
          <span :title="vectors.qdrant_url">{{ embeddingsAt ? `Embeddings at ${embeddingsAt}` : "No embeddings" }}</span>
        </p>
      </div>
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
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 12px;
}
.where p {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.vectors {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 8px 10px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
}
.vectors legend {
  padding: 0 4px;
  color: var(--text-faint);
  font-size: 11px;
}
.reset {
  align-self: flex-start;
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
