import { Form, data, useNavigation } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/announcements";
import { requireAdmin } from "../../lib/admin.server";
import { adminError, schemaMissing } from "../../lib/admin-ops.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { formatDate } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, EmptyState, Notice, PageHeading, Status } from "../../components/admin/management-ui";

type Broadcast = { id: string; kind: "journey" | "release" | "announcement"; title: string; body: string; href: string | null;
  visible_from: string; expires_at: string | null; withdrawn_at: string | null; created_at: string; reads: number };

const NOTIFICATION_MIGRATION = "Apply supabase/migrations/20261212100000_notifications.sql to enable notifications.";
const kindLabel = { journey: "New Journey", release: "Release", announcement: "Announcement" } as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const { data: rows, error } = await supabase.rpc("admin_broadcasts", { p_limit: 100 });
  if (error) return data({ broadcasts: [] as Broadcast[], error: schemaMissing(error) ? NOTIFICATION_MIGRATION : "Unable to load notifications." }, { headers });
  return data({ broadcasts: (rows ?? []) as Broadcast[], error: null }, { headers });
}

const publish = z.object({
  intent: z.literal("publish"),
  kind: z.enum(["release", "announcement"]),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().max(500).default(""),
  href: z.string().trim().max(300).regex(/^(?:\/(?![/\\]).*)?$/, "Use a path on Wisnip, such as /journeys/light.").default(""),
  starts: z.string().trim().default(""),
});
const withdraw = z.object({ intent: z.literal("withdraw"), id: z.uuid() });

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  if (!validatedMutationOrigin(request)) throw new Response("Invalid origin", { status: 403, headers });
  const form = Object.fromEntries(await request.formData());
  if (form.intent === "withdraw") {
    const input = withdraw.safeParse(form);
    if (!input.success) return data({ error: "Invalid request.", ok: false }, { status: 400, headers });
    const { error } = await supabase.rpc("admin_withdraw_broadcast", { p_id: input.data.id });
    if (error) return data({ error: adminError(error, "Unable to withdraw this notification."), ok: false }, { status: 400, headers });
    return data({ error: null, ok: true }, { headers });
  }
  const input = publish.safeParse(form);
  if (!input.success) return data({ error: input.error.issues[0]?.message ?? "Check the form and try again.", ok: false }, { status: 400, headers });
  const starts = input.data.starts && !Number.isNaN(Date.parse(input.data.starts)) ? new Date(input.data.starts).toISOString() : null;
  const { error } = await supabase.rpc("admin_publish_broadcast", {
    p_kind: input.data.kind, p_title: input.data.title, p_body: input.data.body, p_href: input.data.href || null, p_visible_from: starts,
  });
  if (error) return data({ error: adminError(error, "Unable to publish this notification."), ok: false }, { status: 400, headers });
  return data({ error: null, ok: true }, { headers });
}

export default function Announcements({ loaderData, actionData }: Route.ComponentProps) {
  const { broadcasts, error } = loaderData;
  const busy = useNavigation().state !== "idle";
  const now = Date.now();
  return <section className={adminPage}>
    <PageHeading title="Announcements" description="Send an in-app notification to every member. New Journeys are announced automatically when first published." />
    {error && <Notice>{error}</Notice>}
    {actionData?.error && <Notice>{actionData.error}</Notice>}
    <Form method="post" className={adminSurface + " mb-6 grid gap-3 p-4 md:grid-cols-2"} key={actionData?.ok ? broadcasts.length : "form"}>
      <input type="hidden" name="intent" value="publish" />
      <label className="grid gap-1 text-xs">Type
        <select className={adminInput} name="kind" defaultValue="announcement">
          <option value="announcement">Announcement</option><option value="release">Major content release</option>
        </select></label>
      <label className="grid gap-1 text-xs">Publish at (optional)
        <input className={adminInput} type="datetime-local" name="starts" /></label>
      <label className="grid gap-1 text-xs md:col-span-2">Title
        <input className={adminInput} name="title" required maxLength={120} placeholder="What members see first" /></label>
      <label className="grid gap-1 text-xs md:col-span-2">Message (optional)
        <textarea className={adminInput} name="body" maxLength={500} rows={2} /></label>
      <label className="grid gap-1 text-xs">Destination (optional)
        <input className={adminInput} name="href" maxLength={300} placeholder="/journeys/light" pattern="/.*" /></label>
      <div className="flex items-end justify-end"><button className={adminPrimary} disabled={busy}>Send to all members</button></div>
    </Form>
    {!error && !broadcasts.length && <EmptyState title="Nothing sent yet" />}
    <ul className="space-y-2">{broadcasts.map(item => {
      const state = item.withdrawn_at ? "Withdrawn" : Date.parse(item.visible_from) > now ? "Scheduled"
        : item.expires_at && Date.parse(item.expires_at) <= now ? "Expired" : "Live";
      return <li key={item.id} className={adminSurface + " flex flex-wrap items-start justify-between gap-3 p-3"}>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>{kindLabel[item.kind]}</span><time dateTime={item.visible_from}>{formatDate(item.visible_from)}</time>
            <Status tone={state === "Live" ? "positive" : state === "Withdrawn" ? "warning" : "neutral"}>{state}</Status>
            <span>{item.reads} individually read</span></p>
          <p className="mt-1 font-medium">{item.title}</p>
          {item.body && <p className="mt-0.5 text-sm text-muted">{item.body}</p>}
          {item.href && <p className="mt-0.5 text-xs text-muted">{item.href}</p>}
        </div>
        {!item.withdrawn_at && <Form method="post"><input type="hidden" name="intent" value="withdraw" /><input type="hidden" name="id" value={item.id} />
          <button className={adminButton} disabled={busy}>Withdraw</button></Form>}
      </li>;
    })}</ul>
  </section>;
}
