import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createHarHttpRouteHandler } from "./har-http-routes.mjs";

const archive = entries => JSON.stringify({ log: { version: "1.2", creator: { name: "fixture", version: "1" }, entries } });
const entry = (url, method = "GET") => ({
  startedDateTime: "2026-01-01T00:00:00.000Z", time: 1,
  request: { method, url, headers: [], queryString: [], postData: { mimeType: "application/json", text: "{\"selected\":true}" } },
  response: { status: 200, headers: [{ name: "content-type", value: "application/json" }], content: { mimeType: "application/json", text: "{}" } },
  _resourceType: "xhr",
});

async function withRoute(t, setup = {}) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-har-route-"));
  await mkdir(path.join(workspace, "captures"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const captured = [];
  const handler = createHarHttpRouteHandler({
    getWorkspace: () => workspace,
    readJson: async (req, limit = 32 * 1024) => {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new Error("Request body too large");
        chunks.push(chunk);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    },
    json: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
      return true;
    },
    startCommand: input => {
      const tempPath = input.cleanupPaths?.[0];
      if (tempPath) captured.push(tempPath);
      setup.onStart?.(input, tempPath);
      return { id: "run-har-fixture", status: "queued" };
    },
  });
  const server = http.createServer(async (req, res) => {
    const handled = await handler(req, res, new URL(req.url, "http://127.0.0.1").pathname);
    if (!handled && !res.writableEnded) { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const post = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${route}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { workspace, post, captured };
}

test("HAR HTTP preview returns inventory and source digest; conversion forwards only selected entries", async t => {
  let convertedArchive;
  let convertedArgs;
  const ctx = await withRoute(t, {
    onStart: (input, tempPath) => {
      convertedArgs = input;
      convertedArchive = JSON.parse(readFileSync(tempPath, "utf8"));
    },
  });
  const source = archive([entry("https://example.test/noise"), entry("https://example.test/selected", "POST")]);
  await writeFile(path.join(ctx.workspace, "captures", "sample.har"), source);
  const preview = await ctx.post("/api/har/preview", { inputPath: "captures/sample.har" });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.requests.length, 2);
  assert.equal(preview.body.sourceSha256, createHash("sha256").update(source).digest("hex"));

  const converted = await ctx.post("/api/convert", {
    inputPath: "captures/sample.har", from: "har", to: "yaml",
    sourceSha256: preview.body.sourceSha256, selectedIndices: [1],
  });
  assert.equal(converted.status, 202);
  assert.equal(converted.body.selectedCount, 1);
  assert.equal(convertedArgs.command, "convert");
  assert.ok(convertedArgs.args.includes("--from-har"));
  assert.equal(convertedArchive.log.entries.length, 1);
  assert.equal(convertedArchive.log.entries[0].request.url, "https://example.test/selected");
});

test("HAR conversion rejects missing or empty selection and stale preview digests", async t => {
  const ctx = await withRoute(t);
  await writeFile(path.join(ctx.workspace, "captures", "sample.har"), archive([entry("https://example.test/a")]));
  const missing = await ctx.post("/api/convert", { inputPath: "captures/sample.har", from: "har", to: "yaml" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "HAR_SELECTION_REQUIRED");
  const empty = await ctx.post("/api/convert", { inputPath: "captures/sample.har", from: "har", to: "yaml", sourceSha256: "x", selectedIndices: [] });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, "HAR_SELECTION_REQUIRED");
  const stale = await ctx.post("/api/convert", { inputPath: "captures/sample.har", from: "har", to: "yaml", sourceSha256: "0".repeat(64), selectedIndices: [0] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "HAR_SOURCE_CHANGED");
});

test("HAR preview rejects traversal, non-HAR paths and malformed archives", async t => {
  const ctx = await withRoute(t);
  const traversal = await ctx.post("/api/har/preview", { inputPath: "../outside.har" });
  assert.equal(traversal.status, 400);
  const wrongExtension = await ctx.post("/api/har/preview", { inputPath: "captures/data.json" });
  assert.equal(wrongExtension.status, 400);
  await writeFile(path.join(ctx.workspace, "captures", "broken.har"), "{not-json");
  const malformed = await ctx.post("/api/har/preview", { inputPath: "captures/broken.har" });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.code, "HAR_PREVIEW_INVALID_INPUT");
});

test("non-HAR conversion keeps the workspace-relative source path", async t => {
  let started;
  const ctx = await withRoute(t, { onStart: input => { started = input; } });
  await writeFile(path.join(ctx.workspace, "captures", "case.json"), JSON.stringify({ config: {}, teststeps: [] }));
  const response = await ctx.post("/api/convert", {
    inputPath: "captures/case.json", from: "json", to: "yaml",
  });
  assert.equal(response.status, 202);
  assert.deepEqual(started.args, [
    "--from-json", "--to-yaml", "--output-dir", "testcases/converted", "captures/case.json",
  ]);
  assert.equal(response.body.selectedCount, undefined);
});

test("failed HAR command scheduling removes the prepared temporary archive", async t => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-har-cleanup-"));
  await mkdir(path.join(workspace, "captures"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const source = archive([entry("https://example.test/selected")]);
  await writeFile(path.join(workspace, "captures", "sample.har"), source);
  let temporaryPath;
  const handler = createHarHttpRouteHandler({
    getWorkspace: () => workspace,
    readJson: async req => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    },
    json: (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); return true; },
    startCommand: input => {
      temporaryPath = input.cleanupPaths[0];
      throw Object.assign(new Error("scheduler unavailable"), {
        code: "RUN_SCHEDULER_CLOSED", statusCode: 503,
      });
    },
  });
  const server = http.createServer(async (req, res) => { await handler(req, res, new URL(req.url, "http://localhost").pathname); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/convert`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      inputPath: "captures/sample.har", from: "har", to: "yaml",
      sourceSha256: createHash("sha256").update(source).digest("hex"), selectedIndices: [0],
    }),
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, "RUN_SCHEDULER_CLOSED");
  assert.ok(temporaryPath);
  assert.throws(() => readFileSync(temporaryPath), { code: "ENOENT" });
});

test("HAR conversion rejects duplicate, non-integer and out-of-range request indices", async t => {
  const ctx = await withRoute(t);
  const source = archive([entry("https://example.test/only")]);
  await writeFile(path.join(ctx.workspace, "captures", "sample.har"), source);
  const base = {
    inputPath: "captures/sample.har", from: "har", to: "yaml",
    sourceSha256: createHash("sha256").update(source).digest("hex"),
  };
  for (const selectedIndices of [[0, 0], ["0"], [1], [-1]]) {
    const response = await ctx.post("/api/convert", { ...base, selectedIndices });
    assert.equal(response.status, 400);
    assert.equal(response.body.code, "HRP_CONVERT_INVALID_INPUT");
  }
});

test("HAR preview rejects missing files and files larger than the configured limit", async t => {
  const ctx = await withRoute(t);
  const missing = await ctx.post("/api/har/preview", { inputPath: "captures/missing.har" });
  assert.equal(missing.status, 404);
  await writeFile(path.join(ctx.workspace, "captures", "oversized.har"), "");
  await truncate(path.join(ctx.workspace, "captures", "oversized.har"), 20 * 1024 * 1024 + 1);
  const oversized = await ctx.post("/api/har/preview", { inputPath: "captures/oversized.har" });
  assert.equal(oversized.status, 400);
});

test("HAR conversion rejects a source file modified after preview", async t => {
  const ctx = await withRoute(t);
  const original = archive([entry("https://example.test/original")]);
  await writeFile(path.join(ctx.workspace, "captures", "sample.har"), original);
  const preview = await ctx.post("/api/har/preview", { inputPath: "captures/sample.har" });
  assert.equal(preview.status, 200);

  const changed = archive([entry("https://example.test/changed")]);
  await writeFile(path.join(ctx.workspace, "captures", "sample.har"), changed);
  const response = await ctx.post("/api/convert", {
    inputPath: "captures/sample.har", from: "har", to: "yaml",
    sourceSha256: preview.body.sourceSha256, selectedIndices: [0],
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.code, "HAR_SOURCE_CHANGED");
});

test("failed multipart command scheduling removes both HAR and upload temporary assets", async t => {
  let cleanupPaths = [];
  let cleanupDirectories = [];
  const ctx = await withRoute(t, {
    onStart: input => {
      cleanupPaths = input.cleanupPaths ?? [];
      cleanupDirectories = input.cleanupDirectories ?? [];
      throw Object.assign(new Error("scheduler unavailable"), {
        code: "RUN_SCHEDULER_CLOSED", statusCode: 503,
      });
    },
  });
  const source = archive([{
    ...entry("https://example.test/upload", "POST"),
    request: {
      method: "POST", url: "https://example.test/upload", headers: [], queryString: [],
      postData: { mimeType: "multipart/form-data", params: [{
        name: "attachment", fileName: "note.txt", contentType: "text/plain", value: "cleanup-fixture-bytes",
      }] },
    },
  }]);
  await writeFile(path.join(ctx.workspace, "captures", "multipart.har"), source);
  const preview = await ctx.post("/api/har/preview", { inputPath: "captures/multipart.har" });
  const response = await ctx.post("/api/convert", {
    inputPath: "captures/multipart.har", from: "har", to: "yaml",
    sourceSha256: preview.body.sourceSha256, selectedIndices: [0],
  });
  assert.equal(response.status, 503);
  assert.equal(response.body.code, "RUN_SCHEDULER_CLOSED");
  assert.equal(cleanupPaths.length, 1);
  assert.equal(cleanupDirectories.length, 1);
  assert.throws(() => readFileSync(cleanupPaths[0]), { code: "ENOENT" });
  await assert.rejects(stat(cleanupDirectories[0]), { code: "ENOENT" });
});

test("HAR multipart route runs post-conversion adapter and registers temporary asset cleanup", async t => {
  let started;
  let generatedPath;
  const ctx = await withRoute(t, {
    onStart: (input, tempPath) => {
      started = input;
      const selected = JSON.parse(readFileSync(tempPath, "utf8"));
      assert.equal(selected.log.entries.length, 1);
      const outputName = path.basename(input.args.at(-1)).slice(0, -4) + "_test.yaml";
      generatedPath = path.join(ctx.workspace, "testcases", "converted", outputName);
      writeFileSync(generatedPath, [
        "config: {}",
        "teststeps:",
        "  - name: multipart upload",
        "    request:",
        "      method: POST",
        "      url: https://example.test/upload",
        "      headers: {}",
        "",
      ].join("\n"));
    },
  });
  const source = archive([{
    ...entry("https://example.test/upload", "POST"),
    request: {
      method: "POST", url: "https://example.test/upload", headers: [], queryString: [],
      postData: { mimeType: "multipart/form-data", params: [{
        name: "attachment", fileName: "note.txt", contentType: "text/plain", value: "route-file-bytes",
      }] },
    },
  }]);
  await writeFile(path.join(ctx.workspace, "captures", "multipart.har"), source);
  const preview = await ctx.post("/api/har/preview", { inputPath: "captures/multipart.har" });
  assert.equal(preview.status, 200);
  const converted = await ctx.post("/api/convert", {
    inputPath: "captures/multipart.har", from: "har", to: "yaml",
    sourceSha256: preview.body.sourceSha256, selectedIndices: [0],
  });
  assert.equal(converted.status, 202);
  assert.equal(typeof started.afterExecute, "function");
  assert.equal(started.cleanupDirectories.length, 1);
  await started.afterExecute({ status: "succeeded" });
  const generated = readFileSync(generatedPath, "utf8");
  assert.match(generated, /upload:/);
  const filePath = generated.match(/@"([^"]+)"/)[1];
  assert.equal(readFileSync(path.join(ctx.workspace, filePath), "utf8"), "route-file-bytes");
  assert.equal(started.cleanupPaths.length, 1);
  await rm(started.cleanupPaths[0], { force: true });
  await rm(started.cleanupDirectories[0], { recursive: true, force: true });
});
