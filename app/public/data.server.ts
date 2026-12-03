import { pageSize } from "./pagination";
import { data, redirect } from "react-router";
import { z } from "zod";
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

export function filters(url: URL) {
  const filterId = (key: string) => uuid.safeParse(url.searchParams.get(key)).data;
  return { query: (url.searchParams.get("q") ?? "").trim().slice(0, 160),
    subject: filterId("subject"), topic: filterId("topic") };
}

export async function publicSession(request: Request) {
  if (!publicConfig().configured) return null;
  const session = serverSupabase(request);
  const { data: { user } } = await session.supabase.auth.getUser();
  return { ...session, user: user?.is_anonymous ? null : user };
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
