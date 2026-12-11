import { useSyncExternalStore } from "react";

/**
 * Notification state shared by the bell and the notification centre.
 *
 * - One unread-count request when a member's session starts (deferred to idle
 *   time so it never competes with page start or playback), then updates are
 *   pushed over Supabase Realtime. Route changes never refetch.
 * - Realtime is loaded lazily, only for signed-in members, and disconnects
 *   when the tab has been hidden for a while; returning to the tab reconnects
 *   and resynchronises once.
 * - State is per account: switching accounts tears everything down first, and
 *   responses for a previous account are discarded.
 * - Tabs of the same account share read-state changes over BroadcastChannel.
 */
export type NotificationKind = "reply" | "like" | "journey" | "release" | "announcement";
export type NotificationItem = {
  id: string;
  source: "personal" | "broadcast";
  kind: NotificationKind;
  at: string;
  read: boolean;
  actor: string | null;
  actorCount: number;
  subject: "snip" | "response" | null;
  title: string | null;
  excerpt: string;
  href: string | null;
};
export type NotificationPage = { items: NotificationItem[]; next: string | null };

export type RealtimeConfig = { url: string; key: string; userId: string; token: string; expiresAt: number };
export type RealtimeConnection = { stop(): void };
export type RealtimeHandlers = {
  /** A change for this member (`shared` = platform-wide broadcast). */
  onSignal(shared: boolean): void;
  /** The connection (re)joined after an interruption: events may have been missed. */
  onResume(): void;
};
export type NotificationTransport = {
  count(): Promise<number | "signed-out">;
  markRead(ids: string[] | "all"): Promise<boolean>;
  connect(owner: string, handlers: RealtimeHandlers): Promise<RealtimeConnection | null>;
};

type Listener = () => void;
type SyncMessage = { owner: string; type: "read"; ids: string[] | "all"; unread: number } | { owner: string; type: "changed" };

const HIDDEN_DISCONNECT_MS = 5 * 60_000;
const STALE_AFTER_MS = 60_000;
const SHARED_JITTER_MS = 15_000;

export class NotificationStore {
  private owner: string | null = null;
  private unread: number | null = null;
  private version = 0;
  /** Increments whenever the list should be reloaded (new items or read-state changes elsewhere). */
  private generation = 0;
  private readonly listeners = new Set<Listener>();
  private readonly readIds = new Set<string>();
  private allReadAt = 0;
  private counting: Promise<void> | null = null;
  private recount = false;
  private lastCount = 0;
  private connection: RealtimeConnection | null = null;
  private connecting = false;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private sharedTimer: ReturnType<typeof setTimeout> | null = null;
  private startHandle: number | null = null;
  private channel: BroadcastChannel | null = null;
  private session = 0;
  private detach: (() => void) | null = null;

  constructor(private readonly transport: NotificationTransport, private readonly scheduler: {
    idle(run: () => void): number; cancel(handle: number): void;
  } = defaultScheduler) {}

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getVersion = () => this.version;
  getUnread = () => this.unread;
  getGeneration = () => this.generation;
  getOwner = () => this.owner;

  private notify() {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }

  /** Switches the signed-in account (null when signed out); idempotent. */
  setOwner(owner: string | null) {
    if (owner === this.owner) return;
    // Only an account change invalidates lists already on screen; the first
    // owner after page load must not trigger a second fetch.
    const previous = this.owner;
    this.teardown();
    if (previous) this.generation++;
    this.owner = owner;
    this.session++;
    if (owner && typeof window !== "undefined") {
      const session = this.session;
      if (typeof BroadcastChannel === "function") {
        this.channel = new BroadcastChannel("wisnip-notifications");
        this.channel.onmessage = (event: MessageEvent<SyncMessage>) => this.receive(event.data);
      }
      this.attach();
      this.startHandle = this.scheduler.idle(() => {
        this.startHandle = null;
        if (session !== this.session) return;
        void this.refresh();
        if (!document.hidden) void this.connect();
      });
    }
    this.notify();
  }

  private teardown() {
    if (this.startHandle !== null) this.scheduler.cancel(this.startHandle);
    this.startHandle = null;
    this.disconnect();
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    if (this.sharedTimer) clearTimeout(this.sharedTimer);
    this.hiddenTimer = this.sharedTimer = null;
    this.channel?.close();
    this.channel = null;
    this.detach?.();
    this.detach = null;
    this.unread = null;
    this.readIds.clear();
    this.allReadAt = 0;
    this.counting = null;
    this.recount = false;
    this.lastCount = 0;
  }

  private attach() {
    const visibility = () => {
      if (document.hidden) {
        if (!this.hiddenTimer) this.hiddenTimer = setTimeout(() => {
          this.hiddenTimer = null;
          this.disconnect();
        }, HIDDEN_DISCONNECT_MS);
        return;
      }
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
      this.hiddenTimer = null;
      if (!this.connection && !this.connecting) {
        // Events may have been missed while disconnected.
        void this.connect();
        if (Date.now() - this.lastCount > STALE_AFTER_MS) {
          this.generation++;
          void this.refresh();
        }
      }
    };
    const online = () => void this.refresh();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", online);
    this.detach = () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", online);
    };
  }

  private async connect() {
    const owner = this.owner;
    if (!owner || this.connection || this.connecting) return;
    this.connecting = true;
    try {
      const connection = await this.transport.connect(owner, {
        onSignal: shared => this.signal(owner, shared),
        onResume: () => {
          if (owner !== this.owner) return;
          this.generation++;
          void this.refresh();
        },
      });
      if (owner !== this.owner) connection?.stop();
      else this.connection = connection;
    } catch {
      // Realtime is an enhancement: focus and reconnection still resynchronise.
    } finally {
      if (owner === this.owner) this.connecting = false;
    }
  }

  private disconnect() {
    this.connection?.stop();
    this.connection = null;
    this.connecting = false;
  }

  private signal(owner: string, shared: boolean) {
    if (owner !== this.owner) return;
    if (!shared) {
      this.generation++;
      void this.refresh();
      this.channel?.postMessage({ owner, type: "changed" } satisfies SyncMessage);
      return;
    }
    // A platform-wide broadcast reaches every member at once; spreading the
    // follow-up reads avoids a synchronised burst of requests.
    if (this.sharedTimer) return;
    this.sharedTimer = setTimeout(() => {
      this.sharedTimer = null;
      if (owner !== this.owner) return;
      this.generation++;
      void this.refresh();
    }, Math.random() * SHARED_JITTER_MS);
  }

  /** Reloads the unread count; concurrent calls coalesce into at most one follow-up. */
  refresh(): Promise<void> {
    const owner = this.owner;
    if (!owner) return Promise.resolve();
    if (this.counting) {
      this.recount = true;
      return this.counting;
    }
    this.counting = this.transport.count().then(value => {
      if (owner !== this.owner) return;
      this.lastCount = Date.now();
      if (value === "signed-out") {
        this.disconnect();
        this.unread = 0;
      } else this.unread = value;
      this.notify();
    }, () => {
      // Keep the last known count; the next signal, focus or reconnection retries.
    }).finally(() => {
      if (owner !== this.owner) return;
      this.counting = null;
      if (this.recount) {
        this.recount = false;
        void this.refresh();
      }
    });
    return this.counting;
  }

  /** Called by the list after loading a page, so read flags reflect optimistic changes. */
  isRead(item: NotificationItem) {
    return item.read || this.readIds.has(item.id) || Date.parse(item.at) <= this.allReadAt;
  }

  /** Optimistically marks notifications read; reverts the count if the server refuses. */
  async markRead(items: NotificationItem[]) {
    const owner = this.owner;
    const unread = items.filter(item => !this.isRead(item));
    if (!owner || !unread.length) return;
    for (const item of unread) this.readIds.add(item.id);
    const previous = this.unread;
    if (this.unread !== null) this.unread = Math.max(0, this.unread - unread.length);
    this.notify();
    const ok = await this.transport.markRead(unread.map(item => item.id)).catch(() => false);
    if (owner !== this.owner) return;
    if (!ok) {
      for (const item of unread) this.readIds.delete(item.id);
      this.unread = previous;
      this.notify();
      return;
    }
    this.channel?.postMessage({ owner, type: "read", ids: unread.map(item => item.id), unread: this.unread ?? 0 } satisfies SyncMessage);
  }

  async markAllRead() {
    const owner = this.owner;
    if (!owner) return false;
    const previous = { unread: this.unread, allReadAt: this.allReadAt };
    this.allReadAt = Date.now();
    this.unread = 0;
    this.notify();
    const ok = await this.transport.markRead("all").catch(() => false);
    if (owner !== this.owner) return false;
    if (!ok) {
      this.unread = previous.unread;
      this.allReadAt = previous.allReadAt;
      this.notify();
      return false;
    }
    this.channel?.postMessage({ owner, type: "read", ids: "all", unread: 0 } satisfies SyncMessage);
    return true;
  }

  private receive(message: SyncMessage) {
    if (!message || message.owner !== this.owner) return;
    if (message.type === "changed") {
      this.generation++;
      void this.refresh();
      return;
    }
    if (message.ids === "all") this.allReadAt = Date.now();
    else for (const id of message.ids) this.readIds.add(id);
    this.unread = message.unread;
    this.notify();
  }
}

const idleTasks = new Map<number, () => void>();
let nextIdleTask = 1;
const defaultScheduler = {
  /** Never competes with page start: waits for the load event, then idle time. */
  idle(run: () => void) {
    const id = nextIdleTask++;
    let cancel = () => {};
    const done = () => {
      idleTasks.delete(id);
      run();
    };
    const schedule = () => {
      if (typeof requestIdleCallback === "function") {
        const handle = requestIdleCallback(done, { timeout: 4000 });
        cancel = () => cancelIdleCallback(handle);
      } else {
        const handle = setTimeout(done, 1500);
        cancel = () => clearTimeout(handle);
      }
    };
    if (document.readyState === "complete") schedule();
    else {
      window.addEventListener("load", schedule, { once: true });
      cancel = () => window.removeEventListener("load", schedule);
    }
    idleTasks.set(id, () => cancel());
    return id;
  },
  cancel(id: number) {
    idleTasks.get(id)?.();
    idleTasks.delete(id);
  },
};

async function api(params: Record<string, string>, init?: RequestInit) {
  const response = await fetch("/notifications-api?" + new URLSearchParams(params), {
    credentials: "same-origin", headers: { Accept: "application/json" }, ...init,
  });
  return response;
}

export async function fetchNotificationPage(cursor: string | null): Promise<NotificationPage> {
  const response = await api(cursor ? { view: "page", cursor } : { view: "page" });
  if (!response.ok) throw new Error("Notifications unavailable");
  return response.json();
}

const browserTransport: NotificationTransport = {
  async count() {
    const response = await api({ view: "count" });
    if (response.status === 401) return "signed-out";
    if (!response.ok) throw new Error("Unread count unavailable");
    return (await response.json()).unread;
  },
  async markRead(ids) {
    const body = new URLSearchParams(ids === "all" ? { intent: "read-all" } : { intent: "read" });
    if (ids !== "all") for (const id of ids) body.append("id", id);
    const response = await fetch("/notifications-api", { method: "POST", body, credentials: "same-origin",
      headers: { Accept: "application/json" } });
    return response.ok;
  },
  async connect(owner, handlers) {
    const { connectNotifications } = await import("./notifications-realtime");
    return connectNotifications(owner, handlers);
  },
};

export const notificationStore = new NotificationStore(browserTransport);

export function useUnreadNotifications() {
  useSyncExternalStore(notificationStore.subscribe, notificationStore.getVersion, () => 0);
  return notificationStore.getUnread();
}
