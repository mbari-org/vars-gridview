import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, ApiError, onUnauthorized, type DetectorInfo, type SessionDetails, type VectorChoice } from "@/api/client";
import { setConnection } from "@/backend/connection";

/** The object detector this server offers for proposals, if any. */
const detectorInfo = ref<DetectorInfo | null>(null);

/** Connect to the M3 services the server listed for this user. */
function connect(details: SessionDetails): void {
  setConnection(details.endpoints, details.vectors, details.username, (action, boxes, detail) =>
    api.recordActivity(action, boxes, detail),
  );
  detectorInfo.value = details.detector ?? null;
}

/** "m3.shore.mbari.org" from a Raziel URL, for showing which VARS. */
export function deploymentName(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const useSession = defineStore("session", () => {
  const status = ref<"checking" | "signed-out" | "signed-in">("checking");
  const username = ref("");
  /** The Raziel URL signed in through: which VARS deployment. */
  const razielUrl = ref("");
  const expired = ref(false);
  /** Whose browser-kept state this is: a person on one deployment. */
  const owner = computed(() => (username.value ? `${username.value}@${razielUrl.value}` : ""));

  function use(details: SessionDetails) {
    connect(details);
    razielUrl.value = details.raziel_url;
    username.value = details.username;
  }

  onUnauthorized(() => {
    if (status.value === "signed-in") expired.value = true;
    status.value = "signed-out";
    setConnection(null);
  });

  async function check() {
    try {
      use(await api.session());
      status.value = "signed-in";
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      status.value = "signed-out";
    }
  }

  async function signIn(user: string, password: string, url?: string, vectors?: VectorChoice | null) {
    use(await api.signIn(user, password, url, vectors));
    expired.value = false;
    status.value = "signed-in";
  }

  async function signOut() {
    await api.signOut().catch(() => undefined);
    setConnection(null);
    status.value = "signed-out";
  }

  return { status, username, razielUrl, owner, expired, detector: detectorInfo, check, signIn, signOut };
});
