import { useState } from "react";
import { Form, Link, useNavigation } from "react-router";
import { publicConfig } from "../../lib/supabase.server";
import { returnPath } from "../../public/return-path";
import { privateSeo, seoMeta } from "../../public/seo";
import type { Route } from "./+types/sign-in";
import { GoogleMark } from "./layout";
import { PublicErrorPage } from "../../public/error-page";

export function loader({ request }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  return { configured: publicConfig().configured, next: returnPath(params.get("next")), error: params.has("authError") };
}

export default function SignIn({ loaderData }: Route.ComponentProps) {
  const [connecting, setConnecting] = useState(false);
  const busy = useNavigation().state !== "idle" || connecting;
  return <section className="wp-signin wp-wrap">
    <div><h1>Follow your curiosity.</h1></div>
    <div className="wp-sign-card"><h2>Sign in</h2><p>Save what interests you, pick up where you left off, and join the conversation.</p>
      {loaderData.error && <p role="alert">Sign-in didn’t finish. Please try again.</p>}
      <Form method="post" action="/auth/login" reloadDocument onSubmit={() => setConnecting(true)}>
        <input type="hidden" name="next" value={loaderData.next}/>
        <button className="wp-google-button" disabled={busy || !loaderData.configured} aria-busy={busy}>
          {busy ? <span className="wp-spinner" aria-hidden="true"/> : <GoogleMark/>}
          <span>{busy ? "Connecting to Google…" : "Continue with Google"}</span>
        </button>
      </Form>
      {!loaderData.configured && <p role="status">Sign-in is currently unavailable.</p>}
      <Link to={loaderData.next}>Keep browsing</Link>
    </div>
  </section>;
}

// Account pages are never indexed.
export const meta: Route.MetaFunction = () => seoMeta(privateSeo("Sign in"));

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
