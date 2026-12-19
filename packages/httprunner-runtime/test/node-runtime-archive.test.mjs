import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { extractNodeRuntimeExecutable } from "../src/node-runtime-archive.mjs";

const payload = Buffer.alloc(1024 * 1024 + 32, 0x4d);

function octal(value, width) {
  return Buffer.from(value.toString(8).padStart(width - 1, "0") + "\0");
}
function tarEntry(name, bytes, type = "0", linkName = "") {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  octal(0o755, 8).copy(header, 100);
  octal(0, 8).copy(header, 108);
  octal(0, 8).copy(header, 116);
  octal(bytes.length, 12).copy(header, 124);
  octal(0, 12).copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write(linkName, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  octal(sum, 8).copy(header, 148);
  const padding = Buffer.alloc((512 - (bytes.length % 512)) % 512);
  return Buffer.concat([header, bytes, padding]);
}
function tarArchive(name, bytes, extra = []) {
  return Buffer.concat([tarEntry(name, bytes), ...extra, Buffer.alloc(1024)]);
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function zipArchive(name, bytes) {
  const nameBytes = Buffer.from(name);
  const compressed = deflateRawSync(bytes);
  const crc = crc32(bytes);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const localRecord = Buffer.concat([local, nameBytes, compressed]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x0314, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(bytes.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralRecord = Buffer.concat([central, nameBytes]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralRecord.length, 12);
  eocd.writeUInt32LE(localRecord.length, 16);
  return Buffer.concat([localRecord, centralRecord, eocd]);
}

test("extracts only the expected macOS Node executable from TAR.GZ", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-tar-"));
  try {
    const archivePath = path.join(root, "node.tar.gz");
    const { gzipSync } = await import("node:zlib");
    await writeFile(archivePath, gzipSync(tarArchive("node-v24.22.3-darwin-arm64/bin/node", payload)));
    const result = await extractNodeRuntimeExecutable({
      archivePath, installRoot: path.join(root, "managed"), version: "24.22.3", platform: "darwin", arch: "arm64",
    });
    assert.deepEqual(await readFile(result.executablePath), payload);
    assert.deepEqual(await readdir(path.dirname(result.executablePath)), ["node"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("extracts only the expected Windows Node executable from ZIP", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-zip-"));
  try {
    const archivePath = path.join(root, "node.zip");
    await writeFile(archivePath, zipArchive("node-v24.22.3-win-x64/node.exe", payload));
    const result = await extractNodeRuntimeExecutable({
      archivePath, installRoot: path.join(root, "managed"), version: "24.22.3", platform: "win32", arch: "x64",
    });
    assert.deepEqual(await readFile(result.executablePath), payload);
    assert.deepEqual(await readdir(path.dirname(result.executablePath)), ["node.exe"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects TAR path traversal without writing archive entries", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-tar-traversal-"));
  try {
    const archivePath = path.join(root, "bad.tar.gz");
    const { gzipSync } = await import("node:zlib");
    const archive = tarArchive("node-v24.22.3-darwin-arm64/bin/node", payload, [
      tarEntry("../outside", Buffer.from("bad")),
    ]);
    await writeFile(archivePath, gzipSync(archive));
    await assert.rejects(extractNodeRuntimeExecutable({
      archivePath, installRoot: path.join(root, "managed"), version: "24.22.3", platform: "darwin", arch: "arm64",
    }), /path traversal/);
    assert.equal(await readdir(path.join(root, "managed")).catch(error => error.code), "ENOENT");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects ZIP path traversal without extracting any archive entry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-zip-traversal-"));
  try {
    const archivePath = path.join(root, "bad.zip");
    // A traversal-only ZIP cannot satisfy the required executable path and is rejected during path validation.
    await writeFile(archivePath, zipArchive("../outside", payload));
    await assert.rejects(extractNodeRuntimeExecutable({
      archivePath, installRoot: path.join(root, "managed"), version: "24.22.3", platform: "win32", arch: "x64",
    }), /path traversal/);
    assert.equal(await readdir(path.join(root, "managed")).catch(error => error.code), "ENOENT");
  } finally { await rm(root, { recursive: true, force: true }); }
});
