import { Suspense, useEffect, useState, type ReactNode } from "react";
import { Await, Link, useFetcher, useLocation } from "react-router";
import type { Publication } from "../catalogue/published.server";
import { Trash2 } from "lucide-react";
import { Modal, usePlatform } from "../routes/public/layout";
import { contentHref } from "./links";
import { Social, type Reaction } from "./ui";

export type Discussion = {
  id: string;
  user_id: string;
  parent_id: string | null;
  content_id: string | null;
  at_seconds: number | null;
  body: string;
  image_url: string | null;
  created_at: string;
  author: string;
  avatar: string | null;
  likes: number;
};

// UTC keeps server and client output identical (no hydration mismatch).
const postDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function ClusterPost({
  post,
  reactions,
  references,
  authorAction,
  showType = false,
}: {
  post: Discussion;
  reactions: Reaction[];
  references: Publication[] | Promise<Publication[]>;
  authorAction?: ReactNode;
  showType?: boolean;
}) {
  const url = "/clusters/" + post.id;
  const { user } = usePlatform();
  const location = useLocation();
  const deletion = useFetcher<{ ok?: boolean; error?: string }>();
  const [confirming, setConfirming] = useState(false);
  const [removed, setRemoved] = useState(false);
  const busy = deletion.state !== "idle";
  const kind = post.parent_id ? "response" : "Snip";
  useEffect(() => {
    if (deletion.state === "idle" && deletion.data?.ok) {
      setConfirming(false);
      setRemoved(true);
    }
  }, [deletion.state, deletion.data]);
  const seconds = post.at_seconds ?? 0;
  if (removed) return null;
  return (
    <article className="wp-post">
      <span className="wp-avatar" aria-hidden="true">
        {Array.from(post.author.trim())[0]?.toUpperCase() || "?"}
      </span>
      <div>
        <div className="wp-post-heading">
          <strong>{post.author}</strong>
          {showType && (
            <span className="wp-date">{post.parent_id ? "Reply" : "Post"}</span>
          )}
          <Link className="wp-date" to={url}>
            <time dateTime={post.created_at} title={new Date(post.created_at).toUTCString()}>
              {postDate.format(new Date(post.created_at))}
            </time>
          </Link>
          {authorAction}
          {user?.id === post.user_id && (
            <button
              type="button"
              className="wp-post-delete"
              aria-label={`Delete ${kind}`}
              title={`Delete ${kind}`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="wp-prose">{post.body}</p>
        {post.image_url &&
          (/^https:\/\//.test(post.image_url) ||
            post.image_url === "/cluster-image/" + post.id) && (
            <img
              className="wp-post-image"
              src={post.image_url}
              loading="lazy"
              alt="Image attached to discussion"
            />
          )}
        {post.content_id && (
          <Suspense fallback={null}>
            <Await
              resolve={references}
              errorElement={
                <span role="status">Linked content is unavailable.</span>
              }
            >
              {(entries: Publication[]) => {
                const reference = entries.find(
                  (entry) => entry.id === post.content_id,
                );
                return (
                  reference && (
                    <Link
                      className="wp-reference"
                      to={contentHref(reference, seconds)}
                    >
                      {reference.metadata.title}
                      {post.at_seconds !== null &&
                        " · " +
                          Math.floor(seconds / 60) +
                          ":" +
                          String(seconds % 60).padStart(2, "0")}
                    </Link>
                  )
                );
              }}
            </Await>
          </Suspense>
        )}
        {confirming && (
          <Modal
            title={`Delete ${kind}?`}
            variant="confirm"
            close={() => {
              if (!busy) setConfirming(false);
            }}
          >
            <p className="wp-auth-reason">
              This {kind} and all its responses will be permanently deleted.
              This action cannot be undone.
            </p>
            {deletion.data?.error && <p role="alert">{deletion.data.error}</p>}
            <div className="wp-dialog-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="wp-danger"
                disabled={busy}
                onClick={() =>
                  deletion.submit(
                    {
                      intent: "delete-post",
                      target: post.id,
                      leave: location.pathname === url ? "on" : "",
                    },
                    { method: "post", action: "/public-action" },
                  )
                }
              >
                {busy ? "Deleting…" : `Delete ${kind}`}
              </button>
            </div>
          </Modal>
        )}
        <Social
          id={post.id}
          reactions={reactions}
          url={url}
          discussion={url}
          likes={post.likes}
        />
      </div>
    </article>
  );
}
