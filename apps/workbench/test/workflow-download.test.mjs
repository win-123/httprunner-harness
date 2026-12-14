import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { downloadWorkflowArtifact } from "../src/workflow-download.mjs";

async function fixture(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  return { server, url: "http://127.0.0.1:" + address.port };
}
async function workspace() { return mkdtemp(path.join(os.tmpdir(), "harness-download-")); }
const payload = Buffer.from("%PDF-1.4\nworkflow-download-fixture\n%%EOF\n");
const digest = createHash("sha256").update(payload).digest("hex");

test("downloads exact bytes into a workspace-relative path and returns integrity metadata", async () => {
  const server = await fixture((req, res) => {
    res.writeHead(200, { "content-type": "application/pdf", "content-length": String(payload.length), "content-disposition": 'attachment; filename="report.pdf"' });
    res.end(payload);
  });
  const root = await workspace();
  try {
    const result = await downloadWorkflowArtifact({ workspaceRoot: root, url: server.url + "/report", outputPath: "artifacts/report.pdf", expectedSha256: digest });
    assert.equal(result.path, "artifacts/report.pdf");
    assert.equal(result.bytes, payload.length);
    assert.equal(result.sha256, digest);
    assert.equal(result.contentType, "application/pdf");
    assert.deepEqual(await readFile(path.join(root, result.path)), payload);
  } finally { server.server.close(); await rm(root, { recursive: true, force: true }); }
});

test("rejects traversal paths and refuses to overwrite an existing file", async () => {
  const server = await fixture((req, res) => res.end(payload));
  const root = await workspace();
  try {
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: server.url, outputPath: "../escape.bin" }), /relative path|traversal/);
    await writeFile(path.join(root, "existing.bin"), "keep");
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: server.url, outputPath: "existing.bin" }), /already exists/);
    assert.equal(await readFile(path.join(root, "existing.bin"), "utf8"), "keep");
  } finally { server.server.close(); await rm(root, { recursive: true, force: true }); }
});

test("removes partial files when SHA-256 verification fails", async () => {
  const server = await fixture((req, res) => res.end(payload));
  const root = await workspace();
  try {
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: server.url, outputPath: "bad.bin", expectedSha256: "0".repeat(64) }), /SHA-256/);
    assert.deepEqual(await readdir(root), []);
  } finally { server.server.close(); await rm(root, { recursive: true, force: true }); }
});

test("enforces the streaming size limit and cleans incomplete files", async () => {
  const server = await fixture((req, res) => { res.writeHead(200); res.end(Buffer.alloc(2048, 7)); });
  const root = await workspace();
  try {
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: server.url, outputPath: "large.bin", maxBytes: 1024 }), /size limit/);
    assert.deepEqual(await readdir(root), []);
  } finally { server.server.close(); await rm(root, { recursive: true, force: true }); }
});

test("rejects cross-origin redirects", async () => {
  const destination = await fixture((req, res) => res.end(payload));
  const redirect = await fixture((req, res) => { res.writeHead(302, { location: destination.url + "/private" }); res.end(); });
  const root = await workspace();
  try {
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: redirect.url, outputPath: "redirect.bin" }), /Cross-origin/);
    assert.deepEqual(await readdir(root), []);
  } finally { redirect.server.close(); destination.server.close(); await rm(root, { recursive: true, force: true }); }
});

test("rejects embedded URL credentials and unsafe header values", async () => {
  const root = await workspace();
  try {
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: "http://user:pass@example.test/file", outputPath: "x" }), /credentials/);
    await assert.rejects(downloadWorkflowArtifact({ workspaceRoot: root, url: "http://127.0.0.1/file", outputPath: "x", headers: { "x-test": "safe\r\nInjected: yes" } }), /safe strings/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
