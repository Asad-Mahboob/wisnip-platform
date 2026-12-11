import { RealtimeClient } from "@supabase/supabase-js";
import type { RealtimeConfig, RealtimeConnection, RealtimeHandlers } from "./notifications";

/**
 * Loaded on demand for signed-in members only. Joins two private broadcast
 * topics on one socket: the member's own topic and the platform-wide topic.
 * Topic access is authorised by RLS on realtime.messages; payloads carry no
 * content, so every read still goes through the RLS-checked API.
 */
const REFRESH_MARGIN_MS = 60_000;

async function loadConfig(): Promise<RealtimeConfig | null> {
  const response = await fetch("/notifications-api?view=realtime", {
    credentials: "same-origin", headers: { Accept: "application/json" },
  });
  if (!response.ok) return null;
  return response.json();
}

export async function connectNotifications(owner: string, handlers: RealtimeHandlers): Promise<RealtimeConnection | null> {
  let config = await loadConfig();
  if (!config || config.userId !== owner) return null;
  let refreshing: Promise<RealtimeConfig | null> | null = null;
  // realtime-js asks for the token on every heartbeat; answer from the cached
  // session and ask the server (which owns refresh) only near expiry.
  const accessToken = async () => {
    if (config && config.expiresAt * 1000 - Date.now() > REFRESH_MARGIN_MS) return config.token;
    refreshing ??= loadConfig().finally(() => { refreshing = null; });
    const next = await refreshing;
    if (next && next.userId === owner) config = next;
    return config?.token ?? null;
  };
  const client = new RealtimeClient(config.url.replace(/^http/, "ws") + "/realtime/v1", {
    params: { apikey: config.key },
    accessToken,
  });
  let interrupted = false;
  const status = (state: string) => {
    if (state === "SUBSCRIBED") {
      if (interrupted) handlers.onResume();
      interrupted = false;
    } else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") interrupted = true;
  };
  const join = (topic: string, shared: boolean) => client
    .channel(topic, { config: { private: true } })
    .on("broadcast", { event: "changed" }, () => handlers.onSignal(shared))
    .subscribe(status);
  join("notifications:" + owner, false);
  join("notifications:all", true);
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      void client.removeAllChannels().finally(() => client.disconnect());
    },
  };
}
