// Minimal ZIP archive support for skill import/export and batch frame downloads. Writes stored or
// deflated entries; reads stored and deflated entries with strict size limits. No dependencies.
import { deflateRawSync, inflateRawSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { path: string; data: Uint8Array | string };

/** Builds a ZIP archive. Already-compressed media (PNG, JPEG, WebP) is stored, text is deflated. */
export function createZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    const path = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!path || path.includes("..") || seen.has(path)) throw new Error(`Invalid or duplicate archive path "${entry.path}".`);
    seen.add(path);
    const name = Buffer.from(path, "utf8");
    const raw = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : Buffer.from(entry.data);
    const store = /\.(png|jpe?g|webp|mp4|ogg|zip)$/i.test(path);
    const body = store ? raw : deflateRawSync(raw);
    const method = store ? 0 : 8;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(method, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Reads a ZIP archive into entries. Rejects encryption, unsupported methods and oversized content. */
export function readZip(archive: Uint8Array, limits = { entries: 200, entryBytes: 4 * 1024 * 1024, totalBytes: 16 * 1024 * 1024 }) {
  const data = Buffer.from(archive);
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--)
    if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("Not a ZIP archive.");
  const count = data.readUInt16LE(end + 10);
  if (count > limits.entries) throw new Error("The archive has too many entries.");
  let cursor = data.readUInt32LE(end + 16);
  const result: { path: string; data: Buffer }[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Corrupt ZIP directory.");
    const flags = data.readUInt16LE(cursor + 8), method = data.readUInt16LE(cursor + 10);
    const crc = data.readUInt32LE(cursor + 16), compressed = data.readUInt32LE(cursor + 20), size = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28), extra = data.readUInt16LE(cursor + 30), comment = data.readUInt16LE(cursor + 32);
    const localOffset = data.readUInt32LE(cursor + 42);
    const path = data.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extra + comment;
    if (path.endsWith("/")) continue;
    if (flags & 1) throw new Error("Encrypted archives are not supported.");
    if (size > limits.entryBytes || (total += size) > limits.totalBytes) throw new Error("The archive content is too large.");
    if (data.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Corrupt ZIP entry.");
    const start = localOffset + 30 + data.readUInt16LE(localOffset + 26) + data.readUInt16LE(localOffset + 28);
    const body = data.subarray(start, start + compressed);
    const content = method === 0 ? Buffer.from(body) : method === 8 ? inflateRawSync(body, { maxOutputLength: limits.entryBytes }) : null;
    if (!content) throw new Error(`Unsupported compression in "${path}".`);
    if (content.length !== size || crc32(content) !== crc) throw new Error(`"${path}" failed its integrity check.`);
    result.push({ path, data: content });
  }
  return result;
}
