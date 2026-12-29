import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import YAML from "yaml";
import { prepareHarMultipartAdapter } from "./har-multipart-adapter.mjs";

const makeHar = (params = [{ name: "note", value: "hello" }, {
  name: "attachment", fileName: "note.txt", contentType: "text/plain", value: "fixture-file-content",
}]) => ({
  log: { entries: [{
    request: {
      method: "POST",
      url: "https://example.test/upload?source=har",
      postData: { mimeType: "multipart/form-data; boundary=browser-boundary", params },
    },
  }] },
});

async function fixture(t) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-har-multipart-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const outputPath = path.join(workspace, "generated_test.yaml");
  await writeFile(outputPath, YAML.stringify({
    config: { name: "native converted testcase" },
    teststeps: [{
      name: "native HAR request",
      request: {
        method: "POST",
        url: "https://example.test/upload",
        headers: { "Content-Type": "multipart/form-data; boundary=stale", "X-Keep": "yes" },
        params: { source: "har" },
        validate: [{ eq: ["status_code", 200] }],
      },
    }],
  }));
  return { workspace, outputPath };
}

test("HAR multipart adapter adds native upload map and materializes UTF-8 file bytes", async t => {
  const ctx = await fixture(t);
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive: makeHar(), outputPath: ctx.outputPath, outputFormat: "yaml",
  });
  assert.ok(adapter.cleanupDirectory);
  const result = await adapter.apply();
  assert.deepEqual(result, { adaptedRequests: 1, files: 1 });
  const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
  const request = document.teststeps[0].request;
  assert.equal(request.headers["X-Keep"], "yes");
  assert.equal(Object.keys(request.headers).some(key => /^content-type$/i.test(key)), false);
  assert.equal(Object.keys(request.headers).some(key => /^content-length$/i.test(key)), false);
  assert.equal(request.params.source, "har");
  assert.equal(request.upload.note, "hello");
  const fileExpression = request.upload.attachment;
  const match = fileExpression.match(/^@"([^"]+)";type=([^;]+);filename=([^;]+)$/);
  assert.ok(match, "file upload must use the HttpRunner native upload expression");
  assert.equal(match[2], "text/plain");
  assert.equal(match[3], "note.txt");
  assert.equal(await readFile(path.join(ctx.workspace, match[1]), "utf8"), "fixture-file-content");
  await rm(adapter.cleanupDirectory, { recursive: true, force: true });
});

test("HAR multipart adapter preserves JSON testcase output while adding upload fields", async t => {
  const ctx = await fixture(t);
  const outputPath = path.join(ctx.workspace, "generated_test.json");
  await writeFile(outputPath, JSON.stringify({
    config: { name: "native converted JSON testcase" },
    teststeps: [{
      name: "native HAR request",
      request: {
        method: "POST",
        url: "https://example.test/upload",
        headers: { "Content-Type": "multipart/form-data; boundary=stale", "X-Keep": "yes" },
        params: { source: "har" },
      },
    }],
  }, null, 2));
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive: makeHar(), outputPath, outputFormat: "json",
  });
  try {
    assert.deepEqual(await adapter.apply(), { adaptedRequests: 1, files: 1 });
    const document = JSON.parse(await readFile(outputPath, "utf8"));
    assert.equal(document.teststeps[0].request.upload.note, "hello");
    assert.equal(document.teststeps[0].request.headers["X-Keep"], "yes");
    assert.equal(Object.keys(document.teststeps[0].request.headers).some(key => /^content-type$/i.test(key)), false);
    const expression = document.teststeps[0].request.upload.attachment;
    const relativePath = expression.match(/^@"([^"]+)"/)[1];
    assert.equal(await readFile(path.join(ctx.workspace, relativePath), "utf8"), "fixture-file-content");
  } finally {
    await rm(adapter.cleanupDirectory, { recursive: true, force: true });
  }
});

test("HAR multipart adapter rejects missing file bytes instead of creating an empty upload", async t => {
  const ctx = await fixture(t);
  await assert.rejects(
    prepareHarMultipartAdapter({
      workspaceDir: ctx.workspace,
      harArchive: makeHar([{ name: "attachment", fileName: "missing.txt", contentType: "text/plain" }]),
      outputPath: ctx.outputPath, outputFormat: "yaml",
    }),
    error => error.code === "HAR_MULTIPART_UNSUPPORTED" && /未包含文件/.test(error.message),
  );
  const leftovers = (await import("node:fs/promises")).readdir(ctx.workspace);
  assert.deepEqual((await leftovers).filter(name => name.startsWith(".httprunner-har-assets-")), []);
});

test("HAR multipart adapter rejects binary file data without a verified HAR encoding contract", async t => {
  const ctx = await fixture(t);
  await assert.rejects(
    prepareHarMultipartAdapter({
      workspaceDir: ctx.workspace,
      harArchive: makeHar([{ name: "blob", fileName: "blob.bin", contentType: "application/octet-stream", value: "YWJj" }]),
      outputPath: ctx.outputPath, outputFormat: "yaml",
    }),
    error => error.code === "HAR_MULTIPART_UNSUPPORTED" && /不能从 HAR 文本 value 证明/.test(error.message),
  );
});

test("HAR multipart adapter fails closed for duplicate fields and upload-expression delimiters", async t => {
  const ctx = await fixture(t);
  for (const params of [
    [{ name: "tag", value: "a" }, { name: "tag", value: "b" }],
    [{ name: "tag", value: "a;b" }],
    [{ name: "tag", value: "a=b" }],
    [{ name: "tag", value: "@local-file" }],
    [{ name: "tag", value: '"quoted"' }],
    [{ name: "file", fileName: "bad;name.txt", contentType: "text/plain", value: "x" }],
    [{ name: "file", fileName: "bad=name.txt", contentType: "text/plain", value: "x" }],
    [{ name: "bad=name", value: "x" }],
    [{ name: "file", fileName: "", contentType: "text/plain", value: "x" }],
    [{ name: "bad\\nfield", value: "x" }],
  ]) {
    await assert.rejects(
      prepareHarMultipartAdapter({
        workspaceDir: ctx.workspace, harArchive: makeHar(params),
        outputPath: ctx.outputPath, outputFormat: "yaml",
      }),
      error => error.code === "HAR_MULTIPART_UNSUPPORTED",
    );
  }
});

test("HAR multipart adapter rejects generated-step identity mismatch", async t => {
  const ctx = await fixture(t);
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive: makeHar(), outputPath: ctx.outputPath, outputFormat: "yaml",
  });
  const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
  document.teststeps[0].request.url = "https://attacker.test/other";
  await writeFile(ctx.outputPath, YAML.stringify(document));
  await assert.rejects(adapter.apply(), error => error.code === "HAR_MULTIPART_STEP_MISMATCH");
  await rm(adapter.cleanupDirectory, { recursive: true, force: true });
});

test("HAR multipart adapter maps repeated identical URLs to selected steps in source order", async t => {
  const ctx = await fixture(t);
  const makeEntry = value => ({
    request: {
      method: "POST",
      url: "https://example.test/upload?source=har",
      postData: { mimeType: "multipart/form-data", params: [{
        name: "attachment", fileName: "same.txt", contentType: "text/plain", value,
      }] },
    },
  });
  const harArchive = { log: { entries: [makeEntry("first-payload"), makeEntry("second-payload")] } };
  await writeFile(ctx.outputPath, YAML.stringify({
    config: { name: "repeated URL fixture" },
    teststeps: [1, 2].map(index => ({
      name: "upload " + index,
      request: {
        method: "POST",
        url: "https://example.test/upload",
        params: { source: "har" },
      },
    })),
  }));
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive, outputPath: ctx.outputPath, outputFormat: "yaml",
  });
  try {
    assert.deepEqual(await adapter.apply(), { adaptedRequests: 2, files: 2 });
    const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
    const payloads = [];
    for (const step of document.teststeps) {
      const relativePath = step.request.upload.attachment.match(/^@\"([^\"]+)\"/)[1];
      payloads.push(await readFile(path.join(ctx.workspace, relativePath), "utf8"));
    }
    assert.deepEqual(payloads, ["first-payload", "second-payload"]);
  } finally {
    await rm(adapter.cleanupDirectory, { recursive: true, force: true });
  }
});

test("HAR multipart adapter accepts HttpRunner HAR output with query retained in URL and params", async t => {
  const ctx = await fixture(t);
  const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
  document.teststeps[0].request.url = "https://example.test/upload?source=har";
  await writeFile(ctx.outputPath, YAML.stringify(document));
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive: makeHar(), outputPath: ctx.outputPath, outputFormat: "yaml",
  });
  try {
    assert.deepEqual(await adapter.apply(), { adaptedRequests: 1, files: 1 });
  } finally {
    await rm(adapter.cleanupDirectory, { recursive: true, force: true });
  }
});

test("HAR multipart adapter rejects disagreement between generated URL query and params", async t => {
  const ctx = await fixture(t);
  const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
  document.teststeps[0].request.url = "https://example.test/upload?source=other";
  await writeFile(ctx.outputPath, YAML.stringify(document));
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace, harArchive: makeHar(), outputPath: ctx.outputPath, outputFormat: "yaml",
  });
  try {
    await assert.rejects(adapter.apply(), error => error.code === "HAR_MULTIPART_STEP_MISMATCH");
  } finally {
    await rm(adapter.cleanupDirectory, { recursive: true, force: true });
  }
});

test("HAR multipart adapter rejects query-parameter identity mismatch", async t => {
  const ctx = await fixture(t);
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: ctx.workspace,
    harArchive: makeHar(),
    outputPath: ctx.outputPath,
    outputFormat: "yaml",
  });
  const document = YAML.parse(await readFile(ctx.outputPath, "utf8"));
  document.teststeps[0].request.params = { source: "different-request" };
  await writeFile(ctx.outputPath, YAML.stringify(document));
  await assert.rejects(adapter.apply(), error => error.code === "HAR_MULTIPART_STEP_MISMATCH");
  await rm(adapter.cleanupDirectory, { recursive: true, force: true });
});

test("HAR multipart adapter is a no-op when selected entries contain no multipart requests", async () => {
  const adapter = await prepareHarMultipartAdapter({
    workspaceDir: os.tmpdir(),
    harArchive: { log: { entries: [{ request: { method: "POST", url: "https://example.test/upload", postData: { mimeType: "application/json", text: "{}" } } }] } },
    outputPath: path.join(os.tmpdir(), "not-read.yaml"),
    outputFormat: "yaml",
  });
  assert.equal(adapter.cleanupDirectory, null);
  assert.deepEqual(await adapter.apply(), { adaptedRequests: 0, files: 0 });
});

test("HAR multipart adapter rejects non-UTF-8 file charset declarations", async t => {
  const ctx = await fixture(t);
  await assert.rejects(
    prepareHarMultipartAdapter({
      workspaceDir: ctx.workspace,
      harArchive: makeHar([{ name: "attachment", fileName: "legacy.txt", contentType: "text/plain; charset=iso-8859-1", value: "text" }]),
      outputPath: ctx.outputPath, outputFormat: "yaml",
    }),
    error => error.code === "HAR_MULTIPART_UNSUPPORTED" && /非 UTF-8 字符集/.test(error.message),
  );
});
