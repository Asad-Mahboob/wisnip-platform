// Notification lifecycle at the database boundary. Applies every migration to PGlite over the
// Supabase emulation (plus a minimal `realtime` schema) and exercises generation, grouping,
// idempotency, throttling, preferences, broadcasts, pagination and cross-member isolation as the
// `authenticated` role with RLS enforced.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const users = {
  admin: "00000000-0000-4000-8000-00000000000a",
  ana: "00000000-0000-4000-8000-0000000000a1",
  ben: "00000000-0000-4000-8000-0000000000b1",
  cy: "00000000-0000-4000-8000-0000000000c1",
  dee: "00000000-0000-4000-8000-0000000000d1",
};
type User = keyof typeof users;
let db: PGlite;

async function as<T>(user: User | null, run: (q: PGlite["query"]) => Promise<T>, claims: object = {}): Promise<T> {
  await db.exec("begin");
  try {
    if (user) {
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [users[user]]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: users[user], ...claims })]);
      await db.exec("set local role authenticated");
    }
    const result = await run(db.query.bind(db) as PGlite["query"]);
    await db.exec("commit");
    return result;
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
}
const rows = async <T>(user: User | null, sql: string, params: unknown[] = []) =>
  (await as(user, q => q<T>(sql, params))).rows;
const one = async <T>(user: User | null, sql: string, params: unknown[] = []) => (await rows<T>(user, sql, params))[0];

type Item = { id: string; source: string; kind: string; at: string; read: boolean; actor: string | null;
  actor_count: number; subject: string | null; title: string | null; excerpt: string; href: string };
const feed = (user: User, before: Item | null = null, limit = 20) =>
  rows<Item>(user, "select * from public.wisnip_notification_feed($1, $2, $3)", [before?.at ?? null, before?.id ?? null, limit]);
const unread = async (user: User) => (await one<{ n: number }>(user, "select public.wisnip_notification_unread() n")).n;
const post = async (user: User, body: string, parent: string | null = null) =>
  (await one<{ id: string }>(user, "insert into public.wisnip_posts(body, parent_id) values ($1, $2) returning id", [body, parent])).id;
const like = (user: User, target: string) => as(user, q => q("insert into public.wisnip_reactions(target, action) values ($1, 'like')", [target]));
const unlike = (user: User, target: string) =>
  as(user, q => q("delete from public.wisnip_reactions where target = $1 and action = 'like' and user_id = $2", [target, users[user]]));
const signals = async () => (await db.query<{ topic: string }>("select topic from realtime.messages order by id")).rows.map(row => row.topic);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync("tests/fixtures/supabase-base-schema.sql", "utf8"));
  // Minimal Supabase Realtime surface: broadcast-from-database and topic authorization.
  await db.exec(`
    create schema realtime;
    create table realtime.messages (id bigint generated always as identity primary key, topic text not null,
      extension text not null default 'broadcast', event text, payload jsonb, private boolean);
    alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
      language sql security definer as $$ insert into realtime.messages(topic, event, payload, private) values (topic, event, payload, private) $$;
    grant usage on schema realtime to authenticated;
    grant select on realtime.messages to authenticated;
    grant execute on function realtime.topic() to authenticated;
  `);
  for (const file of readdirSync("supabase/migrations").sort())
    await db.exec(readFileSync(join("supabase/migrations", file), "utf8"));
  for (const [name, id] of Object.entries(users))
    await db.query("insert into auth.users(id, email, created_at) values ($1, $2, now() - interval '30 days')", [id, name + "@example.test"]);
  await db.query("insert into public.admin_roles(user_id, role) values ($1, 'super_admin')", [users.admin]);
}, 60_000);

beforeEach(async () => {
  await db.exec(`delete from public.wisnip_reactions; delete from public.wisnip_posts; delete from public.wisnip_notification_events;
    delete from public.wisnip_broadcasts; delete from public.wisnip_notification_state; delete from public.wisnip_profiles;
    delete from realtime.messages;`);
});

describe("reply notifications", () => {
  it("notifies the parent author, groups unread replies and never notifies self", async () => {
    const snip = await post("ana", "Why is the sky blue?");
    await post("ana", "Answering myself", snip);
    expect(await unread("ana")).toBe(0);

    await post("ben", "Rayleigh scattering", snip);
    await post("cy", "Shorter wavelengths scatter more", snip);
    await post("ben", "And sunsets are red", snip);
    const items = await feed("ana");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: "personal", kind: "reply", read: false, actor_count: 2, subject: "snip",
      excerpt: "And sunsets are red", href: "/clusters/" + snip });
    expect(items[0].actor).toBe("A Wisnip member");
    expect(await unread("ana")).toBe(1);
    expect(await unread("ben")).toBe(0);
    expect(await signals()).toEqual(Array(3).fill("notifications:" + users.ana));
  });

  it("starts a new notification after the group is read and labels replies to responses", async () => {
    const snip = await post("ana", "Question");
    const response = await post("ben", "Answer", snip);
    const [first] = await feed("ana");
    await as("ana", q => q("select public.wisnip_mark_notifications_read($1)", [[first.id]]));
    expect(await unread("ana")).toBe(0);
    await post("cy", "Follow-up", snip);
    const items = await feed("ana");
    expect(items.map(item => item.read)).toEqual([false, true]);
    await post("ana", "Thanks!", response);
    expect((await feed("ben"))[0]).toMatchObject({ kind: "reply", subject: "response", excerpt: "Thanks!" });
  });

  it("withdraws notifications for deleted or hidden replies and keeps the newest remaining one", async () => {
    const snip = await post("ana", "Question");
    const first = await post("ben", "First answer", snip);
    const second = await post("cy", "Second answer", snip);
    expect((await feed("ana"))[0].excerpt).toBe("Second answer");
    await db.query("delete from public.wisnip_posts where id = $1", [second]);
    expect((await feed("ana"))[0].excerpt).toBe("First answer");
    await as("admin", q => q("select public.admin_moderate_post($1, true, 'spam')", [first]));
    expect(await feed("ana")).toHaveLength(0);
    expect(await unread("ana")).toBe(0);
  });

  it("removes notifications when the recipient's own post is deleted", async () => {
    const snip = await post("ana", "Question");
    await post("ben", "Answer", snip);
    await like("cy", snip);
    expect(await feed("ana")).toHaveLength(2);
    await db.query("delete from public.wisnip_posts where id = $1", [snip]);
    expect(await feed("ana")).toHaveLength(0);
  });
});

describe("like notifications", () => {
  it("groups distinct likers, ignores self-likes and content likes, and is idempotent", async () => {
    const snip = await post("ana", "A thought");
    await like("ana", snip);
    await like("ben", snip);
    await like("cy", snip);
    const [item] = await feed("ana");
    expect(item).toMatchObject({ kind: "like", actor_count: 2, excerpt: "A thought" });
    // Like → unlike → like does not notify again.
    await unlike("cy", snip);
    await like("cy", snip);
    expect((await feed("ana"))[0]).toMatchObject({ id: item.id, actor_count: 2 });
    await expect(rows("ana", "select 1 from public.wisnip_notification_events")).rejects.toThrow(/permission denied/); // ledger is internal
  });

  it("removes an unread like notification that only the withdrawn like caused", async () => {
    const snip = await post("ana", "A thought");
    await like("ben", snip);
    expect(await unread("ana")).toBe(1);
    await unlike("ben", snip);
    expect(await unread("ana")).toBe(0);
    // The withdrawn event stays in the ledger, so liking again does not re-notify.
    await like("ben", snip);
    expect(await unread("ana")).toBe(0);
  });

  it("throttles a member flooding another member", async () => {
    const snips = [];
    for (let i = 0; i < 35; i++) snips.push(await post("ana", "Snip " + i));
    for (const snip of snips) await like("ben", snip);
    expect(await unread("ana")).toBe(30);
  });
});

describe("preferences", () => {
  it("skips muted categories at generation and hides them at read time", async () => {
    const snip = await post("ana", "Question");
    await as("ana", q => q("select public.wisnip_update_preferences($1)", [{ notifyReactions: false }]));
    await like("ben", snip);
    expect(await unread("ana")).toBe(0);
    await post("ben", "Answer", snip);
    expect(await unread("ana")).toBe(1);
    await as("ana", q => q("select public.wisnip_update_preferences($1)", [{ notifyReplies: false }]));
    expect(await unread("ana")).toBe(0);
    expect(await feed("ana")).toHaveLength(0);
    await as("ana", q => q("select public.wisnip_update_preferences($1)", [{ notifyReplies: true, bogus: true, notifyReleases: "no" }]));
    expect(await unread("ana")).toBe(1);
    const settings = await one<{ settings: Record<string, unknown> }>("ana", "select settings from public.wisnip_profiles");
    expect(settings.settings).toEqual({ notifyReactions: false, notifyReplies: true });
  });
});

describe("broadcasts", () => {
  const publishJourney = async (slug: string, metadata: object) => {
    const entry = await one<{ id: string; version: number }>("admin",
      "insert into public.catalogue_entries(kind, slug, draft) values ('journey', $1, $2) returning id, version", [slug, metadata]);
    await as("admin", q => q("select public.catalogue_publish($1, $2, '{\"catalogue\":[],\"productions\":[],\"resources\":[]}')", [entry.id, entry.version]));
    return entry.id;
  };

  it("announces a Journey once, with a shared row and per-member read state", async () => {
    const journey = await publishJourney("light", { title: "Light", description: "How light works" });
    const version = (await one<{ version: number }>("admin", "select version from public.catalogue_entries where id = $1", [journey])).version;
    await as("admin", q => q("select public.catalogue_publish($1, $2, '{\"catalogue\":[],\"productions\":[],\"resources\":[]}')", [journey, version]));
    expect((await db.query("select * from public.wisnip_broadcasts")).rows).toHaveLength(1);
    expect(await signals()).toEqual(["notifications:all"]);
    for (const user of ["ana", "ben"] as const)
      expect(await feed(user)).toEqual([expect.objectContaining({ source: "broadcast", kind: "journey", title: "Light",
        excerpt: "How light works", href: "/journeys/light", read: false })]);
    const [item] = await feed("ana");
    await as("ana", q => q("select public.wisnip_mark_notifications_read($1)", [[item.id]]));
    expect(await unread("ana")).toBe(0);
    expect(await unread("ben")).toBe(1);
    // Unpublishing hides it; muting releases hides it.
    await db.query("update public.catalogue_entries set archived_at = now() where id = $1", [journey]);
    expect(await unread("ben")).toBe(0);
    await db.query("update public.catalogue_entries set archived_at = null where id = $1", [journey]);
    await as("ben", q => q("select public.wisnip_update_preferences($1)", [{ notifyReleases: false }]));
    expect(await feed("ben")).toHaveLength(0);
  });

  it("does not announce hidden Journeys and defers scheduled releases", async () => {
    await publishJourney("hidden", { title: "Hidden", visible: false });
    await publishJourney("later", { title: "Later", releaseAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await db.query("select kind from public.wisnip_broadcasts")).rows).toHaveLength(1);
    expect(await feed("ana")).toHaveLength(0);
  });

  it("lets content publishers announce, audits it, and rejects members and unsafe links", async () => {
    await expect(as("ana", q => q("select public.admin_publish_broadcast('announcement', 'Hi', '')"))).rejects.toThrow(/permission/);
    await expect(as("admin", q => q("select public.admin_publish_broadcast('announcement', 'Hi', '', '//evil.test')"))).rejects.toThrow(/check/);
    await expect(as("admin", q => q("select public.admin_publish_broadcast('announcement', 'Hi', '', 'https://evil.test')"))).rejects.toThrow(/check/);
    const created = await one<{ id: string }>("admin", "select public.admin_publish_broadcast('announcement', 'Welcome to Wisnip', 'We are live.', '/journeys') id");
    expect(await feed("ana")).toEqual([expect.objectContaining({ kind: "announcement", title: "Welcome to Wisnip", href: "/journeys" })]);
    const audit = await rows<{ action: string }>("admin", "select action from public.wisnip_audit_log where target_id = $1", [created.id]);
    expect(audit).toEqual([{ action: "notification.broadcast" }]);
    await as("admin", q => q("select public.admin_withdraw_broadcast($1)", [created.id]));
    expect(await feed("ana")).toHaveLength(0);
    await expect(as("ana", q => q("insert into public.wisnip_broadcasts(kind, group_key, title) values ('announcement', 'x', 'Spoof')")))
      .rejects.toThrow(/permission denied/);
  });

  it("does not show broadcasts from long before a member joined", async () => {
    await one("admin", "select public.admin_publish_broadcast('release', 'Old news', '')");
    await db.query("update auth.users set created_at = now() + interval '20 days' where id = $1", [users.dee]);
    expect(await feed("dee")).toHaveLength(0);
    expect(await feed("ana")).toHaveLength(1);
    await db.query("update auth.users set created_at = now() - interval '30 days' where id = $1", [users.dee]);
  });
});

describe("feed, read state and isolation", () => {
  it("paginates personal and shared items together with a stable keyset cursor", async () => {
    for (let i = 0; i < 7; i++) {
      const snip = await post("ana", "Snip " + i);
      await like("ben", snip);
    }
    await one("admin", "select public.admin_publish_broadcast('announcement', 'News', '')");
    const seen: string[] = [];
    let cursor: Item | null = null;
    for (;;) {
      const page: Item[] = await feed("ana", cursor, 3);
      if (!page.length) break;
      seen.push(...page.map(item => item.id));
      cursor = page.at(-1)!;
    }
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
    const all = await feed("ana", null, 50);
    expect(all.map(item => item.id)).toEqual(seen);
  });

  it("marks everything read with a watermark instead of per-broadcast rows", async () => {
    const snip = await post("ana", "Q");
    await post("ben", "A", snip);
    await one("admin", "select public.admin_publish_broadcast('announcement', 'One', '')");
    await one("admin", "select public.admin_publish_broadcast('release', 'Two', '')");
    expect(await unread("ana")).toBe(3);
    await as("ana", q => q("select public.wisnip_mark_all_notifications_read()"));
    expect(await unread("ana")).toBe(0);
    expect((await feed("ana")).every(item => item.read)).toBe(true);
    expect((await db.query("select * from public.wisnip_broadcast_reads")).rows).toHaveLength(0);
    expect(await unread("ben")).toBe(2);
  });

  it("isolates members: no direct access, no cross-member marking, no anonymous access", async () => {
    const snip = await post("ana", "Q");
    await post("ben", "A", snip);
    const [item] = await feed("ana");
    expect(await rows("cy", "select * from public.wisnip_notifications")).toHaveLength(0);
    expect(await rows("ana", "select * from public.wisnip_notifications")).toHaveLength(1);
    expect((await one<{ n: number }>("cy", "select public.wisnip_mark_notifications_read($1) n", [[item.id]])).n).toBe(0);
    await as("cy", q => q("select public.wisnip_mark_all_notifications_read()"));
    expect(await unread("ana")).toBe(1);
    await expect(as("ana", q => q("update public.wisnip_notifications set read_at = now()"))).rejects.toThrow(/permission denied/);
    await expect(as("ana", q => q("delete from public.wisnip_notifications"))).rejects.toThrow(/permission denied/);
    await expect(as("ana", q => q("insert into public.wisnip_notifications(recipient_id, kind, group_key, subject_id) values ($1, 'like', 'x', $2)",
      [users.ben, snip]))).rejects.toThrow(/permission denied/);
    await expect(as(null, async q => { await q("set local role anon"); await q("select public.wisnip_notification_unread()"); }))
      .rejects.toThrow(/permission denied/);
    // Anonymous Supabase sessions are treated as signed out.
    const anonymous = await as("ana", q => q<{ n: number }>("select public.wisnip_notification_unread() n"), { is_anonymous: true });
    expect(anonymous.rows[0].n).toBe(0);
    await expect(as("ana", q => q("select wisnip_internal.notify($1, $2, 'like', $3, null, 'x')", [users.ben, users.ana, snip])))
      .rejects.toThrow(/permission denied/);
  });

  it("authorizes realtime topics per member", async () => {
    await db.query("insert into realtime.messages(topic) values ($1), ($2), ('notifications:all')",
      ["notifications:" + users.ana, "notifications:" + users.ben]);
    const visible = (user: User, topic: string) => as(user, async q => {
      await q("select set_config('realtime.topic', $1, true)", [topic]);
      return (await q("select 1 from realtime.messages where topic = $1", [topic])).rows.length;
    });
    expect(await visible("ana", "notifications:" + users.ana)).toBe(1);
    expect(await visible("ana", "notifications:" + users.ben)).toBe(0);
    expect(await visible("ana", "notifications:all")).toBe(1);
  });
});
