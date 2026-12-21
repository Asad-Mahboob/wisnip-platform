import { PGlite } from "@electric-sql/pglite";
import { randomUUID as id } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import sharp from "sharp";
import { widths, variantPath } from "../app/catalogue/artwork-sizes";
import { publishCatalogueEntry } from "../app/catalogue/service.server";
import type { Entry } from "../app/catalogue/model";
import { prepareArtwork } from "../app/catalogue/variants.server";
import type { PublicDb } from "../app/public/data.server";

it("backfills pins and updates public durations, claims and variant visibility transactionally", async () => {
  const db = new PGlite();
  try {
    const migration = "20261221150000_home_publication_efficiency.sql";
    await db.exec(readFileSync("tests/fixtures/supabase-base-schema.sql", "utf8"));
    for (const file of readdirSync("supabase/migrations")
      .sort()
      .filter((file) => file < migration))
      await db.exec(readFileSync("supabase/migrations/" + file, "utf8"));
    const admin = id(),
      member = id(),
      studio = id(),
      parent = id(),
      episode = id(),
      flow = id();
    const source = "a".repeat(64) + ".png";
    const query = async (sql: string, args: unknown[] = []) => (await db.query<any>(sql, args)).rows;
    await query(
      "insert into auth.users(id,email) values ($1,'admin@test.invalid'),($2,'member@test.invalid')",
      [admin, member],
    );
    await query("insert into public.admin_roles(user_id,role) values ($1,'super_admin')", [admin]);
    await query("insert into public.productions(id,document,created_by) values ($1,'{}',$2)", [
      studio,
      admin,
    ]);
    let version = 0;
    async function revision(frames: number, fps = 30) {
      const revisionId = id();
      await query(
        "insert into public.production_revisions(id,production_id,version,snapshot,created_by) values ($1,$2,$3,$4,$5)",
        [
          revisionId,
          studio,
          ++version,
          {
            settings: { fps, mode: "timeline" },
            scenes: [{ durationInFrames: frames }, { durationInFrames: 15 }],
          },
          admin,
        ],
      );
      return { revisionId, productionId: studio };
    }
    async function publish(
      entry: string,
      kind: string,
      pin?: Awaited<ReturnType<typeof revision>>,
      releaseAt?: string,
    ) {
      const metadata = {
        title: kind,
        description: "",
        releaseAt,
        ...(kind === "journey"
          ? { banner: "storage:" + source }
          : kind === "flow"
            ? { summary: pin }
            : { production: pin }),
      };
      await query("reset role");
      if (pin)
        await query("update public.productions set published_revision_id=$1 where id=$2", [
          pin.revisionId,
          studio,
        ]);
      await query("select set_config('request.jwt.claim.sub',$1,false)", [admin]);
      await query("set role authenticated");
      const [{ version }] = await query(
        `insert into public.catalogue_entries(id,slug,kind,parent_id,draft)
        values($1,$1::uuid::text,$2,$3,$4) on conflict(id) do update set draft=excluded.draft returning version`,
        [entry, kind, kind === "journey-item" ? parent : null, metadata],
      );
      await query("select public.catalogue_publish($1,$2,$3)", [
        entry,
        version,
        { productions: pin ? [pin] : [], resources: [] },
      ]);
      await query("reset role");
    }
    const original = await revision(300);
    await publish(parent, "journey");
    await publish(episode, "journey-item", original);
    await db.exec(readFileSync("supabase/migrations/" + migration, "utf8"));
    const durations = async () =>
      (await query("select public.wisnip_home_details($1)->'durations' d", [[parent, episode, flow]]))[0].d;
    expect(await durations()).toEqual({ [parent]: 10.5, [original.revisionId]: 10.5 });
    const next = await revision(600);
    await query("update public.productions set published_revision_id=$1 where id=$2", [
      next.revisionId,
      studio,
    ]);
    expect(
      await query("select seconds from wisnip_internal.running_times where revision_id=$1", [
        next.revisionId,
      ]),
    ).toEqual([{ seconds: 20.5 }]);
    expect((await durations())[parent]).toBe(10.5);
    await publish(episode, "journey-item", next);
    await publish(flow, "flow", original);
    expect(await durations()).toEqual({
      [parent]: 20.5,
      [next.revisionId]: 20.5,
      [original.revisionId]: 10.5,
    });
    const second = id();
    await publish(second, "journey-item", original);
    await publish(id(), "journey-item", next, "2099-01-01T00:00:00Z");
    expect((await durations())[parent]).toBe(31);
    await query("update public.catalogue_entries set archived_at=now() where id=$1", [second]);
    expect((await durations())[parent]).toBe(20.5);
    const malformed = id();
    await publish(malformed, "journey-item", await revision(15, 0));
    expect((await durations())[parent]).toBeUndefined();
    await query("update public.catalogue_entries set published_id=null where id=$1", [malformed]);
    expect((await durations())[parent]).toBe(20.5);

    await query("set role authenticated");
    await query("insert into storage.objects(bucket_id,name) values ('wisnip-stage8-media',$1)", [
      variantPath(source, 800),
    ]);
    await query("reset role");
    await query("select set_config('request.jwt.claim.sub',$1,false)", [member]);
    await query("set role authenticated");
    const claim = (owner: string, rev: string, seconds: number) =>
      query("select public.wisnip_claim_journeys($1,$2)", [
        owner,
        JSON.stringify([{ entry: episode, revision: rev, seconds, completed: false }]),
      ]);
    await expect(claim(admin, next.revisionId, 2)).rejects.toThrow(/Forbidden/);
    await claim(member, original.revisionId, 5);
    await claim(member, next.revisionId, 7.75);
    await claim(member, next.revisionId, 9);
    expect(await query("select seconds from public.wisnip_history")).toEqual([{ seconds: 7.75 }]);
    await query("reset role");
    await query("set role anon");
    expect(await query("select name from storage.objects")).toHaveLength(1);
    await query("reset role");
    await query("update public.catalogue_entries set published_id=null where id=$1", [parent]);
    await query("set role anon");
    expect(await query("select name from storage.objects")).toHaveLength(0);
    expect(await durations()).toEqual({ [original.revisionId]: 10.5 });
  } finally {
    await db.close();
  }
}, 60000);

it("reuses persisted WebP sizes and retries incomplete uploads before publishing", async () => {
  const original = await sharp({ create: { width: 950, height: 600, channels: 3, background: "navy" } })
    .png()
    .toBuffer();
  const files = new Map<string, Uint8Array>();
  let reads = 0,
    fail = true;
  const bucket = {
    list: async (prefix: string) => ({
      data: [...files.keys()]
        .filter((k) => k.startsWith(prefix + "/"))
        .map((k) => ({ name: k.split("/").pop() })),
    }),
    download: async () => {
      reads++;
      return { data: new Blob([original]) };
    },
    upload: async (key: string, bytes: Uint8Array) => {
      if (fail && key.endsWith("/800.webp")) return { error: new Error("interrupted") };
      expect(files.has(key)).toBe(false);
      files.set(key, bytes);
      return {};
    },
    exists: async (key: string) => ({ data: files.has(key) }),
  };
  const db = { storage: { from: () => bucket } } as unknown as PublicDb;
  const path = "a".repeat(64) + ".png";
  const metadata = { banner: "storage:" + path, artwork: "storage:" + path };
  await expect(prepareArtwork(db, metadata)).rejects.toThrow("interrupted");
  expect(files.size).toBe(1);
  fail = false;
  await prepareArtwork(db, metadata);
  await prepareArtwork(db, metadata);
  expect(reads).toBe(2);
  for (const w of widths)
    expect(await sharp(files.get(variantPath(path, w))).metadata()).toMatchObject({
      format: "webp",
      width: Math.min(w, 950),
    });
  await prepareArtwork(db, { banner: "storage:" + "b".repeat(64) + ".png" });
  expect(files.size).toBe(8);
});

it("does not advance catalogue publication on corrupt source bytes", async () => {
  const entry: Entry = {
    id: id(),
    kind: "journey",
    parent_id: null,
    version: 1,
    slug: "movie",
    updated_at: new Date().toISOString(),
    position: 0,
    archived_at: null,
    published_id: null,
    draft: {
      title: "Test",
      description: "",
      subject: null,
      topic: null,
      artwork: "",
      banner: "storage:" + "e".repeat(64) + ".png",
      presentation: "movie",
      trailer: null,
      releaseAt: null,
    },
  };
  const entries = [
    entry,
    { ...entry, id: id(), kind: "journey-item" as const, parent_id: entry.id, published_id: id() },
  ];
  let publications = 0;
  let downloads = 0;
  const db = {
    rpc: async () => {
      publications++;
      return {};
    },
    storage: {
      from: () => ({
        exists: async () => ({ data: true }),
        list: async () => ({ data: [] }),
        download: async () => {
          downloads++;
          return { data: new Blob(["invalid bytes"]) };
        },
      }),
    },
  } as unknown as PublicDb;
  await expect(publishCatalogueEntry(db, entry.id, 1, entries)).rejects.toThrow(/image format/);
  expect(downloads).toBe(1);
  expect(publications).toBe(0);
});
