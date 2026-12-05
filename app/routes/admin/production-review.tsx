import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { Form, Link, data } from "react-router";
import { z } from "zod";
import { requireProductionStaff, requireStaffCapability } from "../../lib/admin.server";
import { canStaff } from "../../lib/team-permissions";
import { adminButton, adminInput, adminPage, adminSurface, PageHeading } from "../../components/admin/management-ui";
import type { Route } from "./+types/production-review";

const reviewInput = z.object({
  revision: z.uuid(),
  decision: z.enum(["approved", "changes_requested"]),
  note: z.string().trim().max(2000),
});

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { supabase, headers, roles } = await requireProductionStaff(request, context);
  if (!z.uuid().safeParse(params.id).success) throw new Response(null, { status: 404, headers });
  const [production, revisions, reviews] = await Promise.all([
    supabase.from("productions").select("title,published_revision_id").eq("id", params.id).is("archived_at", null).maybeSingle(),
    supabase.from("production_revisions").select("id,label,version").eq("production_id", params.id).order("version", { ascending: false }).limit(100),
    supabase.from("wisnip_production_reviews").select("id,revision_id,decision,note,created_at")
      .eq("production_id", params.id).order("created_at", { ascending: false }).limit(100),
  ]);
  if (production.error || revisions.error || reviews.error) throw new Response("Unable to load reviews.", { status: 503, headers });
  if (!production.data) throw new Response(null, { status: 404, headers });
  return data({ id: params.id, production: production.data, revisions: revisions.data ?? [],
    reviews: reviews.data ?? [], canReview: canStaff(roles, "review"), canPublish: canStaff(roles, "publish") }, { headers });
}

export async function action({ request, params }: Route.ActionArgs) {
  const session = await requireProductionStaff(request);
  const { supabase, headers } = session;
  if (!validatedMutationOrigin(request))
    throw new Response("Invalid origin", { status: 403, headers });

  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "unpublish") {
    requireStaffCapability(session, "publish");
    const { data: saved, error } = await supabase.from("productions").update({ published_revision_id: null })
      .eq("id", params.id).is("archived_at", null).select("id").maybeSingle();
    return data({ error: error || !saved ? "Unable to unpublish this production." : null },
      { headers, status: error || !saved ? 409 : 200 });
  }
  requireStaffCapability(session, "review");
  const input = reviewInput.safeParse(Object.fromEntries(form));
  if (!input.success) return data({ error: "Choose a saved revision and a review decision." }, { status: 400, headers });
  const { revision, decision, note } = input.data;
  const { error } = await supabase.from("wisnip_production_reviews")
    .insert({ production_id: params.id, revision_id: revision, decision, note });
  return data({ error: error ? "Unable to record this review." : null }, { status: error ? 409 : 200, headers });
}

export default function ProductionReview({ loaderData, actionData }: Route.ComponentProps) {
  const { id, production, reviews, revisions, canReview, canPublish } = loaderData;
  return <section className={adminPage}>
    <PageHeading title={"Review " + production.title}
      actions={<Link className={adminButton} to={"/admin/studio?id=" + id}>Open Studio</Link>}/>
    {actionData?.error && <p role="alert">{actionData.error}</p>}
    {canPublish && production.published_revision_id && <Form method="post">
      <button className={adminButton} name="intent" value="unpublish">Unpin published Studio revision</button>
    </Form>}
    {canReview && revisions.length > 0 && <Form className={adminSurface + " grid gap-3 p-4"} method="post">
      <label className="grid gap-1">Saved revision<select className={adminInput} name="revision">
        {revisions.map(revision => <option key={revision.id} value={revision.id}>{revision.version} · {revision.label}</option>)}
      </select></label>
      <label className="grid gap-1">Decision<select className={adminInput} name="decision">
        <option value="approved">Approved</option><option value="changes_requested">Changes requested</option>
      </select></label>
      <label className="grid gap-1">Review note<textarea className={adminInput} name="note" maxLength={2000} /></label>
      <div><button className={adminButton}>Record review</button></div>
    </Form>}
    {reviews.length ? <ul className="divide-y divide-border">
      {reviews.map(review => <li key={review.id} className="py-3">
        <strong>{review.decision === "approved" ? "Approved" : "Changes requested"}</strong>
        <p className="text-sm text-muted">Revision {revisions.find(revision => revision.id === review.revision_id)?.version ?? review.revision_id}</p>
        {review.note && <p className="whitespace-pre-wrap">{review.note}</p>}
      </li>)}
    </ul> : <p>No review decisions recorded.</p>}
  </section>;
}
