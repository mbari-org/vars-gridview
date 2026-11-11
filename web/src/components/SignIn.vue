<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import Logo from "@/components/Logo.vue";
import { useSession } from "@/stores/session";
import { load, save } from "@/lib/storage";

const session = useSession();
const username = ref(load("username", ""));
const password = ref("");
const error = ref("");
const busy = ref(false);
const userInput = ref<HTMLInputElement>();
const passwordInput = ref<HTMLInputElement>();

onMounted(async () => {
  await nextTick();
  (username.value ? passwordInput : userInput).value?.focus();
});

async function submit() {
  if (busy.value || !username.value || !password.value) return;
  busy.value = true;
  error.value = "";
  try {
    await session.signIn(username.value.trim(), password.value);
    save("username", username.value.trim());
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
  width: 340px;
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
