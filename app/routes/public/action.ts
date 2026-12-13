import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { clusterImages, maxClusterImage } from "../../public/cluster-media";
import { inspectBinaryAsset } from "../../resources/binary-validation";
import { readBoundedUpload } from "../../resources/media.server";
import { avatarImages } from "../../public/avatar-media";
import { data, redirect } from "react-router";
import { z } from "zod";
import { requireVisitor, uuid } from "../../public/data.server";
import type { Route } from "./+types/action";
import { clustersEnabled } from "../../public/features";

const text = (max: number) => z.string().trim().max(max);
const nullableId = z.preprocess((value) => value || null, uuid.nullable());
const image = z.preprocess(
  (value) => value || null,
  z
    .url({ protocol: /^https$/ })
    .max(2048)
    .nullable(),
);
const language = z
  .string()
  .regex(/^(?:off|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*|)$/);
const legacySettings = z.object({
  appearance: z.enum(["system", "light", "dark"]),
  audio: z.boolean(),
  narration: language,
  subtitles: language,
  notifications: z.boolean(),
  privateActivity: z.boolean(),
});
const settingFlag = z.enum(["on", "off"]).transform((value) => value === "on");
const settingsPatch = z
  .object({
    appearance: z.enum(["system", "light", "dark"]).optional(),
    audio: settingFlag.optional(),
    subtitleVisibility: settingFlag.optional(),
    notifyReplies: settingFlag.optional(),
    notifyReactions: settingFlag.optional(),
    notifyReleases: settingFlag.optional(),
    notifyAnnouncements: settingFlag.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined));

export async function action({ request }: Route.ActionArgs) {
  if (!validatedMutationOrigin(request))
    return data({ error: "Invalid request origin." }, { status: 403 });
  const { supabase: db, headers, user } = await requireVisitor(request);
  let form: FormData;
  try {
    const bytes = await readBoundedUpload(request, maxClusterImage + 32 * 1024);
    form = await new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type":
          request.headers.get("Content-Type") ??
          "application/x-www-form-urlencoded",
      },
    }).formData();
  } catch {
    return data(
      { error: "Use an image under 5 MB and try again." },
      { status: 400, headers },
    );
  }
  const value = (key: string) => form.get(key) ?? "";
  if (!clustersEnabled && (value("intent") === "post" || value("intent") === "delete-post"))
    return data({ error: "Discussions are not available." }, { status: 404, headers });
  const flag = (key: string) => value(key) === "on";
  try {
    switch (value("intent")) {
      case "like":
      case "save": {
        const target = uuid.parse(value("target"));
        const action = String(value("intent"));
        const result = flag("remove")
          ? await db
              .from("wisnip_reactions")
              .delete()
              .eq("user_id", user.id)
              .eq("target", target)
              .eq("action", action)
          : await db.from("wisnip_reactions").insert({ target, action });
        if (result.error && result.error.code !== "23505") throw result.error;
        break;
      }
      case "follow": {
        const author_id = uuid.parse(value("target"));
        const result = flag("remove")
          ? await db
              .from("wisnip_follows")
              .delete()
              .eq("user_id", user.id)
              .eq("author_id", author_id)
          : await db.from("wisnip_follows").insert({ author_id });
        if (result.error && result.error.code !== "23505") throw result.error;
        break;
      }
      case "post": {
        const parent_id = nullableId.parse(value("parent"));
        let content_id = nullableId.parse(value("content"));
        if (parent_id) {
          const { data: parent, error } = await db
            .from("wisnip_posts")
            .select("content_id")
            .eq("id", parent_id)
            .single();
          if (error) throw error;
          content_id = parent.content_id;
        }
        const post = {
          parent_id,
          content_id,
          subject_id: nullableId.parse(value("subject")),
          topic_id: nullableId.parse(value("topic")),
          body: text(3000).refine(Boolean).parse(value("body")),
          image_url: image.parse(value("image")),
          at_seconds:
            value("seconds") === ""
              ? null
              : z.coerce
                  .number()
                  .int()
                  .min(0)
                  .max(86400)
                  .parse(value("seconds")),
        };
        const file = form.get("file");
        let image_path: string | null = null;
        if (file instanceof File && file.size > 0) {
          if (post.image_url || file.size > maxClusterImage) {
            return data(
              { error: "Attach one image under 5 MB or provide an image URL." },
              { status: 400, headers },
            );
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          let asset;
          try {
            asset = inspectBinaryAsset(file.name, file.type, bytes);
          } catch {
            return data(
              { error: "Choose a valid PNG, JPEG or WebP image." },
              { status: 400, headers },
            );
          }
          if (
            !["image/png", "image/jpeg", "image/webp"].includes(asset.mimeType)
          ) {
            return data(
              { error: "Choose a valid PNG, JPEG or WebP image." },
              { status: 400, headers },
            );
          }
          image_path = user.id + "/" + crypto.randomUUID() + "." + asset.format;
          const upload = await db.storage
            .from(clusterImages)
            .upload(image_path, bytes, { contentType: asset.mimeType });
          if (upload.error) throw upload.error;
        }
        const { error } = await db
          .from("wisnip_posts")
          .insert({ ...post, image_path });
        if (error) {
          if (image_path)
            await db.storage.from(clusterImages).remove([image_path]);
          throw error;
        }
        break;
      }
      case "delete-post": {
        const target = uuid.parse(value("target"));
        const { data: deleted, error } = await db
          .from("wisnip_posts")
          .delete()
          .eq("id", target)
          .eq("user_id", user.id)
          .select("id, image_path")
          .maybeSingle();
        if (error) throw error;
        if (!deleted)
          return data(
            {
              error: "This discussion is unavailable or you cannot delete it.",
            },
            { status: 404, headers },
          );
        if (deleted.image_path?.startsWith(user.id + "/")) {
          try {
            await db.storage.from(clusterImages).remove([deleted.image_path]);
          } catch {
            /* Post deletion succeeded; storage cleanup can be retried separately. */
          }
        }
        if (flag("leave")) return redirect("/clusters", { headers });
        break;
      }
      case "history": {
        const { error } = await db.from("wisnip_history").upsert({
          user_id: user.id,
          entry_id: uuid.parse(value("target")),
          revision_id: uuid.parse(value("revision")),
          seconds: z.coerce.number().min(0).max(86400).parse(value("seconds")),
          completed: flag("completed"),
          updated_at: new Date().toISOString(),
        });
        if (error) throw error;
        break;
      }
      case "profile": {
        const profile = {
          user_id: user.id,
          display_name: text(100).parse(value("name")),
          bio: text(500).parse(value("bio")),
          username: z
            .preprocess(
              (input) => input || null,
              z
                .string()
                .regex(/^[a-z0-9_]{3,30}$/)
                .nullable(),
            )
            .parse(value("username")),
        };
        const file = form.get("file");
        if (!(file instanceof File) || file.size === 0) {
          const result = await db.from("wisnip_profiles").upsert(profile);
          if (result.error) throw result.error;
          break;
        }
        if (file.size > maxClusterImage)
          return data(
            { error: "Choose an image up to 5 MB." },
            { status: 400, headers },
          );
        const bytes = new Uint8Array(await file.arrayBuffer());
        let asset;
        try {
          asset = inspectBinaryAsset(file.name, file.type, bytes);
        } catch {
          return data(
            { error: "Choose a valid PNG, JPEG or WebP image." },
            { status: 400, headers },
          );
        }
        if (
          !["image/png", "image/jpeg", "image/webp"].includes(asset.mimeType)
        ) {
          return data(
            { error: "Choose a valid PNG, JPEG or WebP image." },
            { status: 400, headers },
          );
        }
        const bucket = db.storage.from(avatarImages);
        const { data: previous, error: readError } = await db
          .from("wisnip_profiles")
          .select("avatar")
          .eq("user_id", user.id)
          .maybeSingle();
        if (readError) throw readError;
        const path = user.id + "/" + crypto.randomUUID() + "." + asset.format;
        const upload = await bucket.upload(path, bytes, {
          contentType: asset.mimeType,
        });
        if (upload.error) throw upload.error;
        const { error } = await db
          .from("wisnip_profiles")
          .upsert({ ...profile, avatar: "storage:" + path });
        if (error) {
          await bucket.remove([path]);
          throw error;
        }
        const prefix = "storage:" + user.id + "/";
        const oldFile = previous?.avatar?.startsWith(prefix)
          ? previous.avatar.slice(prefix.length)
          : "";
        if (/^[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$/.test(oldFile))
          await bucket.remove([user.id + "/" + oldFile]);
        break;
      }
      case "settings": {
        const { error } = await db.from("wisnip_profiles").upsert({
          user_id: user.id,
          settings: legacySettings.parse({
            appearance: value("appearance"),
            audio: flag("audio"),
            narration: value("narration"),
            subtitles: value("subtitles"),
            notifications: flag("notifications"),
            privateActivity: flag("privateActivity"),
          }),
        });
        if (error) throw error;
        break;
      }
      case "preference": {
        const patch = settingsPatch.parse({
          appearance: form.get("appearance") ?? undefined,
          audio: form.get("audio") ?? undefined,
          subtitleVisibility: form.get("subtitles") ?? undefined,
          notifyReplies: form.get("notifyReplies") ?? undefined,
          notifyReactions: form.get("notifyReactions") ?? undefined,
          notifyReleases: form.get("notifyReleases") ?? undefined,
          notifyAnnouncements: form.get("notifyAnnouncements") ?? undefined,
        });
        const { error } = await db.rpc("wisnip_update_preferences", {
          p_patch: patch,
        });
        if (error) throw error;
        break;
      }
      default:
        return data({ error: "Invalid action." }, { status: 400, headers });
    }
    return data({ ok: true }, { headers });
  } catch (error) {
    const message =
      error instanceof z.ZodError
        ? "Check the submitted values and try again."
        : typeof error === "object" &&
            error &&
            "code" in error &&
            error.code === "23505"
          ? "This username is already in use."
          : "The change could not be saved. Try again.";
    return data({ error: message }, { status: 400, headers });
  }
}
