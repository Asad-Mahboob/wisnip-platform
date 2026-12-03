import { getAssetFormatInfo } from "./asset-formats";

export function inspectBinaryAsset(filename: string, declaredMime: string, bytes: Uint8Array) {
  const info = getAssetFormatInfo(filename);
  if (!info || !bytes.length || bytes.length > 64 * 1024 * 1024)
    throw new Error("Unsupported asset extension or size.");
  if (declaredMime && declaredMime !== "application/octet-stream" && declaredMime !== info.mimeType)
    throw new Error("File extension and MIME type do not match.");
  const starts = (...pattern: number[]) => pattern.every((value, index) => bytes[index] === value);
  const at = (offset: number, value: string) =>
    [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let valid = false;
  switch (info.format) {
    case "glb":
      valid = bytes.length >= 20 && at(0, "glTF") && header.getUint32(4, true) === 2 &&
        header.getUint32(8, true) === bytes.length && at(16, "JSON");
      break;
    case "png": valid = starts(137, 80, 78, 71, 13, 10, 26, 10) && at(12, "IHDR"); break;
    case "jpg":
    case "jpeg": valid = starts(255, 216, 255) && bytes.at(-2) === 255 && bytes.at(-1) === 217; break;
    case "webp": valid = at(0, "RIFF") && at(8, "WEBP"); break;
    case "ktx2": valid = starts(171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10); break;
    case "wav": valid = at(0, "RIFF") && at(8, "WAVE"); break;
    case "mp3": valid = at(0, "ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224); break;
    case "ogg": valid = at(0, "OggS") && bytes[4] === 0; break;
    case "woff2": valid = at(0, "wOF2"); break;
    case "ttf": valid = starts(0, 1, 0, 0); break;
    case "mp4": valid = bytes.length >= 16 && at(4, "ftyp") && header.getUint32(0) <= bytes.length; break;
  }
  if (!valid) throw new Error("File contents do not match a supported binary format.");
  return info;
}
