import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNodeRuntimeManifest } from "./create-node-manifest.mjs";
import { verifySignedNodeRuntimeManifest } from "../../packages/httprunner-runtime/src/node-runtime.mjs";

const names = [
  "node-v24.22.3-darwin-arm64.tar.gz",
  "node-v24.22.3-darwin-x64.tar.gz",
  "node-v24.22.3-win-arm64.zip",
  "node-v24.22.3-win-x64.zip",
];

function fakeFetch({ corrupt } = {}) {
  const archives = new Map(names.map((name, i) => [name, Buffer.alloc(1024 * 1024 + i, i + 1)]));
  const sums = names.map(name => crypto.createHash("sha256").update(archives.get(name)).digest("hex") + "  " + name).join("\n");
  const index = [{ version: "v24.22.3", date: "2026-10-01" }];
  return async url => {
    const parsed = new URL(url);
    let body;
    if (parsed.pathname === "/dist/index.json") body = Buffer.from(JSON.stringify(index));
    else if (parsed.pathname.endsWith("/SHASUMS256.txt")) body = Buffer.from(sums);
    else {
      const name = path.posix.basename(parsed.pathname);
      body = Buffer.from(archives.get(name) || []);
      if (corrupt === name) body[0] ^= 0xff;
    }
    return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  };
}

test("creates an independently signed manifest from official Node checksums", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "node-manifest-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pair = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const result = await createNodeRuntimeManifest({ privateKeyPem, fetchImpl: fakeFetch(), outputDir: dir });
  const envelope = JSON.parse(await readFile(result.output, "utf8"));
  const verified = verifySignedNodeRuntimeManifest(envelope, publicKeyPem);
  assert.equal(verified.version, "24.22.3");
  assert.equal(verified.releaseDate, "2026-10-01");
  assert.deepEqual(Object.keys(verified.artifacts).sort(), [
    "darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64",
  ]);
});

test("rejects an archive whose bytes disagree with the official checksum file", async () => {
  const pair = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  await assert.rejects(createNodeRuntimeManifest({
    privateKeyPem,
    fetchImpl: fakeFetch({ corrupt: names[0] }),
    outputDir: os.tmpdir(),
  }), /checksum mismatch/);
});

test("rejects unsupported versions and missing signing keys before network access", async () => {
  await assert.rejects(createNodeRuntimeManifest({ version: "25.0.0", fetchImpl: () => { throw new Error("unexpected network"); } }), /approved 24\.22\.3/);
  await assert.rejects(createNodeRuntimeManifest({ privateKeyPem: "", fetchImpl: () => { throw new Error("unexpected network"); } }), /private key is required/);
});
