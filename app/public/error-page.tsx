import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { ArrowRight, Compass, LibraryBig, RotateCw } from "lucide-react";

/**
 * Error state rendered inside the public layout, so the header and the
 * navigation stay available and the visitor always has a next step.
 */
export function PublicErrorPage() {
  const error = useRouteError();
  const missing = isRouteErrorResponse(error) && (error.status === 404 || error.status === 410);
  return <section className="wp-wrap wp-error-page" aria-labelledby="error-heading">
    <p className="wp-kicker">{missing ? "Not found" : "Something went wrong"}</p>
    <h1 id="error-heading">{missing ? "This page isn’t here" : "This page couldn’t load"}</h1>
    <p className="wp-error-copy">{missing
      ? "It may have moved or is no longer published. You can keep exploring from here."
      : "This is usually temporary. Try again, or keep exploring in the meantime."}</p>
    <div className="wp-error-actions">
      {missing
        ? <Link className="wp-button wp-primary" to="/flow"><Compass size={18} aria-hidden="true"/> Explore Flow</Link>
        : <button type="button" className="wp-primary" onClick={() => window.location.reload()}><RotateCw size={18} aria-hidden="true"/> Try again</button>}
      <Link className="wp-button" to="/library"><LibraryBig size={18} aria-hidden="true"/> Browse the Library</Link>
      <Link className="wp-error-home" to="/">Home <ArrowRight size={16} aria-hidden="true"/></Link>
    </div>
  </section>;
}
