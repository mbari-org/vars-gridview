import { defineStore } from "pinia";
import { ref } from "vue";
import { api, ApiError, onUnauthorized } from "@/api/client";

export const useSession = defineStore("session", () => {
  const status = ref<"checking" | "signed-out" | "signed-in">("checking");
  const username = ref("");
  const expired = ref(false);

  onUnauthorized(() => {
    if (status.value === "signed-in") expired.value = true;
    status.value = "signed-out";
  });

  async function check() {
    try {
      username.value = (await api.session()).username;
      status.value = "signed-in";
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      status.value = "signed-out";
    }
  }

  async function signIn(user: string, password: string) {
    username.value = (await api.signIn(user, password)).username;
    expired.value = false;
    status.value = "signed-in";
  }

  async function signOut() {
    await api.signOut().catch(() => undefined);
    status.value = "signed-out";
  }

  return { status, username, expired, check, signIn, signOut };
});
