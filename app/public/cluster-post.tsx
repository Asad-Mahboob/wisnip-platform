import { Suspense, type ReactNode } from "react";
import { Await, Link } from "react-router";
import type { Publication } from "../catalogue/published.server";
import { contentHref } from "./links";
import { Avatar, Social, type Reaction } from "./ui";

export type Discussion = { id: string; user_id: string; parent_id: string | null; content_id: string | null;
  at_seconds: number | null; body: string; image_url: string | null; created_at: string; author: string; avatar: string | null; likes: number };

export function ClusterPost({ post, reactions, references, authorAction, showType = false }: {
  post: Discussion; reactions: Reaction[]; references: Publication[] | Promise<Publication[]>; authorAction?: ReactNode; showType?: boolean;
}) {
  const url = "/clusters/" + post.id;
  const seconds = post.at_seconds ?? 0;
  return <article className="wp-post">
    <Avatar name={post.author} image={post.avatar}/>
    <div>
      <div className="wp-post-heading"><strong>{post.author}</strong>
        {showType && <span className="wp-date">{post.parent_id ? "Reply" : "Post"}</span>}
        <Link className="wp-date" to={url}><time dateTime={post.created_at}>{post.created_at.slice(0, 10)}</time></Link>
        {authorAction}
      </div>
      <p className="wp-prose">{post.body}</p>
      {post.image_url && (/^https:\/\//.test(post.image_url) || post.image_url === "/cluster-image/" + post.id) &&
        <img className="wp-post-image" src={post.image_url} loading="lazy" alt="Image attached to discussion"/>}
      {post.content_id && <Suspense fallback={null}>
        <Await resolve={references} errorElement={<span role="status">Linked content is unavailable.</span>}>
          {(entries: Publication[]) => {
            const reference = entries.find(entry => entry.id === post.content_id);
            return reference && <Link className="wp-reference" to={contentHref(reference, seconds)}>{reference.metadata.title}
              {post.at_seconds !== null && " · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")}</Link>;
          }}
        </Await>
      </Suspense>}
      <Social id={post.id} reactions={reactions} url={url} discussion={url} likes={post.likes}/>
    </div>
  </article>;
}

