// Applies every migration to an in-process PostgreSQL (PGlite) over a minimal emulation of the
// Supabase platform and the pre-existing Wisnip base schema, then exercises the security and
// lifecycle guarantees as the `authenticated` role with RLS enforced.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const users = {
  admin: "00000000-0000-4000-8000-00000000000a",
  second: "00000000-0000-4000-8000-00000000000b",
  creator: "00000000-0000-4000-8000-00000000000c",
  outsider: "00000000-0000-4000-8000-00000000000d",
};
let db: PGlite;

async function as<T>(user: keyof typeof users | null, run: (q: PGlite["query"]) => Promise<T>, claims: object = {}): Promise<T> {
  await db.exec("begin");
  try {
    if (user) {
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [users[user]]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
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
const one = async <T>(user: keyof typeof users | null, sql: string, params: unknown[] = []) =>
  (await as(user, q => q<T>(sql, params))).rows[0];
const production = (id: string, title = "Atoms") => ({
  format: "wisnip-production", version: 1, id, title, description: "", resources: [], properties: {},
  settings: { width: 1920, height: 1080, fps: 30, mode: "timeline" },
  scenes: [{ id: "s1", name: "Scene", durationInFrames: 300, visuals: [], audio: [], subtitles: [], properties: {} }],
});

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync("tests/fixtures/supabase-base-schema.sql", "utf8"));
  for (const file of readdirSync("supabase/migrations").sort())
    await db.exec(readFileSync(join("supabase/migrations", file), "utf8"));
  for (const [name, id] of Object.entries(users))
    await db.query("insert into auth.users(id, email) values ($1, $2)", [id, name + "@example.test"]);
  await db.query("insert into public.admin_roles(user_id, role) values ($1, 'super_admin')", [users.admin]);
  await db.query("insert into public.wisnip_team_roles(user_id, role, granted_by) values ($1, 'creator', $2)", [users.creator, users.admin]);
}, 60_000);

describe("consolidated member policies", () => {
  it("preserves profile, post, reaction and follow writes for eligible owners only", async () => {
    const member = "outsider";
    const own = users[member];
    const target = users.second;
    const guest = { is_anonymous: true };
    const post = await one<{ id: string }>(member, "insert into public.wisnip_posts(body) values ('Fixture post') returning id");
    await expect(as(member, q => q("insert into public.wisnip_posts(body) values ('Guest post')"), guest)).rejects.toThrow(/row-level security/);
    await expect(as(member, q => q("insert into public.wisnip_profiles(user_id) values ($1)", [target]))).rejects.toThrow(/row-level security/);
    await expect(as(member, q => q("insert into public.wisnip_profiles(user_id) values ($1)", [own]), guest)).rejects.toThrow(/row-level security/);
    await as(member, q => q("insert into public.wisnip_profiles(user_id) values ($1)", [own]));
    await expect(as(member, q => q("insert into public.wisnip_reactions(target,action) values ($1,'like')", [post.id]), guest)).rejects.toThrow(/row-level security/);
    await as(member, q => q("insert into public.wisnip_reactions(target,action) values ($1,'like')", [post.id]));
    await expect(as(member, q => q("insert into public.wisnip_follows(author_id) values ($1)", [target]), guest)).rejects.toThrow(/row-level security/);
    await as(member, q => q("insert into public.wisnip_follows(author_id) values ($1)", [target]));
  });
});

describe("AI access is exclusive to super administrators", () => {
  it("grants AI capabilities only to super administrators, even with explicit grants", async () => {
    await as("admin", q => q("select public.admin_set_capability($1, 'ai.use', true)", [users.creator]));
    await as("admin", q => q("select public.admin_set_capability($1, 'content.publish', true)", [users.creator]));
    expect((await one<{ ok: boolean }>("admin", "select public.wisnip_has_capability('ai.use') ok")).ok).toBe(true);
    expect((await one<{ ok: boolean }>("creator", "select public.wisnip_has_capability('ai.use') ok")).ok).toBe(false);
    expect((await one<{ ok: boolean }>("creator", "select public.wisnip_has_capability('content.publish') ok")).ok).toBe(true);
    expect((await one<{ ok: boolean }>("outsider", "select public.wisnip_has_capability('ai.use') ok")).ok).toBe(false);
  });

  it("denies AI tables to everyone else at the database boundary", async () => {
    await expect(as("creator", q => q("insert into public.ai_conversations(title) values ('x')"))).rejects.toThrow(/row-level security/);
    await expect(as("outsider", q => q("insert into public.ai_jobs(kind) values ('assistant')"))).rejects.toThrow(/row-level security/);
    await expect(as(null, async q => { await q("set local role anon"); await q("select * from public.ai_providers"); }))
      .rejects.toThrow(/permission denied/);
    const job = await one<{ id: string }>("admin", "insert into public.ai_jobs(kind, mode) values ('production', 'agent') returning id");
    expect((await as("creator", q => q("select * from public.ai_jobs"))).rows).toHaveLength(0);
    expect((await as("creator", q => q("select * from public.ai_job_events where job_id = $1", [job.id]))).rows).toHaveLength(0);
    await expect(as("creator", q => q("insert into public.ai_job_events(job_id, type) values ($1, 'x')", [job.id]))).rejects.toThrow(/row-level security/);
    expect((await as("admin", q => q("select * from public.ai_providers"))).rows).toHaveLength(1);
  });

  it("isolates jobs between super administrators and keeps job identity immutable", async () => {
    await as("admin", q => q("select public.admin_set_super_admin($1, true, 'second@example.test')", [users.second]));
    const job = await one<{ id: string }>("admin", "insert into public.ai_jobs(kind) values ('assistant') returning id");
    expect((await as("second", q => q("select * from public.ai_jobs where id = $1", [job.id]))).rows).toHaveLength(0);
    await expect(as("admin", q => q("update public.ai_jobs set input = '{\"x\":1}' where id = $1", [job.id]))).rejects.toThrow(/immutable/);
    await as("admin", q => q("update public.ai_jobs set status = 'cancelled' where id = $1", [job.id]));
    await expect(as("admin", q => q("update public.ai_jobs set status = 'running' where id = $1", [job.id]))).rejects.toThrow(/finished/);
  });

  it("leases a job to one worker at a time and recovers expired leases", async () => {
    const job = await one<{ id: string }>("admin", "insert into public.ai_jobs(kind) values ('production') returning id");
    const first = await one<{ status: string; attempts: number }>("admin", "select * from public.ai_claim_job($1, 'w1', 60)", [job.id]);
    expect(first).toMatchObject({ status: "running", attempts: 1 });
    const contested = await one<{ id: string | null }>("admin", "select (public.ai_claim_job($1, 'w2', 60)).id", [job.id]);
    expect(contested.id).toBeNull();
    await db.query("update public.ai_jobs set lease_expires_at = now() - interval '1 second' where id = $1", [job.id]);
    expect((await one<{ n: number }>("admin", "select public.ai_recover_jobs() n")).n).toBe(1);
    const resumed = await one<{ status: string; attempts: number; lease_owner: string }>("admin", "select * from public.ai_claim_job($1, 'w2', 60)", [job.id]);
    expect(resumed).toMatchObject({ status: "running", attempts: 2, lease_owner: "w2" });
  });
});

describe("administrative authority", () => {
  it("protects the last super administrator and requires typed confirmation", async () => {
    await expect(as("admin", q => q("select public.admin_set_super_admin($1, false, 'wrong')", [users.second]))).rejects.toThrow(/confirm/);
    await as("admin", q => q("select public.admin_set_super_admin($1, false, 'second@example.test')", [users.second]));
    await expect(as("admin", q => q("select public.admin_set_super_admin($1, false, 'admin@example.test')", [users.admin]))).rejects.toThrow(/last super administrator/);
    await expect(db.query("delete from public.admin_roles where user_id = $1", [users.admin])).rejects.toThrow(/last super administrator/);
    await expect(as("creator", q => q("select public.admin_set_super_admin($1, true, 'creator@example.test')", [users.creator]))).rejects.toThrow(/forbidden/);
  });

  it("records audit entries with the caller as actor and hides them from non-administrators", async () => {
    const rows = (await as("admin", q => q<{ action: string; actor_id: string }>(
      "select action, actor_id from public.wisnip_audit_log where action in ('admin.grant', 'admin.revoke', 'capability.grant') order by id"))).rows;
    expect(rows.map(row => row.action)).toEqual(["capability.grant", "capability.grant", "admin.grant", "admin.revoke"]);
    expect(rows.every(row => row.actor_id === users.admin)).toBe(true);
    expect((await as("creator", q => q("select * from public.wisnip_audit_log"))).rows).toHaveLength(0);
    await expect(as("admin", q => q("delete from public.wisnip_audit_log"))).rejects.toThrow(/permission denied/);
    await expect(as("outsider", q => q("select public.wisnip_record_audit('x.y', 't', null, '')"))).rejects.toThrow(/forbidden/);
  });

  it("validates configuration keys and exposes only maintenance status publicly", async () => {
    await as("admin", q => q("select public.admin_set_config('maintenance', '{\"enabled\": true, \"message\": \"Back soon\"}')"));
    await expect(as("admin", q => q("select public.admin_set_config('secrets', '{}')"))).rejects.toThrow(/Unknown/);
    await expect(as("creator", q => q("select public.admin_set_config('flags', '{}')"))).rejects.toThrow(/forbidden/);
    const status = await as(null, async q => {
      await q("set local role anon");
      return (await q<{ s: unknown }>("select public.public_platform_status() s")).rows[0].s;
    });
    expect(status).toEqual({ maintenance: true, message: "Back soon" });
    await expect(as(null, async q => { await q("set local role anon"); await q("select * from public.wisnip_platform_config"); }))
      .rejects.toThrow(/permission denied/);
    await as("admin", q => q("select public.admin_set_config('maintenance', '{\"enabled\": false, \"message\": \"\"}')"));
  });
});

describe("revision lifecycle", () => {
  const id = "10000000-0000-4000-8000-000000000001";
  type Saved = { r: { version: number; revision: string | null; deduplicated: boolean; unchanged: boolean } };

  it("does not create a revision for identical content and does not rewrite identical drafts", async () => {
    const created = (await one<Saved>("admin", "select public.studio_save_v2($1, 0, 'First') r", [production(id)])).r;
    expect(created).toMatchObject({ version: 1, deduplicated: false });
    const again = (await one<Saved>("admin", "select public.studio_save_v2($1, 1, 'Same') r", [production(id)])).r;
    expect(again).toMatchObject({ version: 1, revision: created.revision, deduplicated: true, unchanged: true });
    const draft = (await one<Saved>("admin", "select public.studio_save_v2($1, 1, null) r", [production(id)])).r;
    expect(draft).toMatchObject({ version: 1, unchanged: true, revision: null });
    const changed = (await one<Saved>("admin", "select public.studio_save_v2($1, 1, 'Changed', 'checkpoint') r", [production(id, "Molecules")])).r;
    expect(changed).toMatchObject({ version: 2, deduplicated: false });
    expect(changed.revision).not.toBe(created.revision);
    const count = await one<{ n: number }>("admin", "select count(*)::int n from public.production_revisions where production_id = $1", [id]);
    expect(count.n).toBe(2);
    await expect(as("admin", q => q("select public.studio_save_v2($1, 1, null)", [production(id)]))).rejects.toThrow(/conflict/);
    await expect(as("outsider", q => q("select public.studio_save_v2($1, 2, 'x')", [production(id, "Hijack")]))).rejects.toThrow(/forbidden|conflict/);
  });

  it("autosaves into one overwritten row without creating revisions", async () => {
    const before = await one<{ n: number }>("admin", "select count(*)::int n from public.production_revisions");
    const first = await one<{ r: { saved: boolean } }>("admin", "select public.studio_autosave($1, $2, 2) r", [id, production(id, "Draft")]);
    const second = await one<{ r: { saved: boolean } }>("admin", "select public.studio_autosave($1, $2, 2) r", [id, production(id, "Draft")]);
    expect([first.r.saved, second.r.saved]).toEqual([true, false]);
    await as("admin", q => q("select public.studio_autosave($1, $2, 2)", [id, production(id, "Draft 2")]));
    expect((await one<{ n: number }>("admin", "select count(*)::int n from public.studio_autosaves")).n).toBe(1);
    expect((await one<{ n: number }>("admin", "select count(*)::int n from public.production_revisions")).n).toBe(before.n);
    await expect(as("outsider", q => q("select public.studio_autosave($1, $2, 2)", [id, production(id)]))).rejects.toThrow(/forbidden/);
  });

  it("reuses identical resource revisions and byte-identical production assets", async () => {
    const resource = { format: "wisnip-resource", version: 1, id: "20000000-0000-4000-8000-000000000001",
      revisionId: "20000000-0000-4000-8000-0000000000a1", name: "Prerendered scene", kind: "object", target: "visual",
      source: { type: "asset", bucket: "wisnip-stage8-media", path: "a.mp4", mimeType: "video/mp4", byteSize: 10, checksum: "abc" },
      parameters: [], dependencies: [], tags: [], metadata: { assetScope: "production" }, createdAt: "2026-12-09T00:00:00Z" };
    const saved = await one<{ r: { deduplicated: boolean } }>("admin", "select public.studio_save_resource_v2($1, true) r", [resource]);
    expect(saved.r.deduplicated).toBe(false);
    const same = { ...resource, revisionId: "20000000-0000-4000-8000-0000000000a2", createdAt: "2026-12-10T00:00:00Z" };
    const revision = await one<{ r: { revisionId: string; deduplicated: boolean } }>("admin", "select public.studio_save_resource_v2($1, false) r", [same]);
    expect(revision.r).toMatchObject({ revisionId: resource.revisionId, deduplicated: true });
    const copy = { ...resource, id: "20000000-0000-4000-8000-000000000002", revisionId: "20000000-0000-4000-8000-0000000000b1" };
    const reused = await one<{ r: { resourceId: string; deduplicated: boolean } }>("admin", "select public.studio_save_resource_v2($1, true) r", [copy]);
    expect(reused.r).toMatchObject({ resourceId: resource.id, deduplicated: true });
    expect((await one<{ n: number }>("admin", "select count(*)::int n from public.resource_revisions")).n).toBe(1);
  });
});

describe("dependency-aware cleanup", () => {
  const id = "10000000-0000-4000-8000-000000000002";
  it("previews, protects published and reviewed revisions, and refuses stale previews", async () => {
    await as("admin", q => q("select public.studio_save_v2($1, 0, null)", [production(id, "Cleanup")]));
    const snapshot = production(id, "Cleanup");
    const insert = (label: string, at: string) => db.query<{ id: string }>(
      "insert into public.production_revisions(production_id, version, label, snapshot, created_by, created_at) values ($1, 1, $2, $3, $4, $5) returning id",
      [id, label, snapshot, users.admin, at]);
    const original = (await insert("a", "2026-01-01")).rows[0].id;
    const duplicate = (await insert("b", "2026-01-02")).rows[0].id;
    const published = (await insert("c", "2026-01-03")).rows[0].id;
    const reviewed = (await insert("d", "2026-01-04")).rows[0].id;
    await db.query("update public.productions set published_revision_id = $1 where id = $2", [published, id]);
    await db.query("insert into public.wisnip_production_reviews(production_id, revision_id, reviewer_id, decision) values ($1, $2, $3, 'approved')", [id, reviewed, users.admin]);

    await expect(as("creator", q => q("select public.admin_cleanup_preview('duplicate-production-revisions')"))).rejects.toThrow(/forbidden/);
    const preview = (await one<{ p: { items: { id: string }[]; token: string; count: number } }>("admin",
      "select public.admin_cleanup_preview('duplicate-production-revisions') p")).p;
    const ids = preview.items.map(item => item.id);
    expect(ids).toContain(duplicate);
    expect(ids).not.toContain(original);
    expect(ids).not.toContain(published);
    expect(ids).not.toContain(reviewed);

    await expect(as("admin", q => q("select public.admin_cleanup_execute('duplicate-production-revisions', $1, 'wrong')", [preview.token]))).rejects.toThrow(/confirm/);
    await expect(as("admin", q => q("select public.admin_cleanup_execute('duplicate-production-revisions', 'stale', 'duplicate-production-revisions')"))).rejects.toThrow(/changed/);
    const result = (await one<{ r: { deleted: number } }>("admin",
      "select public.admin_cleanup_execute('duplicate-production-revisions', $1, 'duplicate-production-revisions') r", [preview.token])).r;
    expect(result.deleted).toBe(preview.count);
    const remaining = (await db.query<{ id: string }>("select id from public.production_revisions where production_id = $1", [id])).rows.map(row => row.id);
    expect(remaining).toEqual(expect.arrayContaining([original, published, reviewed]));
    expect(remaining).not.toContain(duplicate);
    const history = await one<{ n: number }>("admin", "select count(*)::int n from public.wisnip_cleanup_runs");
    expect(history.n).toBe(1);
  });

  it("reports diagnostics only to authorized callers", async () => {
    const overview = (await one<{ o: Record<string, unknown> }>("admin", "select public.admin_db_overview() o")).o;
    expect(overview).toHaveProperty("productionRevisions");
    expect((await as("admin", q => q("select * from public.admin_db_table_stats()"))).rows.length).toBeGreaterThan(5);
    expect((await as("admin", q => q("select * from public.admin_db_revision_stats(10)"))).rows.length).toBeGreaterThan(0);
    await expect(as("outsider", q => q("select public.admin_db_overview()"))).rejects.toThrow(/forbidden/);
  });
});

describe("cluster moderation", () => {
  it("hides posts reversibly, audits decisions and restricts the queue to super administrators", async () => {
    const post = (await one<{ id: string }>(null, "insert into public.wisnip_posts(user_id, body) values ($1, 'Spam link') returning id", [users.outsider])).id;
    const visible = async (user: keyof typeof users) =>
      (await as(user, q => q<{ id: string }>("select id from public.wisnip_posts where id = $1", [post]))).rows.length;
    const discussions = async () =>
      (await as("second", q => q<{ id: string }>("select id from public.wisnip_discussions(null, $1, null, null, null, null, 0)", [post]))).rows.length;
    expect(await visible("second")).toBe(1);
    await expect(as("creator", q => q("select public.admin_moderate_post($1, true, 'spam')", [post]))).rejects.toThrow(/restricted/);
    await expect(as("second", q => q("select * from public.admin_moderation_queue()"))).rejects.toThrow(/restricted/);

    await as("admin", q => q("select public.admin_moderate_post($1, true, 'spam')", [post]));
    expect(await visible("second")).toBe(0);
    expect(await discussions()).toBe(0);
    expect(await visible("outsider")).toBe(1); // the author still sees their own post
    const queue = await as("admin", q => q<{ id: string; hidden_reason: string }>("select * from public.admin_moderation_queue('spam', 'hidden')"));
    expect(queue.rows).toEqual([expect.objectContaining({ id: post, hidden_reason: "spam" })]);

    await as("admin", q => q("select public.admin_moderate_post($1, false)", [post]));
    expect(await visible("second")).toBe(1);
    expect(await discussions()).toBe(1);
    const audit = await as("admin", q => q<{ action: string; actor_id: string }>(
      "select action, actor_id from public.wisnip_audit_log where target_id = $1 order by id", [post]));
    expect(audit.rows).toEqual([{ action: "moderation.hide", actor_id: users.admin }, { action: "moderation.restore", actor_id: users.admin }]);
  });
});

describe("platform analytics", () => {
  it("returns aggregates to super administrators only", async () => {
    await expect(as("creator", q => q("select public.admin_platform_analytics(7)"))).rejects.toThrow(/restricted/);
    const result = await one<{ a: { members: number; days: number; daily: unknown[]; catalogue: object; topFlows: unknown[] } }>(
      "admin", "select public.admin_platform_analytics(7) a");
    expect(result.a.members).toBe(4);
    expect(result.a.days).toBe(7);
    expect(result.a.daily.length).toBeGreaterThanOrEqual(7);
    expect(Array.isArray(result.a.topFlows)).toBe(true);
  });
});

describe("public media access (regression: anonymous narration playback)", () => {
  const pinned = "a".repeat(64) + ".ogg", privateFile = "b".repeat(64) + ".ogg";
  beforeAll(async () => {
    const resource = "00000000-0000-4000-8000-0000000000f1", revision = "00000000-0000-4000-8000-0000000000f2";
    await db.query("insert into public.resources(id) values ($1)", [resource]);
    await db.query("insert into public.resource_revisions(id, resource_id, document) values ($1, $2, $3)", [revision, resource,
      JSON.stringify({ source: { type: "asset", bucket: "wisnip-stage8-media", path: pinned } })]);
    const entry = await db.query<{ id: string }>("insert into public.catalogue_entries(kind, slug, draft) values ('flow', 'salt', '{}') returning id");
    const publication = await db.query<{ id: string }>("insert into public.catalogue_publications(entry_id, draft_version, snapshot, created_by) values ($1, 1, $2, $3) returning id",
      [entry.rows[0].id, JSON.stringify({ metadata: { title: "Salt" }, dependencies: { resources: [{ resourceId: resource, revisionId: revision }] } }), users.admin]);
    await db.query("update public.catalogue_entries set published_id = $1 where id = $2", [publication.rows[0].id, entry.rows[0].id]);
    await db.query("insert into storage.objects(bucket_id, name) values ('wisnip-stage8-media', $1), ('wisnip-stage8-media', $2)", [pinned, privateFile]);
  });
  const objects = async (user: keyof typeof users | "anon") => (await as(user === "anon" ? null : user, async q => {
    if (user === "anon") await q("set local role anon");
    return q<{ name: string }>("select name from storage.objects where bucket_id = 'wisnip-stage8-media' order by name");
  })).rows.map((row) => row.name);

  it("lets anonymous callers evaluate the admin-role helper used by public policies (returns null)", async () => {
    expect((await one<{ ok: boolean }>(null, "select has_function_privilege('anon', 'public.wisnip_current_admin_role()', 'execute') ok")).ok).toBe(true);
    const anon = await as(null, async q => { await q("set local role anon"); return q<{ role: string | null }>("select public.wisnip_current_admin_role() as role"); });
    expect(anon.rows[0].role).toBeNull();
  });

  it("serves published media to anonymous and signed-in members, and private media only to administrators", async () => {
    expect(await objects("anon")).toEqual([pinned]);
    expect(await objects("outsider")).toEqual([pinned]);
    expect(await objects("admin")).toEqual([pinned, privateFile]);
  });

  it("does not let anonymous callers use administrative helpers", async () => {
    await expect(as(null, async q => { await q("set local role anon"); await q("select public.wisnip_has_capability('ai.use')"); }))
      .rejects.toThrow(/permission denied/);
  });
});

describe("agent skills and creative standards", () => {
  const skill = (version: string, text: string) => JSON.stringify({ skill: text, files: {} });
  const hash = (seed: string) => seed.repeat(64).slice(0, 64);

  it("keeps skill versions immutable, pending until a human decision, and activates only approved versions", async () => {
    const pending = await one<{ id: string; status: string }>("admin",
      "insert into public.ai_skill_versions(skill_slug, version, content, content_hash, origin) values ('threejs-runtime', '1.1.0', $1, $2, 'ai') returning id, status",
      [skill("1.1.0", "---\nname: threejs-runtime\n---\nbody"), hash("1")]);
    expect(pending.status).toBe("pending");
    await expect(as("admin", q => q("insert into public.ai_skill_versions(skill_slug, version, content, content_hash, origin, status) values ('x', '1.0.0', '{}', $1, 'ai', 'approved')", [hash("2")])))
      .rejects.toThrow(/row-level security/);
    await expect(as("admin", q => q("insert into public.ai_skills(slug, active_version_id) values ('threejs-runtime', $1)", [pending.id])))
      .rejects.toThrow(/approved version/);
    await expect(as("admin", q => q("update public.ai_skill_versions set content = '{}' where id = $1", [pending.id]))).rejects.toThrow();
    await as("admin", q => q("select public.ai_decide_skill_version($1, true, 'reviewed')", [pending.id]));
    await as("admin", q => q("insert into public.ai_skills(slug, active_version_id, source) values ('threejs-runtime', $1, 'generated')", [pending.id]));
    await expect(as("admin", q => q("select public.ai_decide_skill_version($1, false)", [pending.id]))).rejects.toThrow(/not pending/);
    await expect(as("creator", q => q("select * from public.ai_skill_versions"))).resolves.toMatchObject({ rows: [] });
    const audit = await one<{ n: number }>("admin", "select count(*)::int n from public.wisnip_audit_log where action = 'ai.skill.approve'");
    expect(audit.n).toBe(1);
  });

  it("separates proposed creative references from human-approved standards and requires rejection reasons", async () => {
    const candidate = await one<{ id: string }>("admin",
      "insert into public.creative_references(kind, origin, title, content) values ('scene', 'ai', 'Salt lattice', '{}') returning id");
    await expect(as("admin", q => q("insert into public.creative_references(kind, origin, status, title) values ('scene', 'ai', 'approved', 'x')")))
      .rejects.toThrow(/row-level security/);
    await expect(as("admin", q => q("select public.ai_decide_creative_reference($1, 'rejected', '')", [candidate.id]))).rejects.toThrow(/reason/);
    await as("admin", q => q("select public.ai_decide_creative_reference($1, 'rejected', 'Blank frames in scene 2')", [candidate.id]));
    await expect(as("admin", q => q("update public.creative_references set title = 'y' where id = $1", [candidate.id]))).rejects.toThrow();
    expect((await as("outsider", q => q("select * from public.creative_references"))).rows).toHaveLength(0);
  });

  it("records unified conversations and jobs while keeping legacy modes valid", async () => {
    const conversation = await one<{ mode: string }>("admin", "insert into public.ai_conversations(title) values ('Unified') returning mode");
    expect(conversation.mode).toBe("unified");
    const job = await one<{ id: string; mode: string }>("admin", "insert into public.ai_jobs(kind) values ('assistant') returning id, mode");
    expect(job.mode).toBe("unified");
    for (const mode of ["ask", "plan", "agent", "create"])
      await as("admin", q => q("insert into public.ai_jobs(kind, mode) values ('assistant', $1)", [mode]));
    await expect(as("admin", q => q("insert into public.ai_jobs(kind, mode) values ('assistant', 'freestyle')"))).rejects.toThrow(/check constraint/);
    await as("admin", q => q("insert into public.ai_approvals(job_id, tool, risk, arguments) values ($1, 'request_change_permission', 'authority', '{}')", [job.id]));
    await expect(as("admin", q => q("insert into public.ai_approvals(job_id, tool, risk, arguments) values ($1, 'x', 'draft', '{}')", [job.id]))).rejects.toThrow(/check constraint/);
  });

  it("keeps creative project memory owner-private, versioned and attachable only to its owner's conversations", async () => {
    await as("admin", q => q("select public.admin_set_super_admin($1, true, 'second@example.test')", [users.second]));
    const project = await one<{ id: string; version: number }>("admin",
      "insert into public.ai_creative_projects(title, format, state, version) values ('Tidal locking', 'flow', '{\"entries\":[]}', 99) returning id, version");
    expect(project.version).toBe(1); // the client cannot choose the version
    const updated = await one<{ version: number }>("admin", "update public.ai_creative_projects set state = '{\"summary\":\"x\"}' where id = $1 and version = 1 returning version", [project.id]);
    expect(updated.version).toBe(2);
    // A stale write (old version) matches no row: optimistic concurrency.
    expect((await as("admin", q => q("update public.ai_creative_projects set title = 'Stale' where id = $1 and version = 1 returning id", [project.id]))).rows).toHaveLength(0);
    await expect(as("admin", q => q("update public.ai_creative_projects set owner_id = $2 where id = $1", [project.id, users.second]))).rejects.toThrow(/immutable|row-level/);
    expect((await as("second", q => q("select * from public.ai_creative_projects"))).rows).toHaveLength(0);
    expect((await as("creator", q => q("select * from public.ai_creative_projects"))).rows).toHaveLength(0);
    await expect(as("creator", q => q("insert into public.ai_creative_projects(title) values ('x')"))).rejects.toThrow(/row-level security/);
    await expect(as("admin", q => q("delete from public.ai_creative_projects where id = $1", [project.id]))).rejects.toThrow(/permission denied/);
    const mine = await one<{ id: string }>("admin", "insert into public.ai_conversations(title) values ('Mine') returning id");
    await as("admin", q => q("update public.ai_conversations set project_id = $2 where id = $1", [mine.id, project.id]));
    const theirs = await one<{ id: string }>("second", "insert into public.ai_conversations(title) values ('Theirs') returning id");
    await expect(as("second", q => q("update public.ai_conversations set project_id = $2 where id = $1", [theirs.id, project.id]))).rejects.toThrow(/own creative project/);
  });

  it("allows paused and incomplete jobs to resume", async () => {
    const job = await one<{ id: string }>("admin", "insert into public.ai_jobs(kind, mode) values ('production', 'agent') returning id");
    await as("admin", q => q("update public.ai_jobs set status = 'incomplete' where id = $1", [job.id]));
    await as("admin", q => q("update public.ai_jobs set status = 'queued' where id = $1", [job.id]));
    await as("admin", q => q("update public.ai_jobs set status = 'paused' where id = $1", [job.id]));
    await as("admin", q => q("insert into public.ai_job_artifacts(job_id, kind, name, content) values ($1, 'requirements', 'current', '{}')", [job.id]));
  });
});
