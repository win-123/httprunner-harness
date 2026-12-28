import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { HttpRunnerEngineService } from "../../../packages/engine-service/src/index.mjs";
import { executeWorkflowSequence } from "../src/workflow-runner.mjs";

function runtimeFor({ output = "", exitCode = 0 } = {}) {
  const calls = [];
  return {
    calls,
    async spawnHrp(args, options) {
      calls.push({ args, options });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.exitCode = null;
      child.killed = false;
      child.kill = signal => {
        child.killed = true;
        setImmediate(() => {
          child.exitCode = 1;
          child.emit("close", 1, signal);
        });
        return true;
      };
      setImmediate(() => {
        if (output) child.stdout.write(output);
        child.stdout.end();
        child.stderr.end();
        setImmediate(() => {
          child.exitCode = exitCode;
          child.emit("close", exitCode, null);
        });
      });
      return child;
    },
  };
}

function workflow() {
  return { runnable: true, steps: [
    { nodeId: "api", type: "request", title: "API request", args: ["run", "health.yaml", "--log-json"] },
    { nodeId: "extract", type: "extract", title: "Extract status", config: {
      mappings: [{ name: "http_status", fromNodeId: "api", path: "status_code" }],
    } },
    { nodeId: "assert", type: "assert", title: "Assert healthy", config: {
      variable: "http_status", operator: "equals", expected: 200,
    } },
  ] };
}

test("runs a workflow through the real engine service boundary and carries HttpRunner extraction into assertions", async () => {
  const runtime = runtimeFor({
    output: JSON.stringify({ type: "extract", extracted: { status_code: 200, access_token: "do-not-persist" } }) + "\n",
  });
  const engine = new HttpRunnerEngineService({ runtimeManager: runtime });
  const result = await executeWorkflowSequence({
    preflight: workflow(),
    engineService: engine,
    resolveTestcase: async testcase => ({ relative: testcase }),
    cwd: process.cwd(),
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  assert.deepEqual(result.contextNames, ["status_code", "access_token", "http_status"]);
  assert.equal(JSON.stringify(result).includes("do-not-persist"), false);
  assert.deepEqual(runtime.calls[0].args, ["run", "health.yaml", "--log-json", "--save-tests"]);
  assert.equal(runtime.calls[0].options.stdio[0], "pipe", "managed HttpRunner commands keep stdin available for graceful Boomer cancellation");
});

test("propagates a non-zero HttpRunner process exit through workflow failure and skips dependent nodes", async () => {
  const runtime = runtimeFor({
    output: JSON.stringify({ type: "extract", extracted: { status_code: 500 } }) + "\n",
    exitCode: 2,
  });
  const engine = new HttpRunnerEngineService({ runtimeManager: runtime });
  const result = await executeWorkflowSequence({
    preflight: workflow(),
    engineService: engine,
    resolveTestcase: async testcase => ({ relative: testcase }),
    cwd: process.cwd(),
  });

  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.steps.map(step => step.status), ["failed", "skipped", "skipped"]);
  assert.equal(runtime.calls.length, 1);
});
