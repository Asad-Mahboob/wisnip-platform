// LangGraph checkpoint saver backed by an AiStore. It keeps only the most recent checkpoints of
// each thread (default two: the latest and its parent), which is sufficient to resume after an
// interruption, worker loss or approval, and bounds storage regardless of graph length.
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver, WRITES_IDX_MAP, type ChannelVersions, type Checkpoint, type CheckpointListOptions,
  type CheckpointMetadata, type CheckpointTuple, type PendingWrite, copyCheckpoint, getCheckpointId,
} from "@langchain/langgraph-checkpoint";
import type { AiStore, CheckpointRow, CheckpointWriteRow } from "./store";

const encode = ([type, bytes]: [string, Uint8Array]): { value: string; encoding: "json" | "base64" } =>
  type === "json" ? { value: new TextDecoder().decode(bytes), encoding: "json" }
    : { value: type + ":" + Buffer.from(bytes).toString("base64"), encoding: "base64" };

function decode(value: string, encoding: "json" | "base64"): [string, Uint8Array | string] {
  if (encoding === "json") return ["json", value];
  const separator = value.indexOf(":");
  return [value.slice(0, separator), new Uint8Array(Buffer.from(value.slice(separator + 1), "base64"))];
}

export class StoreCheckpointSaver extends BaseCheckpointSaver {
  constructor(private store: AiStore, private keep = 2) { super(); }

  private async tuple(row: CheckpointRow): Promise<CheckpointTuple> {
    const checkpoint = await this.serde.loadsTyped(...decode(row.checkpoint, row.encoding)) as Checkpoint;
    const metadata = await this.serde.loadsTyped("json", row.metadata) as CheckpointMetadata;
    const writes = await this.store.getWrites(row.threadId, row.ns, row.checkpointId);
    writes.sort((a, b) => a.taskPath.localeCompare(b.taskPath) || a.taskId.localeCompare(b.taskId) || a.idx - b.idx);
    const pendingWrites = await Promise.all(writes.map(async (w) =>
      [w.taskId, w.channel, await this.serde.loadsTyped(...decode(w.value, w.encoding))] as [string, string, unknown]));
    return {
      config: { configurable: { thread_id: row.threadId, checkpoint_ns: row.ns, checkpoint_id: row.checkpointId } },
      checkpoint, metadata, pendingWrites,
      ...(row.parentId ? { parentConfig: { configurable: { thread_id: row.threadId, checkpoint_ns: row.ns, checkpoint_id: row.parentId } } } : {}),
    };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return undefined;
    const row = await this.store.getCheckpoint(threadId, (config.configurable?.checkpoint_ns as string) ?? "", getCheckpointId(config) || undefined);
    return row ? this.tuple(row) : undefined;
  }

  async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return;
    const rows = await this.store.listCheckpoints(threadId, config.configurable?.checkpoint_ns as string | undefined,
      options?.limit ?? 10, options?.before?.configurable?.checkpoint_id as string | undefined);
    for (const row of rows) {
      const tuple = await this.tuple(row);
      if (options?.filter && !Object.entries(options.filter).every(([key, value]) => (tuple.metadata as Record<string, unknown>)?.[key] === value)) continue;
      yield tuple;
    }
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata, _versions: ChannelVersions): Promise<RunnableConfig> {
    const threadId = config.configurable?.thread_id as string;
    const ns = (config.configurable?.checkpoint_ns as string) ?? "";
    const serialized = encode(await this.serde.dumpsTyped(copyCheckpoint(checkpoint)));
    const meta = encode(await this.serde.dumpsTyped(metadata));
    await this.store.putCheckpoint({
      threadId, ns, checkpointId: checkpoint.id, parentId: (config.configurable?.checkpoint_id as string) ?? null,
      checkpoint: serialized.value, encoding: serialized.encoding, metadata: meta.value,
    }, this.keep);
    return { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath = ""): Promise<void> {
    const threadId = config.configurable?.thread_id as string;
    const ns = (config.configurable?.checkpoint_ns as string) ?? "";
    const checkpointId = config.configurable?.checkpoint_id as string;
    const rows: CheckpointWriteRow[] = await Promise.all(writes.map(async ([channel, value], index) => {
      const encoded = encode(await this.serde.dumpsTyped(value));
      return { threadId, ns, checkpointId, taskId, taskPath, idx: WRITES_IDX_MAP[channel] ?? index, channel,
        value: encoded.value, encoding: encoded.encoding };
    }));
    if (rows.length) await this.store.putWrites(rows);
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.store.deleteThread(threadId);
  }
}
