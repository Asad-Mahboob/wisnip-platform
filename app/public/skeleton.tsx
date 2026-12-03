export function Skeleton({ variant, label }: {
  variant: "text" | "flow" | "video" | "flow-card" | "subject-carousel";
  label: string;
}) {
  return <div className={`wp-skeleton wp-skeleton-${variant}`} role="status">
    <span className="sr-only">{label}</span>
    {variant === "flow-card" && <div aria-hidden="true">
      <div className="wp-skeleton-identity"><i/><span><i/><i/></span></div>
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
