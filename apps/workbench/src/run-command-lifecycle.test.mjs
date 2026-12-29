import test from "node:test";
import assert from "node:assert/strict";
import { executeRunCommandLifecycle } from "./run-command-lifecycle.mjs";
import { cleanupRunTemporaryAssets } from "./run-temporary-assets.mjs";

test("afterExecute failure reaches failure settlement and releases both temporary asset types", async () => {
  const calls = [];
  const removed = [];
  const run = { cleanupPaths: ["/tmp/source.har"], cleanupDirectories: ["/tmp/upload-assets"] };
  const outcome = await executeRunCommandLifecycle({
    execute: async () => ({ status: "succeeded", exitCode: 0 }),
    afterExecute: async () => { calls.push("afterExecute"); throw new Error("post-processing failed"); },
    onSuccess: async () => calls.push("success"),
    onFailure: async error => {
      calls.push(["failure", error.message]);
      await cleanupRunTemporaryAssets(run, {
        unlinkFile: async value => removed.push(["file", value]),
        removeDirectory: async value => removed.push(["directory", value]),
      });
    },
  });

  assert.deepEqual(calls, ["afterExecute", ["failure", "post-processing failed"]]);
  assert.deepEqual(removed, [["file", "/tmp/source.har"], ["directory", "/tmp/upload-assets"]]);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error.message, "post-processing failed");
});

test("active cancellation reaches failure settlement and releases both temporary asset types", async () => {
  const controller = new AbortController();
  const calls = [];
  const removed = [];
  const run = { controller, cleanupPaths: ["/tmp/cancelled.har"], cleanupDirectories: ["/tmp/cancelled-assets"] };
  const outcome = await executeRunCommandLifecycle({
    execute: async () => {
      controller.abort();
      assert.equal(controller.signal.aborted, true);
      throw Object.assign(new Error("execution aborted"), { name: "AbortError" });
    },
    onSuccess: async () => calls.push("success"),
    onFailure: async error => {
      calls.push(["failure", error.name, controller.signal.aborted]);
      await cleanupRunTemporaryAssets(run, {
        unlinkFile: async value => removed.push(["file", value]),
        removeDirectory: async value => removed.push(["directory", value]),
      });
    },
  });

  assert.deepEqual(calls, [["failure", "AbortError", true]]);
  assert.deepEqual(removed, [["file", "/tmp/cancelled.har"], ["directory", "/tmp/cancelled-assets"]]);
  assert.equal(outcome.status, "failed");
});

test("command lifecycle invokes success settlement after successful execution", async () => {
  const calls = [];
  const result = { status: "succeeded", exitCode: 0 };
  const outcome = await executeRunCommandLifecycle({
    execute: async () => result,
    afterExecute: async value => calls.push(["afterExecute", value]),
    onSuccess: async value => calls.push(["success", value]),
    onFailure: async () => calls.push("failure"),
  });

  assert.deepEqual(calls, [["afterExecute", result], ["success", result]]);
  assert.deepEqual(outcome, { status: "succeeded", result });
});
