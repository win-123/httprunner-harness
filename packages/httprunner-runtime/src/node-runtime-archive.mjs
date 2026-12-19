import crypto from "node:crypto";
import path from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";

const BLOCK = 512;
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 256 * 1024 * 1024;

function safeArchivePath(raw) {
  if (typeof raw !== "string" || !raw || raw.includes("\0") || raw.includes("\\") ||
      raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new Error("Node runtime archive contains an unsafe path.");
  }
  const directory = raw.endsWith("/");
  const parts = raw.split("/");
  if (directory) parts.pop();
  if (!parts.length || parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("Node runtime archive contains a path traversal entry.");
  }
  return { normalized: parts.join("/"), directory };
}

function parseTarNumber(field) {
  const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error("Node runtime TAR archive contains an invalid numeric field.");
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new Error("Node runtime TAR archive numeric field is too large.");
  return value;
}

function parseTar(archive, expectedPath) {
  const expanded = gunzipSync(archive, { maxOutputLength: MAX_EXPANDED_BYTES });
  const seen = new Set();
  let offset = 0, executable = null, ended = false;
  while (offset + BLOCK <= expanded.length) {
    const header = expanded.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) {
      if (offset + BLOCK * 2 > expanded.length ||
          !expanded.subarray(offset + BLOCK, offset + BLOCK * 2).every(byte => byte === 0)) {
        throw new Error("Node runtime TAR archive has an incomplete end marker.");
      }
      ended = true;
      break;
    }
    const storedChecksum = parseTarNumber(header.subarray(148, 156));
    let checksum = 0;
    for (let i = 0; i < BLOCK; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
    if (checksum !== storedChecksum) throw new Error("Node runtime TAR archive header checksum is invalid.");
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
    const rawPath = prefix ? prefix + "/" + name : name;
    const parsed = safeArchivePath(rawPath);
    const normalized = parsed.normalized;
    if (seen.has(normalized)) throw new Error("Node runtime archive contains duplicate paths.");
    seen.add(normalized);
    const size = parseTarNumber(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > expanded.length) throw new Error("Node runtime TAR archive entry is truncated.");
    if (type === "5") {
      if (!parsed.directory || size !== 0) throw new Error("Node runtime TAR directory entry is malformed.");
    } else if (type === "0" || type === "\0") {
      if (parsed.directory) throw new Error("Node runtime TAR regular file has a directory path.");
      if (normalized === expectedPath) {
        if (size < 1024 * 1024 || size > MAX_EXECUTABLE_BYTES) throw new Error("Node runtime executable has an invalid size.");
        executable = Buffer.from(expanded.subarray(dataStart, dataEnd));
      }
    } else if (type === "1" || type === "2") {
      // Official Node archives can include convenience links; they are never written.
      if (normalized === expectedPath) throw new Error("Node runtime executable must be a regular archive file.");
    } else {
      throw new Error("Node runtime TAR archive contains an unsupported entry type.");
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!ended || !executable) throw new Error("Node runtime TAR archive is missing its expected executable.");
  return executable;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function parseZip(archive, expectedPath) {
  const minimum = Math.max(0, archive.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = archive.length - 22; i >= minimum; i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Node runtime ZIP archive has no end-of-central-directory record.");
  const disk = archive.readUInt16LE(eocd + 4);
  const centralDisk = archive.readUInt16LE(eocd + 6);
  const diskEntries = archive.readUInt16LE(eocd + 8);
  const totalEntries = archive.readUInt16LE(eocd + 10);
  const centralSize = archive.readUInt32LE(eocd + 12);
  const centralOffset = archive.readUInt32LE(eocd + 16);
  const commentLength = archive.readUInt16LE(eocd + 20);
  if (disk || centralDisk || diskEntries !== totalEntries || totalEntries === 0xffff ||
      centralSize === 0xffffffff || centralOffset === 0xffffffff ||
      eocd + 22 + commentLength !== archive.length || centralOffset + centralSize !== eocd) {
    throw new Error("Node runtime ZIP archive uses an unsupported multi-disk or ZIP64 layout.");
  }
  let cursor = centralOffset, executable = null;
  const seen = new Set();
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > eocd || archive.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Node runtime ZIP central directory is malformed.");
    }
    const flags = archive.readUInt16LE(cursor + 8);
    const method = archive.readUInt16LE(cursor + 10);
    const expectedCrc = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const entryCommentLength = archive.readUInt16LE(cursor + 32);
    const startDisk = archive.readUInt16LE(cursor + 34);
    const externalAttributes = archive.readUInt32LE(cursor + 38);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (end > eocd || startDisk !== 0 || (flags & 1) || (flags & 0x40) ||
        ![0, 8].includes(method) || compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("Node runtime ZIP archive contains an unsupported or encrypted entry.");
    }
    const nameBytes = archive.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = nameBytes.toString("utf8");
    if (!Buffer.from(name, "utf8").equals(nameBytes)) throw new Error("Node runtime ZIP archive contains an invalid UTF-8 path.");
    const parsed = safeArchivePath(name);
    const normalized = parsed.normalized;
    if (seen.has(normalized)) throw new Error("Node runtime archive contains duplicate paths.");
    seen.add(normalized);
    const unixMode = externalAttributes >>> 16;
    const fileType = unixMode & 0xf000;
    if ([0xa000, 0x6000, 0x2000, 0x1000, 0xc000].includes(fileType)) {
      if (normalized === expectedPath) throw new Error("Node runtime executable must be a regular archive file.");
      cursor = end;
      continue;
    }
    if (parsed.directory) {
      if (uncompressedSize !== 0) throw new Error("Node runtime ZIP directory entry is malformed.");
      cursor = end;
      continue;
    }
    if (normalized === expectedPath) {
      if (fileType !== 0 && fileType !== 0x8000) throw new Error("Node runtime executable must be a regular archive file.");
      if (uncompressedSize < 1024 * 1024 || uncompressedSize > MAX_EXECUTABLE_BYTES) throw new Error("Node runtime executable has an invalid size.");
      if (localOffset + 30 > centralOffset || archive.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error("Node runtime ZIP local file header is malformed.");
      }
      const localNameLength = archive.readUInt16LE(localOffset + 26);
      const localExtraLength = archive.readUInt16LE(localOffset + 28);
      const localName = archive.subarray(localOffset + 30, localOffset + 30 + localNameLength);
      if (!localName.equals(nameBytes)) throw new Error("Node runtime ZIP local and central paths differ.");
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > centralOffset) throw new Error("Node runtime ZIP executable data is truncated.");
      const compressed = archive.subarray(dataStart, dataEnd);
      let bytes;
      try { bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_EXECUTABLE_BYTES }); }
      catch { throw new Error("Node runtime ZIP executable cannot be decompressed."); }
      if (bytes.length !== uncompressedSize || crc32(bytes) !== expectedCrc) {
        throw new Error("Node runtime ZIP executable failed size or CRC verification.");
      }
      executable = bytes;
    }
    cursor = end;
  }
  if (cursor !== eocd || !executable) throw new Error("Node runtime ZIP archive is missing its expected executable.");
  return executable;
}

/** Extracts only the exact Node executable; archive paths are never written to disk. */
export async function extractNodeRuntimeExecutable({ archivePath, installRoot, version, platform, arch }) {
  if (typeof archivePath !== "string" || !path.isAbsolute(archivePath) ||
      typeof installRoot !== "string" || !path.isAbsolute(installRoot)) {
    throw new Error("Node runtime extraction requires absolute archive and install paths.");
  }
  if (typeof version !== "string" || !/^(24\.\d+\.\d+|(?:26|[2-9]\d)\.\d+\.\d+)$/.test(version)) {
    throw new Error("Node runtime extraction received an unsupported version.");
  }
  const target = platform + "-" + arch;
  if (!["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"].includes(target)) {
    throw new Error("Unsupported Node runtime extraction target: " + target + ".");
  }
  const rootName = "node-v" + version + "-" + (platform === "win32" ? "win" : "darwin") + "-" + arch;
  const executableName = platform === "win32" ? "node.exe" : "node";
  const expectedPath = rootName + "/" + (platform === "win32" ? executableName : "bin/" + executableName);
  const archive = await readFile(archivePath);
  const executable = platform === "win32" ? parseZip(archive, expectedPath) : parseTar(archive, expectedPath);
  await mkdir(installRoot, { recursive: true, mode: 0o700 });
  const destinationDir = path.join(installRoot, "node-" + version + "-" + target);
  const stagingDir = path.join(installRoot, ".node-" + version + "-" + target + "-" + process.pid + "-" + crypto.randomBytes(8).toString("hex"));
  await mkdir(stagingDir, { recursive: false, mode: 0o700 });
  const stagedExecutable = path.join(stagingDir, executableName);
  try {
    await writeFile(stagedExecutable, executable, { flag: "wx", mode: 0o700 });
    if (platform !== "win32") await chmod(stagedExecutable, 0o700);
    await rename(stagingDir, destinationDir);
    return { executablePath: path.join(destinationDir, executableName), version, target };
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
