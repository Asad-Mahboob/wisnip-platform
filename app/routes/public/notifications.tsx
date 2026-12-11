import { data, Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { privatePage, publicSession } from "../../public/data.server";
import { Heading } from "../../public/ui";
import { privateSeo, seoMeta } from "../../public/seo";
import { PublicErrorPage } from "../../public/error-page";
import NotificationCenter from "../../public/notification-center";
import type { Route } from "./+types/notifications";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session?.user) return privatePage(request);
  return data({}, { headers: session.headers });
}

export default function Notifications() {
  return <section className="wp-wrap wp-personal wp-notifications-page">
    <Link className="wp-back-link" to="/profile"><ArrowLeft size={16} aria-hidden="true"/> Profile</Link>
    <Heading title="Notifications"/>
    <NotificationCenter variant="page"/>
  </section>;
}

// Account pages are never indexed.
export const meta: Route.MetaFunction = () => seoMeta(privateSeo("Notifications"));

export const ErrorBoundary = PublicErrorPage;
