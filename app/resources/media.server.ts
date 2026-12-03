export const MEDIA_BUCKET = "wisnip-stage8-media";

export async function readBoundedUpload(request: Request, limit: number): Promise<Buffer> {
  if (Number(request.headers.get("content-length")) > limit)
    throw new Error("File exceeds the upload size limit.");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing upload body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      request.signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("File exceeds the upload size limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}
