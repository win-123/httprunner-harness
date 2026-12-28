import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { listWorkspaceFiles, readWorkspaceFile, WORKSPACE_FILE_LIMITS } from "../src/workspace-files.mjs";

test("workspace file inventory lists directories and files without following links", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-files-"));
  try {
    await mkdir(path.join(root, "downloads", "nested"), { recursive: true });
    await writeFile(path.join(root, "downloads", "nested", "payload.json"), '{"ok":true}', "utf8");
    await writeFile(path.join(root, ".private"), "hidden");
    await symlink(path.join(root, "downloads", "nested"), path.join(root, "linked"), "dir");
    const listing = await listWorkspaceFiles(root);
    assert.deepEqual(listing.items.map(item => [item.name, item.type]), [["downloads", "directory"]]);
    const nested = await listWorkspaceFiles(root, "downloads/nested");
    assert.equal(nested.items[0].path, "downloads/nested/payload.json");
    assert.equal(nested.items[0].bytes, 11);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace file preview returns safe text metadata and a verified SHA-256", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-preview-"));
  try {
    const source = '{"status":"downloaded"}';
    await writeFile(path.join(root, "artifact.json"), source, "utf8");
    const result = await readWorkspaceFile(root, "artifact.json");
    assert.equal(result.preview, source);
    assert.equal(result.contentType, "application/json");
    assert.equal(result.sha256, crypto.createHash("sha256").update(source).digest("hex"));
    assert.equal(result.previewTruncated, false);
    await writeFile(path.join(root, "unsafe.html"), "<script>alert(1)</script>", "utf8");
    const unsafe = await readWorkspaceFile(root, "unsafe.html");
    assert.equal(unsafe.preview, null);
    assert.equal(unsafe.contentType, "application/octet-stream");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace file preview is capped and does not hash oversized files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-large-"));
  try {
    const source = Buffer.alloc(WORKSPACE_FILE_LIMITS.maxHashBytes + 1, 97);
    await writeFile(path.join(root, "large.txt"), source);
    const result = await readWorkspaceFile(root, "large.txt");
    assert.equal(result.sha256, null);
    assert.equal(result.preview, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace file access rejects traversal, absolute paths, symlink escape and missing files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-reject-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-outside-"));
  try {
    await writeFile(path.join(outside, "secret.txt"), "secret");
    await symlink(outside, path.join(root, "escape"), "dir");
    await assert.rejects(listWorkspaceFiles(root, "../outside"), /escapes the workspace/);
    await assert.rejects(readWorkspaceFile(root, path.join(outside, "secret.txt")), /Absolute paths/);
    await assert.rejects(readWorkspaceFile(root, "escape/secret.txt"), /Symbolic links/);
    await assert.rejects(readWorkspaceFile(root, "missing.txt"), error => error.code === "ENOENT");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});


test("HAR request inventory exposes safe request metadata and suggests noise without hiding it", async () => {
  const { inspectHarRequests } = await import("../src/workspace-files.mjs");
  const archive = { log: { version: "1.2", entries: [
    { request: { method: "GET", url: "https://api.example.test/users?page=1" }, response: { status: 200, content: { mimeType: "application/json" } }, time: 24 },
    { request: { method: "OPTIONS", url: "https://api.example.test/users" }, response: { status: 204 } },
    { request: { method: "GET", url: "https://cdn.example.test/app.js" }, response: { status: 200 } },
    { request: { method: "POST", url: "https://www.google-analytics.com/collect" }, response: { status: 204 } },
    { request: { method: "GET", url: "not a url" } },
    { request: { method: "GET" } },
    { request: { method: "GET", url: "ftp://files.example.test/archive.zip" } },
    { request: { method: "GET", url: "file:///etc/passwd" } },
  ] } };
  const result = inspectHarRequests(archive);
  assert.equal(result.total, 8);
  assert.equal(result.validCount, 4);
  assert.equal(result.suggestedCount, 1);
  assert.equal(result.requests[0].host, "api.example.test");
  assert.equal(result.requests[0].status, 200);
  assert.equal(result.requests[1].suggested, false);
  assert.match(result.requests[1].suggestion, /OPTIONS/);
  assert.equal(result.requests[2].suggested, false);
  assert.equal(result.requests[3].suggested, false);
  assert.equal(result.requests[4].valid, false);
  assert.equal(result.requests[5].valid, false);
  assert.equal(result.requests[6].valid, false);
  assert.match(result.requests[6].suggestion, /HTTP\/HTTPS/);
  assert.equal(result.requests[7].valid, false);
  assert.match(result.requests[7].suggestion, /HTTP\/HTTPS/);
});

test("HAR selection preserves archive metadata and original request order", async () => {
  const { selectHarEntries } = await import("../src/workspace-files.mjs");
  const archive = { log: { version: "1.2", creator: { name: "Browser" }, entries: [
    { request: { method: "GET", url: "https://example.test/one" } },
    { request: { method: "POST", url: "https://example.test/two" } },
    { request: { method: "DELETE", url: "https://example.test/three" } },
  ] } };
  const filtered = selectHarEntries(archive, [2, 0]);
  assert.deepEqual(filtered.log.creator, archive.log.creator);
  assert.deepEqual(filtered.log.entries, [archive.log.entries[0], archive.log.entries[2]]);
  assert.throws(() => selectHarEntries(archive, []), /至少选择一个/);
  assert.throws(() => selectHarEntries(archive, [1, 1]), /重复或越界/);
  assert.throws(() => selectHarEntries(archive, [3]), /重复或越界/);
  assert.throws(() => selectHarEntries(archive, [0, 1.5]), /重复或越界/);
});

test("HAR inspection and selection reject malformed archive shapes", async () => {
  const { inspectHarRequests, selectHarEntries } = await import("../src/workspace-files.mjs");
  assert.throws(() => inspectHarRequests("{"), /合法 JSON/);
  assert.throws(() => inspectHarRequests({ log: {} }), /log.entries/);
  assert.throws(() => selectHarEntries({ log: { entries: [] } }, [0]), /至少选择一个/);
});


test("HAR conversion writes only selected entries and returns a cleanup path", async () => {
  const { createSelectedHarTempFile } = await import("../src/har-conversion.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-har-convert-"));
  const archive = { log: { version: "1.2", creator: { name: "Browser" }, entries: [
    { request: { method: "GET", url: "https://api.example.test/keep" } },
    { request: { method: "GET", url: "https://analytics.example.test/drop" } },
    { request: { method: "POST", url: "https://api.example.test/also-keep" } },
  ] } };
  const sourceBytes = Buffer.from(JSON.stringify(archive));
  const sourceSha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");
  let prepared;
  try {
    prepared = await createSelectedHarTempFile({
      workspaceDir: root,
      sourceBytes,
      expectedSha256: sourceSha256,
      selectedIndices: [2, 0],
    });
    assert.equal(prepared.selectedCount, 2);
    const filtered = JSON.parse(await readFile(prepared.path, "utf8"));
    assert.deepEqual(filtered.log.creator, archive.log.creator);
    assert.deepEqual(filtered.log.entries, [archive.log.entries[0], archive.log.entries[2]]);
    assert.equal(path.dirname(prepared.path), root);
    assert.match(path.basename(prepared.path), /^\.httprunner-har-[0-9a-f-]+\.har$/);
  } finally {
    if (prepared?.path) await rm(prepared.path, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("HAR conversion rejects stale preview hashes and invalid selections without creating temp files", async () => {
  const { createSelectedHarTempFile } = await import("../src/har-conversion.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-har-stale-"));
  const sourceBytes = Buffer.from(JSON.stringify({ log: { entries: [
    { request: { method: "GET", url: "https://example.test/one" } },
  ] } }));
  try {
    await assert.rejects(
      createSelectedHarTempFile({ workspaceDir: root, sourceBytes, expectedSha256: "stale", selectedIndices: [0] }),
      error => error.code === "HAR_SOURCE_CHANGED",
    );
    const sourceSha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");
    await assert.rejects(
      createSelectedHarTempFile({ workspaceDir: root, sourceBytes, expectedSha256: sourceSha256, selectedIndices: [] }),
      /至少选择一个/,
    );
    assert.deepEqual(await (await import("node:fs/promises")).readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("HAR selection rejects unsupported and malformed URLs even when indices are submitted directly", async () => {
  const { selectHarEntries } = await import("../src/workspace-files.mjs");
  const archive = { log: { entries: [
    { request: { method: "GET", url: "https://api.example.test/valid" } },
    { request: { method: "GET", url: "ftp://files.example.test/archive.zip" } },
    { request: { method: "GET", url: "file:///etc/passwd" } },
    { request: { method: "GET", url: "not a url" } },
  ] } };
  assert.deepEqual(selectHarEntries(archive, [0]).log.entries, [archive.log.entries[0]]);
  assert.throws(() => selectHarEntries(archive, [1]), /仅支持 HTTP\/HTTPS/);
  assert.throws(() => selectHarEntries(archive, [2]), /仅支持 HTTP\/HTTPS/);
  assert.throws(() => selectHarEntries(archive, [3]), /无效 URL/);
});


test("HAR selection preserves authentication, repeated headers, cookies, encoded query and multipart payload verbatim", async () => {
  const { selectHarEntries } = await import("../src/workspace-files.mjs");
  const selectedEntry = {
    startedDateTime: "2026-12-28T12:34:56.000Z",
    time: 18,
    request: {
      method: "POST",
      url: "https://api.example.test/upload?tag=a%2Fb&tag=second+value",
      httpVersion: "HTTP/1.1",
      cookies: [
        { name: "session", value: "secret-session-value", path: "/", httpOnly: true, secure: true },
        { name: "csrf", value: "csrf-value", path: "/" },
      ],
      headers: [
        { name: "Authorization", value: "Bearer fixture-token" },
        { name: "X-Trace", value: "first" },
        { name: "X-Trace", value: "second" },
        { name: "Cookie", value: "session=secret-session-value; csrf=csrf-value" },
        { name: "Content-Type", value: "multipart/form-data; boundary=----fixture-boundary" },
      ],
      queryString: [
        { name: "tag", value: "a/b" },
        { name: "tag", value: "second value" },
      ],
      postData: {
        mimeType: "multipart/form-data; boundary=----fixture-boundary",
        params: [
          { name: "description", value: "a file upload" },
          { name: "file", fileName: "sample.txt", contentType: "text/plain" },
        ],
        text: "------fixture-boundary\\r\\nContent-Disposition: form-data; name=\\"description\\"\\r\\na file upload\\r\\n------fixture-boundary--",
      },
      headersSize: -1,
      bodySize: 123,
    },
    response: {
      status: 201,
      statusText: "Created",
      cookies: [{ name: "upload_id", value: "upload-123" }],
      headers: [{ name: "Content-Type", value: "application/json" }],
      content: { size: 20, mimeType: "application/json", text: "{\\"ok\\":true}" },
    },
    cache: {},
    timings: { send: 1, wait: 16, receive: 1 },
    _resourceType: "xhr",
  };
  const archive = {
    log: {
      version: "1.2",
      creator: { name: "Browser", version: "1" },
      pages: [{ id: "page_1", title: "Upload" }],
      entries: [
        { request: { method: "GET", url: "https://noise.example.test/ignored" } },
        selectedEntry,
      ],
    },
  };

  const filtered = selectHarEntries(archive, [1]);
  assert.deepEqual(filtered.log.creator, archive.log.creator);
  assert.deepEqual(filtered.log.pages, archive.log.pages);
  assert.deepEqual(filtered.log.entries, [selectedEntry]);
  assert.deepEqual(filtered.log.entries[0].request.headers, selectedEntry.request.headers);
  assert.deepEqual(filtered.log.entries[0].request.cookies, selectedEntry.request.cookies);
  assert.deepEqual(filtered.log.entries[0].request.queryString, selectedEntry.request.queryString);
  assert.deepEqual(filtered.log.entries[0].request.postData, selectedEntry.request.postData);
  assert.deepEqual(filtered.log.entries[0].response, selectedEntry.response);
  assert.equal(filtered.log.entries[0].request.headers.filter(header => header.name === "X-Trace").length, 2);
});
