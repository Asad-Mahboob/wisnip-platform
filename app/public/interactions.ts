import { useCallback, useSyncExternalStore } from "react";

/**
 * Session-level optimistic interaction state (likes and saves).
 *
 * - The interface changes immediately; the server is synchronised in the
 *   background with at most one request in flight per target and action.
 * - Rapid toggles coalesce: only the final desired state is sent, and a toggle
 *   that returns to the last confirmed state sends nothing.
 * - Mutations are idempotent on the server (insert ignores duplicates, delete
 *   is a no-op when absent), so retries are safe.
 * - Pending mutations are persisted per account and replayed after a reload,
 *   so they do not depend on page-close events.
 * - State is isolated per account, cleared on sign-out and shared between
 *   tabs of the same account.
 */
export type InteractionAction = "like" | "save";
type Key = string;
type Listener = () => void;
type Failure = "auth" | "rejected" | "network";

const RETRY_DELAYS = [1000, 3000, 8000, 20000];
const CHANNEL = "wisnip-interactions";
const storageKey = (owner: string) => "wisnip-pending-interactions-" + owner;
const keyOf = (target: string, action: InteractionAction): Key => target + ":" + action;

type Message = { owner: string; key: Key; value: boolean };

export class InteractionStore {
  private owner: string | null = null;
  /** Desired values not yet confirmed by the server. */
  private readonly desired = new Map<Key, boolean>();
  /** Values the server confirmed during this session. */
  private readonly confirmed = new Map<Key, boolean>();
  /** Last value seen from loader data, used to detect no-op toggles. */
  private readonly known = new Map<Key, boolean>();
  private readonly inflight = new Map<Key, boolean>();
  private readonly attempts = new Map<Key, number>();
  private readonly timers = new Map<Key, ReturnType<typeof setTimeout>>();
  private readonly failures = new Map<Key, Failure>();
  private readonly listeners = new Set<Listener>();
  private version = 0;
  private channel: BroadcastChannel | null = null;
  private onAuthRequired: (() => void) | null = null;

  constructor(private readonly send: (target: string, action: InteractionAction, value: boolean) => Promise<Response>) {}

  getVersion = () => this.version;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }

  setAuthHandler(handler: (() => void) | null) {
    this.onAuthRequired = handler;
  }

  /** Switches the account whose state is shown; idempotent. */
  setOwner(owner: string | null) {
    if (owner === this.owner) return;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.desired.clear();
    this.confirmed.clear();
    this.known.clear();
    this.inflight.clear();
    this.attempts.clear();
    this.failures.clear();
    this.channel?.close();
    this.channel = null;
    this.owner = owner;
    if (owner && typeof window !== "undefined") {
      for (const [key, value] of Object.entries(this.readPending(owner))) {
        if (typeof value === "boolean") this.desired.set(key, value);
      }
      if (typeof BroadcastChannel === "function") {
        this.channel = new BroadcastChannel(CHANNEL);
        this.channel.onmessage = (event: MessageEvent<Message>) => {
          const message = event.data;
          if (!message || message.owner !== this.owner || typeof message.value !== "boolean") return;
          this.confirmed.set(message.key, message.value);
          if (!this.inflight.has(message.key) && this.desired.get(message.key) === message.value) this.desired.delete(message.key);
          this.notify();
        };
      }
      // Replay mutations persisted before a reload.
      queueMicrotask(() => {
        for (const key of [...this.desired.keys()]) this.flush(key);
      });
    }
    this.notify();
  }

  getOwner() {
    return this.owner;
  }

  /** Effective state: pending > confirmed this session > loader data. */
  isActive(target: string, action: InteractionAction, server: boolean): boolean {
    const key = keyOf(target, action);
    if (this.desired.has(key)) return this.desired.get(key)!;
    if (this.confirmed.has(key)) {
      const value = this.confirmed.get(key)!;
      // Loader data that agrees with the confirmation makes it redundant.
      if (value === server) this.confirmed.delete(key);
      return value;
    }
    return server;
  }

  isPending(target: string, action: InteractionAction) {
    const key = keyOf(target, action);
    return this.desired.has(key) || this.inflight.has(key);
  }

  getFailure(target: string, action: InteractionAction) {
    return this.failures.get(keyOf(target, action));
  }

  toggle(target: string, action: InteractionAction, server: boolean) {
    if (!this.owner) {
      this.onAuthRequired?.();
      return;
    }
    const key = keyOf(target, action);
    this.known.set(key, this.confirmed.get(key) ?? server);
    const next = !this.isActive(target, action, server);
    this.desired.set(key, next);
    this.failures.delete(key);
    this.attempts.delete(key);
    this.persist();
    this.notify();
    this.flush(key);
  }

  /** Applies an intended state without knowing the server state (idempotent). */
  ensure(target: string, action: InteractionAction, value: boolean) {
    if (!this.owner) return;
    const key = keyOf(target, action);
    this.desired.set(key, value);
    this.persist();
    this.notify();
    this.flush(key);
  }

  private baseline(key: Key) {
    return this.confirmed.get(key) ?? this.known.get(key);
  }

  private flush(key: Key) {
    const owner = this.owner;
    if (!owner || this.inflight.has(key) || this.timers.has(key) || !this.desired.has(key)) return;
    const value = this.desired.get(key)!;
    if (value === this.baseline(key)) {
      // Toggled back to the state the server already holds.
      this.desired.delete(key);
      this.persist();
      this.notify();
      return;
    }
    const separator = key.lastIndexOf(":");
    const target = key.slice(0, separator);
    const action = key.slice(separator + 1) as InteractionAction;
    this.inflight.set(key, value);
    this.send(target, action, value).then(
      response => this.settle(owner, key, value, response.ok ? "ok" : response.status === 401 ? "auth"
        : response.status === 408 || response.status === 429 || response.status >= 500 ? "retry" : "rejected"),
      () => this.settle(owner, key, value, "retry"),
    );
  }

  private settle(owner: string, key: Key, value: boolean, outcome: "ok" | "auth" | "retry" | "rejected") {
    if (owner !== this.owner) return;
    this.inflight.delete(key);
    if (outcome === "ok") {
      this.attempts.delete(key);
      this.confirmed.set(key, value);
      if (this.desired.get(key) === value) this.desired.delete(key);
      this.channel?.postMessage({ owner, key, value } satisfies Message);
    } else if (outcome === "retry") {
      const attempt = this.attempts.get(key) ?? 0;
      if (attempt < RETRY_DELAYS.length) {
        this.attempts.set(key, attempt + 1);
        this.timers.set(key, setTimeout(() => {
          this.timers.delete(key);
          this.flush(key);
        }, RETRY_DELAYS[attempt]));
        this.persist();
        this.notify();
        return;
      }
      this.revert(key, "network");
    } else {
      this.revert(key, outcome);
      if (outcome === "auth") this.onAuthRequired?.();
    }
    this.persist();
    this.notify();
    this.flush(key);
  }

  private revert(key: Key, failure: Failure) {
    this.desired.delete(key);
    this.attempts.delete(key);
    this.failures.set(key, failure);
  }

  /** Sends every pending mutation now (for example before signing out). */
  async flushAll(timeoutMs = 3000): Promise<void> {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    for (const key of [...this.desired.keys()]) this.flush(key);
    const started = Date.now();
    while ((this.inflight.size || this.timers.size) && Date.now() - started < timeoutMs) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  /** Retries mutations that are waiting for connectivity. */
  resume() {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      this.timers.delete(key);
      this.flush(key);
    }
  }

  /** Clears account state after sign-out, including persisted mutations. */
  clear(owner: string) {
    try {
      localStorage.removeItem(storageKey(owner));
    } catch {
      // Storage may be unavailable.
    }
    if (this.owner === owner) this.setOwner(null);
  }

  private readPending(owner: string): Record<string, unknown> {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey(owner)) ?? "{}");
      return value && typeof value === "object" ? value : {};
    } catch {
      return {};
    }
  }

  private persist() {
    if (!this.owner) return;
    try {
      if (this.desired.size) localStorage.setItem(storageKey(this.owner), JSON.stringify(Object.fromEntries(this.desired)));
      else localStorage.removeItem(storageKey(this.owner));
    } catch {
      // Without storage, pending state still lives for this page.
    }
  }
}

function sendInteraction(target: string, action: InteractionAction, value: boolean) {
  const body = new URLSearchParams({ intent: action, target, remove: value ? "" : "on" });
  // A plain fetch avoids React Router revalidating every loader on the page;
  // keepalive lets the request finish if the page is closed.
  return fetch("/public-action", { method: "POST", body, keepalive: true, credentials: "same-origin",
    headers: { Accept: "application/json" } });
}

export const interactionStore = new InteractionStore(sendInteraction);

if (typeof window !== "undefined") {
  window.addEventListener("online", () => interactionStore.resume());
}

export function useInteraction(target: string, action: InteractionAction, server: boolean) {
  useSyncExternalStore(interactionStore.subscribe, interactionStore.getVersion, interactionStore.getVersion);
  const active = interactionStore.isActive(target, action, server);
  const toggle = useCallback(() => interactionStore.toggle(target, action, server), [target, action, server]);
  return {
    active,
    pending: interactionStore.isPending(target, action),
    failure: interactionStore.getFailure(target, action),
    toggle,
  };
}
