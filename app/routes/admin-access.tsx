import { data, Form, redirect, useActionData, useNavigation } from "react-router";
import { adminInput, adminPrimary, adminSurface } from "../components/admin/management-ui";
import {
  adminAccessConfig, adminAccessRateLimited, hasSuperAdminSession,
  registerAdminAccessFailure, safeNext, universalPasswordMatches,
} from "../lib/admin-access.server";
import { returnPath } from "../public/return-path";
import { privateSeo, seoMeta } from "../public/seo";
import { validatedMutationOrigin } from "../lib/request-origin.server";
import { serverSupabase } from "../lib/supabase.server";
import type { Route } from "./+types/admin-access";

export async function loader({ request }: Route.LoaderArgs) {
  if (!adminAccessConfig()) throw redirect("/");
  const next = safeNext(returnPath(new URL(request.url).searchParams.get("next") ?? "/admin"));
  // A visitor who already holds an admin session never needs the form.
  if (await hasSuperAdminSession(request)) throw redirect(next);
  return { next };
}

export async function action({ request }: Route.ActionArgs) {
  const config = adminAccessConfig();
  if (!config) throw redirect("/");
  if (!validatedMutationOrigin(request)) throw new Response("Invalid request origin.", { status: 403 });
  const form = await request.formData();
  const next = safeNext(returnPath(form.get("next") ?? "/admin"));
  const fail = (error: string, headers?: Headers) => data({ error }, { headers });
  if (adminAccessRateLimited(request))
    return fail("Too many attempts. Please wait a few minutes and try again.");
  const password = String(form.get("password") ?? "");
  if (!universalPasswordMatches(password)) {
    registerAdminAccessFailure(request);
    return fail("Incorrect password.");
  }
  // The universal password signs the visitor in as the configured admin account, so every admin
  // RPC sees a real super-admin session. The Supabase account's password must equal
  // WISNIP_ADMIN_PASSWORD — rotate both together (see .env.example).
  const { supabase, headers } = serverSupabase(request);
  const { error } = await supabase.auth.signInWithPassword({ email: config.email, password: config.password });
  if (error) {
    console.error("[admin-access] Supabase sign-in failed for the universal password:", error.message);
    registerAdminAccessFailure(request);
    return fail("Incorrect password.", headers);
  }
  throw redirect(next, { headers });
}

export default function AdminAccess({ loaderData }: Route.ComponentProps) {
  const actionData = useActionData<{ error?: string }>();
  const busy = useNavigation().state !== "idle";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-page p-6 text-text">
      <div className={"w-full max-w-sm p-6 " + adminSurface}>
        <h1 className="text-lg font-semibold">Administration</h1>
        <p className="mt-1 text-sm text-muted">This area is restricted. Enter the universal admin password to continue.</p>
        {actionData?.error && <p role="alert" className="mt-3 text-sm">{actionData.error}</p>}
        <Form method="post" reloadDocument className="mt-4 space-y-3">
          <input type="hidden" name="next" value={loaderData.next} />
          <input type="password" name="password" autoComplete="current-password" required autoFocus
            placeholder="Universal admin password" aria-label="Universal admin password"
            className={adminInput} />
          <button type="submit" disabled={busy} aria-busy={busy} className={adminPrimary + " w-full"}>
            {busy ? "Checking…" : "Enter"}
          </button>
        </Form>
        <p className="mt-4 text-xs text-muted">Google-signed-in administrators enter without this page.</p>
      </div>
    </main>
  );
}

// The gate is never indexed and never follows the public site's search behaviour.
export const meta: Route.MetaFunction = () => seoMeta(privateSeo("Admin access"));