import { pageSize } from "./pagination";
import { data, redirect } from "react-router";
import { z } from "zod";
import type { User } from "@supabase/supabase-js";
import { parsePublication, type Publication } from "../catalogue/published.server";
import { publicConfig, serverSupabase } from "../lib/supabase.server";

export type PublicDb = ReturnType<typeof serverSupabase>["supabase"];

export const uuid = z.uuid();

export async function catalogue(db: PublicDb, kinds: string[], options: {
  offset?: number; limit?: number; entry?: string; parent?: string; query?: string; topic?: string;
  subject?: string; presentation?: string; latest?: boolean;
} = {}): Promise<Publication[]> {
  const { data: rows, error } = await db.rpc("public_catalogue", {
    p_kinds: kinds, p_offset: options.offset ?? 0, p_limit: options.limit ?? pageSize,
    p_entry: options.entry ?? null, p_parent: options.parent ?? null, p_query: options.query ?? "",
    p_subject: options.subject ?? null, p_topic: options.topic ?? null,
    p_presentation: options.presentation ?? null, p_latest: options.latest ?? false,
  });
  if (error) throw new Error(error.message);
  return (rows ?? []).map(parsePublication);
}

export async function catalogueByIds(db: PublicDb, ids: string[], kinds: string[]): Promise<Publication[]> {
  if (!ids.length) return [];
  const batchSize = 128;
  const pages = await Promise.all(Array.from({ length: Math.ceil(ids.length / batchSize) }, (_, index) =>
    db.rpc("wisnip_catalogue_entries", { p_ids: ids.slice(index * batchSize, (index + 1) * batchSize), p_kinds: kinds })));
  return pages.flatMap(({ data: rows, error }) => {
    if (error) throw new Error(error.message);
    return (rows ?? []).map(parsePublication);
  });
}

export function filters(url: URL) {
  const filterId = (key: string) => uuid.safeParse(url.searchParams.get(key)).data;
  return { query: (url.searchParams.get("q") ?? "").trim().slice(0, 160),
    subject: filterId("subject"), topic: filterId("topic") };
}

export async function activeEdition(db: PublicDb) {
  return (await catalogue(db, ["edition"], { limit: 1 }))[0] ?? null;
}

type PublicRequest = ReturnType<typeof serverSupabase> & {
  viewer: Promise<User | null>;
  readEdition: () => ReturnType<typeof activeEdition>;
};
const requests = new WeakMap<object, PublicRequest>();

export function publicRequest(request: Request, context?: object) {
  // React Router clones Request for each loader and shares its per-request context.
  const key = context ?? request;
  const existing = requests.get(key);
  if (existing) return existing;
  if (!publicConfig().configured) return null;
  const session = serverSupabase(request);
  const viewer = session.hasSessionCookie
    ? session.supabase.auth.getUser().then(({ data: { user } }) => user?.is_anonymous ? null : user)
    : Promise.resolve(null);
  let edition: ReturnType<typeof activeEdition> | undefined;
  const result = { ...session, viewer, readEdition: () => edition ??= activeEdition(session.supabase) };
  requests.set(key, result);
  return result;
}

export async function publicSession(request: Request, context?: object) {
  const session = publicRequest(request, context);
  return session && { ...session, user: await session.viewer };
}

export async function requireVisitor(request: Request) {
  const session = await publicSession(request);
  if (!session?.user) throw data({ error: "Sign in to continue." }, { status: 401, headers: session?.headers });
  return { ...session, user: session.user };
}

export function privatePage(request: Request) {
  const url = new URL(request.url);
  return redirect("/sign-in?" + new URLSearchParams({ next: url.pathname + url.search }));
}

export async function interactions(db: PublicDb, ids: string[]) {
  if (!ids.length) return [];
  const { data: rows, error } = await db.from("wisnip_reactions").select("target, action").in("target", ids);
  if (error) throw new Error(error.message);
  return rows as { target: string; action: "like" | "save" }[];
}

const noDependencies = Object.freeze({ catalogue: [], productions: [], resources: [] }) as unknown as Publication["dependencies"];

/**
 * Publication dependency lists are used only for server-side authorization.
 * Removing them from loader payloads keeps HTML and navigation data small.
 */
export function forClient<T extends Publication>(publication: T): T {
  return { ...publication, dependencies: noDependencies };
}

/** Taxonomy for filter controls: titles only, without inline avatar artwork (~1 KB each). */
export function taxonomyLabel<T extends Publication>(publication: T): T {
  const { avatar: _avatar, ...metadata } = publication.metadata as T["metadata"] & { avatar?: string };
  return { ...forClient(publication), metadata: metadata as T["metadata"] };
}
