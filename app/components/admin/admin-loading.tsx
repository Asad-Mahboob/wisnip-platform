import { adminPage, adminSurface } from "./management-ui";

const bar = "rounded bg-soft motion-safe:animate-pulse";

export function AdminPlaceholder({ variant, label }: {
  variant: "dashboard" | "cards" | "list" | "studio" | "resources" | "editor" | "preview";
  label: string;
}) {
  const lines = (count: number) => Array.from({ length: count }, (_, index) =>
    <div key={index} className={bar + (index % 2 ? " h-3 w-2/3" : " h-4 w-1/2")} />);
  return <div role="status" aria-label={label}
    className={variant === "preview" ? "h-full bg-surface p-3" : adminPage}>
    <div aria-hidden="true">
      {variant === "preview" ? <div className={bar + " h-full min-h-40 w-full"} /> : <>
        <div className={bar + " mb-2 h-8 w-44"} />
        <div className={bar + " mb-5 h-4 w-56 max-w-full"} />
        {variant === "studio" || variant === "resources" ? <>
          <div className="grid min-h-[290px] grid-cols-3 gap-3">
            <div className={adminSurface + " space-y-4 p-4"}>{lines(8)}</div>
            <div className={adminSurface + " col-span-2 p-3"}><div className={bar + " h-full min-h-64"} /></div>
          </div>
          <div className={adminSurface + " mt-3 space-y-4 p-4"}>{lines(4)}</div>
        </> : variant === "editor" ? <div className={adminSurface + " max-w-3xl space-y-6 p-5"}>
          {lines(6)}
        </div> : variant === "list" ? <div className={adminSurface + " divide-y divide-border"}>
          {Array.from({ length: 6 }, (_, index) => <div key={index} className="flex h-[82px] items-center gap-4 p-4">
            <div className={bar + " size-10 shrink-0"} /><div className="flex-1 space-y-2">{lines(2)}</div>
          </div>)}
        </div> : <div className={"grid gap-4 " + (variant === "dashboard" ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-6" : "sm:grid-cols-2 xl:grid-cols-3")}>
          {Array.from({ length: 6 }, (_, index) => <div key={index} className={adminSurface + " space-y-3 p-4"}>
            {variant === "cards" && <div className={bar + " aspect-video"} />}{lines(2)}
          </div>)}
          {variant === "dashboard" && Array.from({ length: 4 }, (_, index) =>
            <div key={"activity-" + index} className={adminSurface + " col-span-2 space-y-4 p-4 xl:col-span-3"}>{lines(4)}</div>)}
        </div>}
      </>}
    </div>
  </div>;
}
