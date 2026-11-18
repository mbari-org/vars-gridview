import { defineStore } from "pinia";
import { ref } from "vue";
import { api, ApiError, onUnauthorized, type DetectorInfo, type SessionDetails } from "@/api/client";
import { setConnection } from "@/backend/connection";

/** The object detector this server offers for proposals, if any. */
const detectorInfo = ref<DetectorInfo | null>(null);

/** Connect to the M3 services the server listed for this user. */
function use(details: SessionDetails): string {
  setConnection(details.endpoints, details.vectors, details.username, (action, boxes, detail) =>
    api.recordActivity(action, boxes, detail),
  );
  detectorInfo.value = details.detector ?? null;
  return details.username;
}

export const useSession = defineStore("session", () => {
  const status = ref<"checking" | "signed-out" | "signed-in">("checking");
  const username = ref("");
  const expired = ref(false);

  onUnauthorized(() => {
    if (status.value === "signed-in") expired.value = true;
    status.value = "signed-out";
    setConnection(null);
  });

  async function check() {
    try {
      username.value = use(await api.session());
      status.value = "signed-in";
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      status.value = "signed-out";
    }
  }

  async function signIn(user: string, password: string) {
    username.value = use(await api.signIn(user, password));
    expired.value = false;
    status.value = "signed-in";
  }

  async function signOut() {
    await api.signOut().catch(() => undefined);
    setConnection(null);
    status.value = "signed-out";
  }

  return { status, username, expired, detector: detectorInfo, check, signIn, signOut };
});
