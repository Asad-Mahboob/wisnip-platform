import { Form, data, useNavigation, useSearchParams } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/moderation";
import { requireAdmin } from "../../lib/admin.server";
import { adminError, MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { formatDate } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminSurface, EmptyState, Notice, PageHeading, Status } from "../../components/admin/management-ui";

type Post = { id: string; user_id: string; author: string; parent_id: string | null; content_id: string | null; content_title: string | null;
  body: string; has_image: boolean; created_at: string; hidden_at: string | null; hidden_reason: string | null; replies: number; likes: number };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const url = new URL(request.url);
  const state = z.enum(["all", "visible", "hidden"]).catch("all").parse(url.searchParams.get("state"));
  const before = url.searchParams.get("before");
  const { data: rows, error } = await supabase.rpc("admin_moderation_queue", { p_query: (url.searchParams.get("q") ?? "").slice(0, 200), p_state: state,
    p_before: before && !Number.isNaN(Date.parse(before)) ? before : null, p_limit: 50 });
  if (error) return data({ posts: [] as Post[], error: schemaMissing(error) ? MIGRATION_NOTICE : "Unable to load cluster posts." }, { headers });
  return data({ posts: (rows ?? []) as Post[], error: null }, { headers });
}

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  if (!validatedMutationOrigin(request)) throw new Response("Invalid origin", { status: 403, headers });
  const input = z.object({ post: z.uuid(), hide: z.enum(["true", "false"]), reason: z.string().max(500).default("") })
    .safeParse(Object.fromEntries(await request.formData()));
  if (!input.success) return data({ error: "Invalid request." }, { status: 400, headers });
  const { error } = await supabase.rpc("admin_moderate_post", { p_post: input.data.post, p_hide: input.data.hide === "true", p_reason: input.data.reason });
  if (error) return data({ error: adminError(error, "Unable to moderate this post.") }, { status: 400, headers });
  return data({ error: null }, { headers });
}

export default function Moderation({ loaderData, actionData }: Route.ComponentProps) {
  const { posts, error } = loaderData;
  const [params] = useSearchParams();
  const busy = useNavigation().state !== "idle";
  const next = new URLSearchParams(params);
  if (posts.length) next.set("before", posts.at(-1)!.created_at);
  return <section className={adminPage}>
    <PageHeading title="Clusters and moderation" description="Review member discussions. Hiding is reversible and audited; member content is never deleted here." />
    <Form method="get" className="mb-4 flex flex-wrap items-end gap-2" role="search">
      <label className="grid gap-1 text-xs">Text<input className={adminInput} name="q" defaultValue={params.get("q") ?? ""} /></label>
      <label className="grid gap-1 text-xs">State<select className={adminInput} name="state" defaultValue={params.get("state") ?? "all"}>
        <option value="all">All</option><option value="visible">Visible</option><option value="hidden">Hidden</option></select></label>
      <button className={adminButton}>Filter</button>
    </Form>
    {error && <Notice>{error}</Notice>}
    {actionData?.error && <Notice>{actionData.error}</Notice>}
    {!error && !posts.length && <EmptyState title="No posts match" />}
    <ul className="space-y-2">{posts.map((post) => <li key={post.id} className={adminSurface + " grid gap-2 p-3 md:grid-cols-[minmax(0,1fr)_16rem]"}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted"><span className="font-medium text-text">{post.author}</span>
          <time dateTime={post.created_at}>{formatDate(post.created_at)}</time>
          {post.content_title && <span>on {post.content_title}</span>}{post.parent_id && <span>reply</span>}
          {post.hidden_at && <Status tone="warning">Hidden{post.hidden_reason ? `: ${post.hidden_reason}` : ""}</Status>}</p>
        <p className="mt-1 whitespace-pre-wrap break-words text-sm">{post.body}</p>
        <p className="mt-1 text-xs text-muted">{post.likes} like(s) · {post.replies} repl{post.replies === 1 ? "y" : "ies"}{post.has_image ? " · image" : ""}</p>
      </div>
      <Form method="post" className="grid content-start gap-2">
        <input type="hidden" name="post" value={post.id} /><input type="hidden" name="hide" value={String(!post.hidden_at)} />
        {!post.hidden_at && <input className={adminInput} name="reason" placeholder="Reason (recorded)" maxLength={500} aria-label="Reason for hiding" />}
        <button className={adminButton} disabled={busy}>{post.hidden_at ? "Restore" : "Hide"}</button>
      </Form>
    </li>)}</ul>
    {posts.length === 50 && <a className={adminButton + " mt-4"} href={"?" + next.toString()}>Older posts</a>}
  </section>;
}
