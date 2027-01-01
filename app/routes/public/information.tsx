import { clustersEnabled } from "../../public/features";
import { Link } from "react-router";
import {
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Clapperboard,
  GraduationCap,
  LibraryBig,
  LifeBuoy,
  Mail,
  MessageCircle,
  MessagesSquare,
  Sparkles,
  Waves,
} from "lucide-react";
import { contactEmail, informationPages, InstagramLink, InstagramMark } from "../../public/information";
import { PublicErrorPage } from "../../public/error-page";
import { brandDefinition, instagramUrl, seoMeta } from "../../public/seo";
import { siteOrigin } from "../../public/seo.server";
import type { Route } from "./+types/information";

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "").toLowerCase();
  const page = informationPages.find(page => page.path === path);
  if (!page) throw new Response(null, { status: 404 });
  return { page, seo: { ...page, url: siteOrigin(request) + page.path } };
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);
export const ErrorBoundary = PublicErrorPage;

const experiences = ([
  ["/flow", "Flow", "Explore a concept at your own pace through visual explanations and interactive examples.", Waves],
  ["/journeys", "Journeys", "Follow an idea across episodes or films that connect concepts through a story.", Clapperboard],
  ["/clusters", "Clusters", "Ask questions and share observations with other learners around a topic, Flow or Journey.", MessagesSquare],
  ["/library", "Library", "Look up a term or concept and follow related entries when a new question comes up.", LibraryBig],
] as const).filter(([url]) => clustersEnabled || url !== "/clusters");

const enquiries = [
  ["General enquiries", "Questions about Wisnip or where to start.", MessageCircle],
  ["Feedback", "Ideas for a topic or suggestions about an experience you tried.", Sparkles],
  ["Educational collaborations", "Proposals from educators, institutions and subject experts.", GraduationCap],
  ["Technical support", "Include the page, your device and browser, and what happened. Keep passwords and sign-in codes out of your message.", LifeBuoy],
  ["Business enquiries", "Partnership, licensing and other business conversations.", Briefcase],
] as const;

function Email() {
  return <a href={`mailto:${contactEmail}`}>{contactEmail}</a>;
}

const privacy = [
  ["account", "Sign-in and profile", <>Wisnip uses Google sign-in through Supabase Auth. Wisnip receives account information that can include your email address, name and profile picture. Supabase assigns an account identifier used to associate your activity with your account. You can edit your display name, username and bio in Profile.</>],
  ["activity", "Learning activity", <>Signed-in viewing history can include what you watched, playback position, completion and when progress was last updated. Wisnip uses this information to show your history and resume playback. Saved items, reactions, follows and playback preferences support the corresponding features. Your email, watch history, saved items and preferences are private to your account in the public interface.</>],
  ["storage", "Cookies and browser storage", <>Session cookies keep you signed in. A first-party cookie can indicate that Flow history exists on the device. Local storage keeps appearance preferences and can hold interaction changes awaiting sync. Session storage can remember playback position and where to return after sign-in. IndexedDB stores local Flow history. Clearing site data can remove local progress or preferences and sign you out. Account data stored on the server is managed separately.</>],
  ["community", "Community content", <>Cluster posts, replies and attached images can be publicly visible, including to visitors without an account. Your display name or username and avatar may appear alongside them. Public discussions can be indexed by search engines. Moderation can hide posts from public view while retaining the records for review.</>],
  ["services", "Service providers and analytics", <>Supabase provides authentication, database hosting and storage for uploads such as Cluster images. Google processes sign-in under its own privacy terms. If a profile or post displays an externally hosted image, your browser may connect to the image host. Wisnip's internal analytics use platform records to summarize activity such as viewing, sign-ups and discussion participation.</>],
  ["rights", "Retention, deletion and your rights", <>Account records, learning activity and community content can remain stored after you sign out. For privacy questions or to request access, correction or deletion, email <Email />. Applicable law determines the rights available to you. Include enough information to identify the account or content involved and keep credentials out of your message. Settings supports signing out. Account deletion requests are handled separately.</>],
] as const;

const terms = [
  ["accounts", "Accounts", <>Use an account you are authorized to access and keep your Google account secure. You are responsible for activity you carry out through your Wisnip account. Contact <Email /> if you believe someone else has gained access.</>],
  ["education", "Educational content", <>Wisnip provides content for learning and exploration. Examples and simulations may simplify real-world conditions. Check important details against appropriate sources before relying on them for an assessment or decision.</>],
  ["ownership", "Intellectual property", <>Wisnip and its licensors retain their respective rights in the platform and its educational material. You may access the material through Wisnip for learning. Obtain permission before republishing, distributing or commercially using material unless a license or applicable law allows it.</>],
  ["participation", "Community participation", <>Keep Cluster posts and replies relevant to the discussion. Treat others with respect and share only content and images you have permission to share. Avoid publishing private information about yourself or another person.</>],
  ["conduct", "Prohibited behaviour", <>Do not post harassment, threats, spam, impersonation or unlawful or infringing material. Do not attempt to access another person's account, bypass platform restrictions, distribute malicious code or disrupt the service.</>],
  ["contributions", "Your contributions", <>You retain any rights you hold in your contributions. By posting, you give Wisnip permission to store, display and moderate that content as needed to operate Clusters. Public posts can be read and shared by others.</>],
  ["termination", "Moderation and account access", <>Wisnip may hide content or restrict, suspend or terminate account access for violations of these terms, security concerns or legal requirements. You can ask about a moderation or account decision at <Email />.</>],
  ["liability", "Availability and liability", <>Content and features may change or become unavailable. To the extent permitted by applicable law, Wisnip provides the service as available and limits liability for indirect losses arising from use of the service. Any rights or remedies that apply by law remain in effect.</>],
] as const;

const policyDate = <time dateTime="2026-12-10">10 December 2026</time>;

function Policy({ sections }: { sections: typeof privacy | typeof terms }) {
  return <div className="wp-policy-layout">
    <aside className="wp-policy-aside">
      <nav className="wp-policy-toc" aria-label="On this page">
        <h2>On this page</h2>
        <ol>{sections.map(([id, label], index) => <li key={id}>
          <a href={`#${id}`}><span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>{label}</a>
        </li>)}</ol>
      </nav>
    </aside>
    <div className="wp-policy-body">
      {sections.map(([id, label, content], index) => <section key={id} aria-labelledby={id}>
        <h2 id={id} tabIndex={-1}><span className="wp-policy-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>{label}</h2>
        <p>{content}</p>
      </section>)}
    </div>
  </div>;
}

export default function Information({ loaderData: { page } }: Route.ComponentProps) {
  const slug = page.path.slice(1);
  const eyebrow = slug === "about" ? "About Wisnip" : slug === "contact" ? "Contact" : "Legal";
  const lede = page.path === "/about" ? brandDefinition : page.path === "/contact"
    ? "Have a question about Wisnip, feedback on a lesson or an idea for working together? Send us an email."
    : page.description;
  return <article className={"wp-wrap wp-info wp-info-" + slug} aria-labelledby="information-title">
    <header className="wp-info-hero">
      <p className="wp-kicker">{eyebrow}</p>
      <h1 id="information-title">{page.title}</h1>
      <p className="wp-info-lede">{lede}</p>
      {(page.path === "/privacy" || page.path === "/terms") && <p className="wp-info-meta">Last updated {policyDate}</p>}
    </header>
    {page.path === "/about" && <>
      <div className="wp-info-story">
        <p>We start with what makes an idea worth understanding. A visual explanation can show a pattern, an interaction can let you test it, and a story can give it context. The aim is to help you see why an idea works and stay curious about where it leads.</p>
        <p>The name Wisnip brings together <em lang="de">Wissen</em>, German for knowledge, and <em>Snip</em>. A small piece of knowledge can be the starting point for a larger question.</p>
      </div>
      <section className="wp-info-section" aria-labelledby="explore-wisnip">
        <div className="wp-info-section-head"><h2 id="explore-wisnip">Explore Wisnip</h2></div>
        <div className="wp-info-card-grid">{experiences.map(([path, label, description, Icon]) => <Link className="wp-info-card" key={path} to={path}>
          <span className="wp-info-card-icon" aria-hidden="true"><Icon size={20} strokeWidth={1.75}/></span>
          <span className="wp-info-card-copy"><strong>{label}</strong><span>{description}</span></span>
          <ArrowRight className="wp-info-card-arrow" size={18} aria-hidden="true"/>
        </Link>)}</div>
      </section>
      <div className="wp-info-closing">
        <p>Take one question at a time. Follow the connections that interest you and return to the ideas you want to understand more deeply.</p>
      </div>
    </>}
    {page.path === "/contact" && <>
      <section className="wp-contact-channels" aria-label="Ways to reach Wisnip">
        <a className="wp-contact-channel wp-contact-channel-primary" href={`mailto:${contactEmail}`}>
          <span className="wp-info-card-icon" aria-hidden="true"><Mail size={20} strokeWidth={1.75}/></span>
          <span className="wp-contact-channel-copy"><small>Email</small><strong>{contactEmail}</strong></span>
          <ArrowUpRight size={18} aria-hidden="true"/>
        </a>
        <a className="wp-contact-channel" href={instagramUrl} target="_blank" rel="noopener noreferrer">
          <span className="wp-info-card-icon" aria-hidden="true"><InstagramMark/></span>
          <span className="wp-contact-channel-copy"><small>Instagram</small><strong>@wisnip.in</strong></span>
          <ArrowUpRight size={18} aria-hidden="true"/>
        </a>
      </section>
      <section className="wp-info-section" aria-labelledby="enquiry-types">
        <div className="wp-info-section-head"><h2 id="enquiry-types">What you can write to us about</h2></div>
        <div className="wp-info-topic-grid">{enquiries.map(([title, description, Icon]) => <div className="wp-info-topic" key={title}>
          <span className="wp-info-card-icon" aria-hidden="true"><Icon size={19} strokeWidth={1.75}/></span>
          <div><h3>{title}</h3><p>{description}</p></div>
        </div>)}</div>
      </section>
    </>}
    {page.path === "/privacy" && <Policy sections={privacy}/>}
    {page.path === "/terms" && <Policy sections={terms}/>}
    <footer className="wp-info-footer">
      <nav aria-label="More about Wisnip" className="wp-info-footer-links">
        <ul>{informationPages.filter(item => item.path !== page.path).map(item => <li key={item.path}>
          <Link to={item.path}>{item.title}<ArrowRight size={15} aria-hidden="true"/></Link>
        </li>)}</ul>
      </nav>
      <InstagramLink />
    </footer>
  </article>;
}
