import { discoveryHintLimit, historyBatchSize, historyLevel, type FlowRecord } from "./flow-history";

type StoredRecord = FlowRecord & { owner: string; pending: boolean };
export type DiscoveryHints = { viewed: string[]; completed: string[] };
export const emptyHints: DiscoveryHints = { viewed: [], completed: [] };

// Flow discovery upgrades a viewing level. A Journey is a seekable position
// and may move backwards. A new revision must never inherit the old position.
function newer(row: FlowRecord, current?: FlowRecord) {
  if (!current) return true;
  return row.journey ? (row.updatedAt ?? 0) >= (current.updatedAt ?? 0) : historyLevel(row) > historyLevel(current);
}

function sameWrite(a: FlowRecord, b: FlowRecord) {
  return a.revision === b.revision && a.updatedAt === b.updatedAt && historyLevel(a) === historyLevel(b);
}

const retriedOwners = new Set<string>();
let detachLifecycle: (() => void) | undefined;
let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("wisnip-flow-history", 1);
    request.onupgradeneeded = () => {
      const records = request.result.createObjectStore("records", { keyPath: ["owner", "entry"] });
      records.createIndex("owner", "owner");
      request.result.createObjectStore("identity");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, work: (records: IDBObjectStore, identity: IDBObjectStore) => Promise<T>) {
  const db = await openDatabase();
  const tx = db.transaction(["records", "identity"], mode,
    mode === "readwrite" ? { durability: "strict" } : undefined);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  const [value] = await Promise.all([work(tx.objectStore("records"), tx.objectStore("identity")), done]);
  return value;
}

function readOwner(records: IDBObjectStore, owner: string): Promise<StoredRecord[]> {
  return result(records.index("owner").getAll(owner));
}

export class BrowserFlowHistory {
  private initialized?: Promise<string>;
  private readonly pending = new Map<string, StoredRecord>();
  private readonly volatile = new Map<string, FlowRecord>();
  private departureAttempted = false;
  private recovery?: StoredRecord[];

  constructor(private readonly user?: string) {}

  private initialize() {
    return this.initialized ??= transaction("readwrite", async (records, identity) => {
      let guest: string | undefined = await result(identity.get("guest"));
      if (!guest) {
        guest = "guest:" + crypto.randomUUID();
        await result(identity.put(guest, "guest"));
      }
      if (!this.user) return guest;
      const account = this.user;
      const [existing, anonymous] = await Promise.all([readOwner(records, account), readOwner(records, guest)]);
      const known = new Map(existing.map(row => [row.entry, row]));
      const previous = existing.filter(row => row.pending);
      for (const row of anonymous) {
        const current = known.get(row.entry);
        if (newer(row, current)) {
          const merged = { ...row, owner: account, pending: true };
          records.put(merged);
          known.set(row.entry, merged);
        }
        records.delete([guest, row.entry]);
      }
      // Rotate the guest owner after claiming its records, so an old guest tab
      // cannot transfer later activity into another account.
      if (anonymous.length || !retriedOwners.has(account)) {
        await result(identity.put("guest:" + crypto.randomUUID(), "guest"));
      }
      return { previous, known, account };
    }).then(value => {
      if (typeof value === "string") return value;
      for (const row of value.known.values()) {
        if (row.pending) this.pending.set(row.entry, row);
      }
      // Claim Journeys immediately. The server preserves existing account rows.
      const journeys = [...this.pending.values()].filter(row => row.journey);
      if (journeys.length) void this.retry(journeys).then(() => {
        if (journeys.some(row => !this.pending.has(row.entry))) this.onClaim?.();
      }).catch(() => {});
      this.recovery = value.previous.filter(row => !row.journey);
      this.recover();
      return value.account;
    });
  }

  private onClaim?: () => void;
  start(onClaim?: () => void) {
    this.onClaim = onClaim;
    if (this.user) {
      try {
        for (const key of Object.keys(sessionStorage))
          if (/^wisnip-position-(guest-)?[a-f0-9-]{73}$/i.test(key)) sessionStorage.removeItem(key);
      } catch { /* Storage is optional. */ }
    }
    // Keep the current account attached through internal navigation outside the public layout.
    detachLifecycle?.();
    void this.initialize().catch(() => {});
    const departure = () => {
      if (this.departureAttempted || !this.user || !this.pending.size) return;
      this.departureAttempted = true;
      const pending = [...this.pending.values()];
      const limit = pending.some(row => row.journey) ? 300 : historyBatchSize;
      void this.send(pending.slice(0, limit), true).catch(() => {});
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") departure();
      else {
        this.departureAttempted = false;
        this.recover();
      }
    };
    const resumed = () => { this.departureAttempted = false; };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", departure);
    window.addEventListener("pageshow", resumed);
    detachLifecycle = () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", departure);
      window.removeEventListener("pageshow", resumed);
    };
  }

  record(record: FlowRecord) {
    if (record.journey && this.user) return;
    const current = this.volatile.get(record.entry);
    if (!newer(record, current)) return;
    this.volatile.set(record.entry, record);
    if (!record.journey) document.cookie = "wisnip-flow-local=1; Path=/; Max-Age=31536000; SameSite=Lax";
    void this.initialize().then(owner => transaction("readwrite", async (records, identity) => {
      if (!this.user && await result(identity.get("guest")) !== owner) return;
      const existing: StoredRecord | undefined = await result(records.get([owner, record.entry]));
      if (existing && !newer(record, existing)) return existing;
      const row = { ...record, owner, pending: !!this.user };
      await result(records.put(row));
      return row;
    })).then(row => {
      if (row?.pending) {
        const known = this.pending.get(row.entry);
        if (newer(row, known)) this.pending.set(row.entry, row);
      }
    }).catch(() => {});
  }

  async journeyPosition(entry: string, revision: string) {
    if (this.user) return;
    try {
      const owner = await this.initialize();
      const row = await transaction("readonly", async (records, identity) => {
        if (await result(identity.get("guest")) !== owner) return;
        return this.volatile.get(entry) ?? await result<StoredRecord | undefined>(records.get([owner, entry]));
      });
      if (row?.journey && row.revision === revision && Number.isFinite(row.seconds)) return row;
    } catch { /* Session storage remains available as a fallback. */ }
  }

  async records(): Promise<FlowRecord[]> {
    let rows: FlowRecord[] = [];
    try {
      const owner = await this.initialize();
      rows = await transaction("readonly", async (records, identity) => {
        if (!this.user && await result(identity.get("guest")) !== owner) {
          this.volatile.clear();
          return [];
        }
        return (await readOwner(records, owner)).filter(row => !this.user || row.pending);
      });
    } catch { /* Discovery can still use in-memory and server state. */ }
    const known = new Map(rows.map(row => [row.entry, row]));
    for (const row of this.volatile.values()) {
      const current = known.get(row.entry);
      if (newer(row, current)) known.set(row.entry, row);
    }
    return [...known.values()];
  }

  async hints(): Promise<DiscoveryHints> {
    const hints: DiscoveryHints = { viewed: [], completed: [] };
    for (const record of await this.records()) {
      if (record.journey) continue;
      const bucket = record.completed ? hints.completed : hints.viewed;
      if (bucket.length < discoveryHintLimit) bucket.push(record.entry);
    }
    return hints;
  }

  private recover() {
    if (!this.user || !this.recovery || retriedOwners.has(this.user) || document.visibilityState !== "visible") return;
    retriedOwners.add(this.user);
    void this.retry(this.recovery).catch(() => {});
  }

  private async retry(rows: StoredRecord[]) {
    const size = rows[0]?.journey ? 300 : historyBatchSize;
    for (let start = 0; start < rows.length && document.visibilityState === "visible"; start += size) {
      if (!await this.send(rows.slice(start, start + size), false)) break;
    }
  }

  private async send(rows: StoredRecord[], keepalive: boolean): Promise<boolean> {
    // A cold-start retry may overlap a departure. Both carry idempotent snapshots.
    if (!this.user || !rows.length) return false;
    const journey = !!rows[0].journey;
    if (rows.some(row => !!row.journey !== journey)) {
      return await this.send(rows.filter(row => row.journey), keepalive)
        && await this.send(rows.filter(row => !row.journey), keepalive);
    }
    const response = await fetch("/flow-history", {
      method: "POST", keepalive, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner: this.user, journey, records: rows.map(({ entry, revision, seconds, completed }) =>
        ({ entry, revision, seconds, completed })) }),
    });
    if (!response.ok) return false;
    const accepted = new Set<string>(await response.json());
    await transaction("readwrite", async records => {
      for (const sent of rows) {
        if (!accepted.has(sent.entry)) continue;
        const row: StoredRecord | undefined = await result(records.get([sent.owner, sent.entry]));
        if (row?.pending && sameWrite(row, sent)) await result(records.put({ ...row, pending: false }));
      }
    });
    for (const sent of rows) {
      const current = this.pending.get(sent.entry);
      if (accepted.has(sent.entry) && current && sameWrite(current, sent)) this.pending.delete(sent.entry);
    }
    return true;
  }
}
