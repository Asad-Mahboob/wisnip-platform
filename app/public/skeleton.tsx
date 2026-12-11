import type { ReactNode } from "react";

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

const blocks = (count: number) => Array.from({ length: count }, (_, index) => <i className="wp-skeleton-block" key={index}/>);

function HeadingPlaceholder({ className = "wp-heading" }: { className?: string }) {
  return <header className={className}><i className="wp-skeleton-block wp-skeleton-title"/></header>;
}

function HeroPlaceholder({ className = "" }: { className?: string }) {
  return <div className={"wp-hero " + className}><div className="wp-hero-copy wp-skeleton-copy">
    {blocks(1)}<i className="wp-skeleton-block wp-skeleton-hero-title"/>{blocks(3)}
  </div></div>;
}

function CardPlaceholders() {
  return <div className="wp-grid">{Array.from({ length: 4 }, (_, index) =>
    <div className="wp-card" key={index}>
      <div className="wp-art-placeholder wp-skeleton-block"/>
      <div className="wp-card-caption wp-skeleton-copy">{blocks(2)}</div>
    </div>)}</div>;
}

export function LibraryRowsSkeleton() {
  return <div className="wp-library-list" role="status" aria-label="Loading Library entries">
    {[0, 1, 2].map(row => <div className="wp-library-entry wp-library-placeholder" key={row} aria-hidden="true">
      <span>{blocks(3)}</span>
    </div>)}
  </div>;
}

export function ShelfSkeleton({ label }: { label: string }) {
  return <section className="wp-journeys-shelf" role="status" aria-label={label}>
    <div aria-hidden="true"><HeadingPlaceholder/><CardPlaceholders/></div>
  </section>;
}

export function CardsSkeleton({ label }: { label: string }) {
  return <div role="status" aria-label={label}><div aria-hidden="true"><CardPlaceholders/></div></div>;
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
        <HeroPlaceholder/><section className="wp-shelf"><HeadingPlaceholder/><CardPlaceholders/></section>
      </div></div>;
      break;
    case "flow":
      return <section className="wp-wrap wp-flow" aria-label="Loading Flow">
        <header className="wp-flow-discovery"><Skeleton variant="subject-carousel" label="Loading subjects"/></header>
        <div className="wp-flow-list"><Skeleton variant="flow-card" label="Loading Summary and Exploration"/></div>
      </section>;
    case "journeys":
      label = pathname === "/journeys" ? "Loading Journeys" : "Loading Journey";
      body = pathname === "/journeys" ? <section className="wp-wrap wp-journeys">
        <HeadingPlaceholder className="wp-journeys-header"/>
        <div className="wp-journeys-toolbar"><div className="wp-tabs wp-skeleton-fields">{blocks(4)}</div></div>
        {(!params.has("view") || params.get("view") === "featured") && !Number(params.get("page")) &&
          <HeroPlaceholder className="wp-cinematic wp-journeys-feature"/>}
        <section className="wp-journeys-shelf"><HeadingPlaceholder/><CardPlaceholders/></section>
      </section> : <article className="wp-wrap wp-journey-detail">
        <div className="wp-journey-back wp-skeleton-copy">{blocks(1)}</div>
        <HeroPlaceholder className="wp-cinematic wp-journey-hero"/>
        <section className="wp-journey-watch"><HeadingPlaceholder/><div className="wp-journey-watch-cover wp-skeleton-block"/></section>
      </article>;
      break;
    case "clusters":
      label = pathname === "/clusters" ? "Loading Clusters" : "Loading discussion";
      body = <section className="wp-wrap wp-discussions"><HeadingPlaceholder/>
        {pathname === "/clusters" ? <><div className="wp-tabs wp-skeleton-fields">{blocks(3)}</div>
          <div className="wp-filters wp-skeleton-fields">{blocks(3)}</div></> :
          <article className="wp-post"><i className="wp-avatar wp-skeleton-block"/><div className="wp-skeleton-copy">{blocks(3)}</div></article>}
        <div className="wp-composer"><i className="wp-skeleton-block wp-skeleton-composer"/>{blocks(1)}</div>
        {[0, 1].map(index => <article className="wp-post" key={index}>
          <i className="wp-avatar wp-skeleton-block"/><div className="wp-skeleton-copy">{blocks(3)}</div>
        </article>)}
      </section>;
      break;
    case "library":
      return <section className="wp-wrap wp-library">
        <div aria-hidden="true"><HeadingPlaceholder/><div className="wp-filters wp-skeleton-fields">{blocks(4)}</div>
          <HeadingPlaceholder/></div><LibraryRowsSkeleton/>
      </section>;
    case "profile":
      label = "Loading Profile";
      body = <section className="wp-wrap wp-personal"><HeadingPlaceholder/>
        <div className="wp-profile"><i className="wp-avatar wp-skeleton-block"/><div className="wp-skeleton-copy">{blocks(2)}</div></div>
        <div className="wp-panel wp-skeleton-copy">{blocks(1)}</div>
        <HeadingPlaceholder/><div className="wp-skeleton-copy">{blocks(1)}</div>
        <HeadingPlaceholder/><CardPlaceholders/>
      </section>;
      break;
    case "settings":
      label = "Loading Settings";
      body = <section className="wp-wrap wp-personal"><HeadingPlaceholder/>
        <div className="wp-skeleton-copy">{blocks(4)}</div>
        <div className="wp-form wp-skeleton-form">{blocks(9)}</div>
      </section>;
      break;
    case "notifications":
      label = "Loading Notifications";
      body = <section className="wp-wrap wp-personal"><HeadingPlaceholder/>
        <div className="wp-panel wp-skeleton-copy">{blocks(5)}</div>
      </section>;
      break;
    case "sign-in":
      label = "Loading sign in";
      body = <section className="wp-wrap wp-signin"><HeadingPlaceholder/><div className="wp-sign-card wp-skeleton-copy">{blocks(4)}</div></section>;
      break;
    default:
      return null;
  }
  return <div role="status" aria-label={label}><div aria-hidden="true">{body}</div></div>;
}
