import type { PublicDb } from "./data.server";

export const avatarImages = "wisnip-profile-avatars";

export function avatarUrl(db: PublicDb, value?: string | null) {
  if (!value?.startsWith("storage:")) return value;
  const path = value.slice(8);
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$/.test(path)) return null;
  return db.storage.from(avatarImages).getPublicUrl(path).data.publicUrl;
}
