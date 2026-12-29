import test from "node:test";
import assert from "node:assert/strict";
import { cleanupRunTemporaryAssets } from "./run-temporary-assets.mjs";

test("run cleanup removes registered files and directories", async () => {
  const calls = [];
  await cleanupRunTemporaryAssets({
    cleanupPaths: ["/tmp/source.har"],
    cleanupDirectories: ["/tmp/upload-assets"],
  }, {
    unlinkFile: async value => calls.push(["file", value]),
    removeDirectory: async (value, options) => calls.push(["directory", value, options]),
  });
  assert.deepEqual(calls, [
    ["file", "/tmp/source.har"],
    ["directory", "/tmp/upload-assets", { recursive: true, force: true }],
  ]);
});

test("run cleanup continues after failures and reports each non-ENOENT error", async () => {
  const errors = [];
  const calls = [];
  await cleanupRunTemporaryAssets({
    cleanupPaths: ["/tmp/missing.har", "/tmp/failed.har"],
    cleanupDirectories: ["/tmp/failed-assets", "/tmp/remaining-assets"],
  }, {
    unlinkFile: async value => {
      calls.push(["file", value]);
      if (value.endsWith("missing.har")) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      throw new Error("file locked");
    },
    removeDirectory: async value => {
      calls.push(["directory", value]);
      if (value.endsWith("failed-assets")) throw new Error("directory locked");
    },
    onCleanupError: (kind, error) => errors.push([kind, error.message]),
  });
  assert.deepEqual(calls, [
    ["file", "/tmp/missing.har"],
    ["file", "/tmp/failed.har"],
    ["directory", "/tmp/failed-assets"],
    ["directory", "/tmp/remaining-assets"],
  ]);
  assert.deepEqual(errors, [["file", "file locked"], ["directory", "directory locked"]]);
});

test("aborted run still releases its registered temporary assets", async () => {
  const controller = new AbortController();
  controller.abort();
  const removed = [];
  const run = {
    controller,
    cleanupPaths: ["/tmp/cancelled-source.har"],
    cleanupDirectories: ["/tmp/cancelled-upload-assets"],
  };

  await cleanupRunTemporaryAssets(run, {
    unlinkFile: async value => removed.push(["file", value, controller.signal.aborted]),
    removeDirectory: async value => removed.push(["directory", value, controller.signal.aborted]),
  });

  assert.deepEqual(removed, [
    ["file", "/tmp/cancelled-source.har", true],
    ["directory", "/tmp/cancelled-upload-assets", true],
  ]);
});
