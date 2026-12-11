import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft, Search } from "lucide-react";
import { informationPages } from "./information";

/*
 * Loading placeholders.
 *
 * Placeholders are built from the destination's own containers and
 * typography (`wp-card`, `wp-post`, `wp-library-entry` and so on), so every
 * block takes the size of the content that replaces it. Text placeholders are
 * lines inside the real text element, sized in `em`, so they follow that
 * element's font size and line height. What is already known (page titles,
 * tabs, static descriptions and controls) is rendered as itself; only content
 * that is genuinely loading is a placeholder. Blocks are the Edition's text
 * colour at low strength, so they read in light and dark Editions alike.
 */

/** True once `key` has stayed the same, and non-null, for `delay` ms. */
export function useDelayedFlag(key: string | null, delay: number) {
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) {
      setReady(null);
      return;
    }
    const timer = window.setTimeout(() => setReady(key), delay);
    return () => window.clearTimeout(timer);
  }, [key, delay]);
  return key !== null && ready === key;
}

/** A text-line placeholder; takes the size of its text element. */
function Line({ width = "100%" }: { width?: string }) {
  return <i className="wp-skeleton-block wp-sk-line" style={{ width }}/>;
}

function Block({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <i className={"wp-skeleton-block " + className} style={style}/>;
}

export function Skeleton({ variant, label }: {
  variant: "text" | "flow" | "video" | "flow-card" | "subject-carousel" | "exploration";
  label: string;
}) {
  return <div className={`wp-skeleton wp-skeleton-${variant}`} role="status">
    <span className="sr-only">{label}</span>
    {variant === "flow-card" && <div aria-hidden="true">
      <div className="wp-flow-book-header"><div className="wp-skeleton-identity"><i/><span><i/><i/></span></div></div>
      <div className="wp-flow-pages">
        <div className="wp-skeleton-summary"/>
        <div className="wp-flow-right-page wp-skeleton-exploration"/>
      </div>
      <div className="wp-skeleton-caption"><i/><i/></div>
    </div>}
    {variant === "subject-carousel" && <div className="wp-skeleton-subject-strip" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map(item => <span key={item}><i/><i/></span>)}
    </div>}
    {variant === "text" && <div aria-hidden="true"><i/><i/><i/><i/></div>}
  </div>;
}

const widths = ["72%", "58%", "84%", "64%", "76%", "52%"];

function CardPlaceholders({ count = 4 }: { count?: number }) {
  return <div className="wp-grid">{Array.from({ length: count }, (_, index) =>
    <div className="wp-card wp-sk-card" key={index}>
      <Block className="wp-art-placeholder"/>
      <div className="wp-card-caption">
        <span className="wp-kicker"><Line width="4.5em"/></span>
        <h3><Line width={widths[index % widths.length]}/></h3>
      </div>
    </div>)}</div>;
}

function FlowEntryPlaceholders({ count = 2 }: { count?: number }) {
  return <div className="wp-grid">{Array.from({ length: count }, (_, index) =>
    <div className="wp-flow-entry wp-sk-card" key={index}>
      <Block className="wp-flow-avatar"/>
      <span className="wp-flow-entry-copy">
        <strong><Line width={widths[index % widths.length]}/></strong>
        <small><Line width="9em"/></small>
      </span>
    </div>)}</div>;
}

function LibraryEntryPlaceholders({ count = 6 }: { count?: number }) {
  return <ul className="wp-library-list" aria-hidden="true">{Array.from({ length: count }, (_, index) =>
    <li key={index}><div className="wp-library-entry wp-sk-card">
      <span className="wp-library-entry-copy">
        <span className="wp-library-meta"><Line width="5.5em"/></span>
        <strong><Line width={widths[index % widths.length]}/></strong>
      </span>
    </div></li>)}</ul>;
}

function PostPlaceholders({ count = 3 }: { count?: number }) {
  return <>{Array.from({ length: count }, (_, index) =>
    <div className="wp-post wp-sk-post" key={index}>
      <Block className="wp-avatar"/>
      <div>
        <div className="wp-post-heading"><strong><Line width="7em"/></strong><span className="wp-date"><Line width="5em"/></span></div>
        <p className="wp-prose"><Line width={widths[index % widths.length]}/><Line width={widths[(index + 2) % widths.length]}/></p>
        <div className="wp-social wp-sk-social"><Block/><Block/><Block/><Block/></div>
      </div>
    </div>)}</>;
}

function ComposerPlaceholder() {
  return <div className="wp-composer wp-sk-composer"><Block className="wp-sk-field"/></div>;
}

/** A page's opening heading: rendered as itself, because it is already known. */
function Title({ children, lead, className = "wp-heading" }: { children: ReactNode; lead?: ReactNode; className?: string }) {
  return <header className={className}><h1>{children}</h1>{lead && <p className="wp-heading-lead">{lead}</p>}</header>;
}

function Crumb({ children }: { children: ReactNode }) {
  return <span className="wp-sk-crumb"><ChevronLeft size={16} aria-hidden="true"/> {children}</span>;
}

export function LibraryRowsSkeleton() {
  return <div role="status" aria-label="Loading Library entries"><LibraryEntryPlaceholders/></div>;
}

export function ShelfSkeleton({ label }: { label: string }) {
  return <section className="wp-journeys-shelf" role="status" aria-label={label}>
    <div aria-hidden="true"><h2><Line width="9em"/></h2><CardPlaceholders/></div>
  </section>;
}

export function CardsSkeleton({ label }: { label: string }) {
  return <div role="status" aria-label={label}><div aria-hidden="true"><CardPlaceholders/></div></div>;
}

const journeyTabs = [["featured", "Featured"], ["movies", "Movies"], ["series", "Series"], ["latest", "Latest Releases"]];
const settingsSections = [["Account and security", 2], ["Appearance", 1], ["Playback", 2], ["Notifications", 4], ["Privacy", 2]] as const;

function ShelfHeader({ title }: { title: string }) {
  return <header><h2>{title}</h2><span className="wp-sk-browse">Browse</span></header>;
}

export function PublicPageSkeleton({ pathname, search }: { pathname: string; search: string }) {
  let body: ReactNode;
  const params = new URLSearchParams(search);
  const section = pathname.split("/")[1];
  let label = "Loading page";
  switch (section) {
    case "":
      label = "Loading Home";
      body = <div className="wp-editorial"><div className="wp-wrap">
        <section className="wp-hero wp-sk-hero"><div className="wp-hero-copy">
          <span className="wp-kicker"><Line width="8em"/></span>
          <h1><Line width="88%"/><Line width="54%"/></h1>
          <p><Line width="92%"/><Line width="70%"/></p>
          <div className="wp-hero-actions"><Block className="wp-sk-button"/></div>
        </div></section>
        <section className="wp-shelf"><ShelfHeader title="Featured Flows"/><FlowEntryPlaceholders/></section>
        <section className="wp-shelf"><ShelfHeader title="From the Library"/>
          <ul className="wp-home-library-grid">{[0, 1, 2, 3].map(item =>
            <li key={item}><div className="wp-home-library-card wp-sk-card">
              <span className="wp-home-library-type"><Line width="5.5em"/></span>
              <span className="wp-home-library-title"><Line width={widths[item]}/></span>
            </div></li>)}</ul>
        </section>
      </div></div>;
      break;
    case "flow":
      return <section className="wp-wrap wp-flow" aria-label="Loading Flow">
        <header className="wp-flow-discovery"><Skeleton variant="subject-carousel" label="Loading subjects"/></header>
        <div className="wp-flow-list"><Skeleton variant="flow-card" label="Loading Summary and Exploration"/></div>
      </section>;
    case "journeys": {
      if (pathname === "/journeys" || pathname === "/journeys/") {
        label = "Loading Journeys";
        const tab = params.get("view") ?? "featured";
        body = <section className="wp-wrap wp-journeys">
          <Title className="wp-journeys-header">Journeys</Title>
          <div className="wp-journeys-toolbar">
            <nav className="wp-tabs">{journeyTabs.map(([id, title]) =>
              <a key={id} aria-current={tab === id ? "page" : undefined}>{title}</a>)}</nav>
            <details className="wp-journeys-filters"><summary tabIndex={-1}>Filters</summary></details>
          </div>
          <section className="wp-journeys-shelf"><h2><Line width="9em"/></h2><CardPlaceholders/></section>
        </section>;
      } else {
        label = "Loading Journey";
        body = <article className="wp-wrap wp-journey-detail">
          <span className="wp-journey-back">← Journeys</span>
          <div className="wp-hero wp-cinematic wp-journey-hero wp-sk-hero"><div className="wp-hero-copy">
            <span className="wp-kicker">Wisnip Journeys</span>
            <h1><Line width="70%"/></h1>
            <p><Line width="92%"/><Line width="64%"/></p>
            <div className="wp-journey-cta"><Block className="wp-sk-button"/></div>
          </div></div>
          <section className="wp-journey-watch"><h2><Line width="12em"/></h2><Block className="wp-sk-video"/></section>
        </article>;
      }
      break;
    }
    case "clusters":
      if (pathname === "/clusters" || pathname === "/clusters/") {
        label = "Loading Clusters";
        body = <section className="wp-wrap wp-discussions">
          <Title lead="Ask questions and talk through ideas from Flows and Journeys with other learners.">Clusters</Title>
          <div className="wp-filters"><Block className="wp-sk-select"/><Block className="wp-sk-select"/></div>
          <ComposerPlaceholder/>
          <PostPlaceholders/>
        </section>;
      } else {
        label = "Loading discussion";
        body = <section className="wp-wrap wp-discussions">
          <nav className="wp-breadcrumbs"><Crumb>All discussions</Crumb></nav>
          <PostPlaceholders count={1}/>
          <h2 className="wp-replies-heading">Replies</h2>
          <ComposerPlaceholder/>
          <PostPlaceholders count={2}/>
        </section>;
      }
      break;
    case "library":
      if (pathname === "/library" || pathname === "/library/") {
        label = "Loading Library";
        const query = params.get("q")?.trim();
        const page = Number(params.get("page")) || 0;
        body = <section className="wp-wrap wp-library wp-refined-library">
          <header className="wp-library-intro">
            <Title>Library</Title>
            <p>Explore definitions, concepts and laws through interactive entries.</p>
            <div className="wp-library-search">
              <div className="wp-library-search-field"><Search size={18} aria-hidden="true"/>
                <span className="wp-sk-placeholder">{query || "Search concepts, laws and formulas"}</span></div>
              <span className="wp-button wp-primary">Search</span>
            </div>
          </header>
          <div className="wp-library-results-heading">
            <h2>{query ? "Results for “" + query + "”" : page === 0 ? "Recently added" : "Library entries"}</h2>
          </div>
          <LibraryEntryPlaceholders/>
        </section>;
      } else {
        label = "Loading Library entry";
        body = <article className="wp-wrap wp-library-page">
          <header className="wp-library-page-header">
            <Crumb>Library</Crumb><span aria-hidden="true">/</span>
            <h1><Line width="8em"/></h1>
          </header>
          <div className="wp-library-page-production"><Block className="wp-sk-production"/></div>
        </article>;
      }
      break;
    case "subjects":
    case "topics":
      label = "Loading " + (section === "subjects" ? "subject" : "topic");
      body = <section className="wp-wrap wp-hub">
        <nav className="wp-breadcrumbs"><Crumb>Flow</Crumb></nav>
        <header className="wp-hub-header">
          <Block className="wp-flow-avatar"/>
          <header className="wp-heading"><span className="wp-kicker">{section === "subjects" ? "Subject" : "Topic"}</span>
            <h1><Line width="6em"/></h1></header>
        </header>
        <section><h2>Flows</h2><FlowEntryPlaceholders count={4}/></section>
      </section>;
      break;
    case "profile":
      label = "Loading Profile";
      body = <section className="wp-wrap wp-personal wp-profile-page">
        <header className="wp-profile-header">
          <Block className="wp-avatar"/>
          <div className="wp-profile-copy"><h1><Line width="7em"/></h1><p className="wp-profile-handle"><Line width="6em"/></p></div>
        </header>
        <section className="wp-learning"><div><h2>Learning activity</h2><p><Line width="14em"/></p></div></section>
        <div className="wp-segmented">{["History", "Saved", "Cluster activity"].map(item =>
          <button type="button" tabIndex={-1} key={item} aria-pressed={item === "History"}>{item}</button>)}</div>
        <section className="wp-profile-content"><FlowEntryPlaceholders count={2}/></section>
      </section>;
      break;
    case "settings":
      label = "Loading Settings";
      body = <section className="wp-wrap wp-personal wp-settings-page">
        <span className="wp-back-link"><ArrowLeft size={16} aria-hidden="true"/> Profile</span>
        <Title>Settings</Title>
        {settingsSections.map(([title, rows]) =>
          <section className="wp-settings-section" key={title}><h2>{title}</h2>
            {Array.from({ length: rows }, (_, index) => <div className="wp-setting-row" key={index}>
              <div><h3><Line width="9em"/></h3><p><Line width="15em"/></p></div>
              {title !== "Privacy" && <Block className="wp-sk-control"/>}
            </div>)}
          </section>)}
      </section>;
      break;
    case "notifications":
      label = "Loading Notifications";
      body = <section className="wp-wrap wp-personal wp-notifications-page">
        <span className="wp-back-link"><ArrowLeft size={16} aria-hidden="true"/> Profile</span>
        <Title>Notifications</Title>
        <ul className="wp-notification-list wp-sk-notifications">{[0, 1, 2, 3].map(item =>
          <li className="wp-notification" key={item}><div className="wp-notification-main">
            <Block className="wp-notification-icon"/>
            <span className="wp-notification-copy">
              <span className="wp-notification-message"><Line width={widths[item]}/></span>
              <span className="wp-notification-meta"><Line width="4em"/></span>
            </span>
          </div></li>)}</ul>
      </section>;
      break;
    case "sign-in":
      label = "Loading sign in";
      body = <section className="wp-signin wp-wrap"><div><h1>Follow your curiosity.</h1></div>
        <div className="wp-sign-card"><h2>Sign in</h2>
          <p>Save what interests you, pick up where you left off, and join the conversation.</p>
          <Block className="wp-sk-google"/></div></section>;
      break;
    default: {
      const information = informationPages.find(page => page.path === pathname);
      if (!information) return null;
      label = "Loading " + information.title;
      body = <article className="wp-wrap wp-info"><h1>{information.title}</h1>
        <p className="wp-info-lede"><Line width="96%"/><Line width="62%"/></p>
        <p><Line/><Line width="94%"/><Line width="58%"/></p>
        <p><Line width="90%"/><Line width="66%"/></p>
      </article>;
    }
  }
  return <div role="status" aria-label={label} className="wp-sk-page"><div aria-hidden="true">{body}</div></div>;
}
