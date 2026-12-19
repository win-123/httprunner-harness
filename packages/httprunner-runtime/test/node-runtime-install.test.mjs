import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { access, rm } from "node:fs/promises";
import { installVerifiedNodeRuntime } from "../src/node-runtime-installer.mjs";

function tarNumber(value, width) {
  return Buffer.from(value.toString(8).padStart(width - 1, "0") + "\0");
}
function makeTarEntry(name, bytes) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  tarNumber(0o755, 8).copy(header, 100);
  tarNumber(0, 8).copy(header, 108);
  tarNumber(0, 8).copy(header, 116);
  tarNumber(bytes.length, 12).copy(header, 124);
  tarNumber(0, 12).copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = 48;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  tarNumber(checksum, 8).copy(header, 148);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}
function makeArchive() {
  const executable = Buffer.concat([
    Buffer.from("#!/bin/sh\n#"),
    crypto.randomBytes(1536 * 1024),
    Buffer.from("\necho v24.22.3\n"),
  ]);
  return gzipSync(Buffer.concat([
    makeTarEntry("node-v24.22.3-darwin-arm64/bin/node", executable),
    Buffer.alloc(1024),
  ]));
}
function makeSignedManifest(archive) {
  const pair = crypto.generateKeyPairSync("ed25519");
  const artifacts = {};
  for (const target of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]) {
    const platform = target.startsWith("win32-") ? "win" : "darwin";
    const arch = target.endsWith("-arm64") ? "arm64" : "x64";
    const fileName = "node-v24.22.3-" + platform + "-" + arch + (platform === "win" ? ".zip" : ".tar.gz");
    artifacts[target] = {
      url: "https://nodejs.org/dist/v24.22.3/" + fileName,
      fileName,
      sha256: crypto.createHash("sha256").update(archive).digest("hex"),
      size: archive.length,
    };
  }
  const payload = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    product: "httprunner-harness",
    runtime: "Node.js",
    version: "24.22.3",
    releaseDate: "2026-12-01",
    artifacts,
  }));
  return {
    manifestEnvelope: {
      payload: payload.toString("base64"),
      signature: crypto.sign(null, payload, pair.privateKey).toString("base64"),
    },
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }),
  };
}
function fakeSpawn(output = "v24.22.3\n") {
  return () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = () => true;
    queueMicrotask(() => {
      child.stdout.once("end", () => child.emit("close", 0, null));
      child.stdout.end(output);
    });
    return child;
  };
}
test("installs a signed managed Node runtime and reuses only a version-verified binary", async () => {
  const root = await fsMkdtemp();
  try {
    const archive = makeArchive();
    assert.ok(archive.length > 1024 * 1024);
    const signed = makeSignedManifest(archive);
    let downloads = 0;
    const fetchImpl = async url => {
      downloads++;
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: name => name.toLowerCase() === "content-length" ? String(archive.length) : null },
        body: Readable.toWeb(Readable.from([archive])),
      };
    };
    const first = await installVerifiedNodeRuntime({
      appDataDir: root,
      ...signed,
      platform: "darwin",
      arch: "arm64",
      fetchImpl,
      spawnImpl: fakeSpawn(),
    });
    assert.equal(first.version, "24.22.3");
    assert.equal(first.reused, false);
    await access(first.executablePath);
    const second = await installVerifiedNodeRuntime({
      appDataDir: root,
      ...signed,
      platform: "darwin",
      arch: "arm64",
      fetchImpl,
      spawnImpl: fakeSpawn(),
    });
    assert.equal(second.reused, true);
    assert.equal(downloads, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("removes a newly extracted binary when its actual version check fails", async () => {
  const root = await fsMkdtemp();
  try {
    const archive = makeArchive();
    const signed = makeSignedManifest(archive);
    await assert.rejects(installVerifiedNodeRuntime({
      appDataDir: root,
      ...signed,
      platform: "darwin",
      arch: "arm64",
      fetchImpl: async url => ({
        ok: true,
        status: 200,
        url,
        headers: { get: name => name.toLowerCase() === "content-length" ? String(archive.length) : null },
        body: Readable.toWeb(Readable.from([archive])),
      }),
      spawnImpl: fakeSpawn("v99.99.99\n"),
    }), /version mismatch/);
    await assert.rejects(access(path.join(root, "runtime", "node", "node-24.22.3-darwin-arm64")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
async function fsMkdtemp() {
  const { mkdtemp } = await import("node:fs/promises");
  return mkdtemp(path.join(os.tmpdir(), "harness-node-install-"));
}
