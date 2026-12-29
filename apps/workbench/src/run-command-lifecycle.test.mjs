import test from "node:test";
import assert from "node:assert/strict";
import { executeRunCommandLifecycle } from "./run-command-lifecycle.mjs";

test("command lifecycle routes afterExecute failures through failure settlement", async () => {
  const calls = [];
  const outcome = await executeRunCommandLifecycle({
    execute: async () => ({ status: "succeeded", exitCode: 0 }),
    afterExecute: async () => { calls.push("afterExecute"); throw new Error("post-processing failed"); },
    onSuccess: async () => calls.push("success"),
    onFailure: async error => calls.push(["failure", error.message]),
  });

  assert.deepEqual(calls, ["afterExecute", ["failure", "post-processing failed"]]);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error.message, "post-processing failed");
});

test("command lifecycle preserves abort signal and settles cancellation through failure path", async () => {
  const controller = new AbortController();
  const calls = [];
  const outcome = await executeRunCommandLifecycle({
    execute: async () => {
      controller.abort();
      assert.equal(controller.signal.aborted, true);
      throw Object.assign(new Error("execution aborted"), { name: "AbortError" });
    },
    onSuccess: async () => calls.push("success"),
    onFailure: async error => calls.push(["failure", error.name, controller.signal.aborted]),
  });

  assert.deepEqual(calls, [["failure", "AbortError", true]]);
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
