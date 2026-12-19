import assert from "node:assert/strict";
import test from "node:test";
import { createHttpRunnerAgentToolExecutor, listHttpRunnerAgentTools } from "../src/agent-tools.mjs";

function fixture(overrides = {}) {
  const calls = [];
  const engineService = {
    async executeCommand(...args) {
      calls.push(args);
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const executor = createHttpRunnerAgentToolExecutor({
    engineService,
    cwd: "/workspace/project",
    resolveTestcase: async relativePath => ({ relativePath }),
    inspectTestcase: async (relativePath, resolved) => ({ valid: true, path: relativePath, resolved }),
    listCommands: () => [{ name: "run", available: true }],
    ...overrides,
  });
  return { executor, calls };
}

test("publishes a narrow Agent tool catalog with explicit approval metadata", () => {
  const tools = listHttpRunnerAgentTools();
  assert.deepEqual(tools.map(tool => tool.name), [
    "httprunner.list_commands",
    "httprunner.inspect_testcase",
    "httprunner.run_testcase",
  ]);
  assert.equal(tools.find(tool => tool.name === "httprunner.inspect_testcase").requiresApproval, false);
  assert.equal(tools.find(tool => tool.name === "httprunner.run_testcase").requiresApproval, true);
  assert.equal(tools.find(tool => tool.name === "httprunner.run_testcase").risk, "control");
});

test("lists managed HttpRunner commands without starting a process", async () => {
  const { executor, calls } = fixture();
  assert.deepEqual(await executor.invoke("httprunner.list_commands"), {
    commands: [{ name: "run", available: true }],
  });
  assert.equal(calls.length, 0);
});

test("inspects a testcase through the workspace resolver without executing it", async () => {
  const { executor, calls } = fixture();
  const result = await executor.invoke("httprunner.inspect_testcase", { testcase: "tests/smoke.yaml" });
  assert.equal(result.valid, true);
  assert.equal(result.path, "tests/smoke.yaml");
  assert.equal(calls.length, 0);
});

test("requires explicit approval before resolving or executing a testcase", async () => {
  let resolverCalls = 0;
  const { executor, calls } = fixture({
    resolveTestcase: async relativePath => {
      resolverCalls += 1;
      return { relativePath };
    },
  });
  await assert.rejects(
    executor.invoke("httprunner.run_testcase", { testcase: "tests/smoke.yaml" }),
    error => error.code === "APPROVAL_REQUIRED",
  );
  assert.equal(resolverCalls, 0);
  assert.equal(calls.length, 0);
});

test("executes only the resolved testcase through the managed engine after approval", async () => {
  const { executor, calls } = fixture();
  const controller = new AbortController();
  const outputEvents = [];
  const stateEvents = [];
  const onOutput = event => outputEvents.push(event);
  const onState = event => stateEvents.push(event);

  const result = await executor.invoke("httprunner.run_testcase", { testcase: "tests/smoke.yaml" }, {
    approved: true,
    signal: controller.signal,
    onOutput,
    onState,
  });

  assert.deepEqual(result, { testcase: "tests/smoke.yaml", status: "succeeded", exitCode: 0, signal: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "run");
  assert.deepEqual(calls[0][1], ["tests/smoke.yaml", "--log-json"]);
  assert.equal(calls[0][2].cwd, "/workspace/project");
  assert.equal(calls[0][2].signal, controller.signal);
  assert.equal(calls[0][2].onOutput, onOutput);
  assert.equal(calls[0][2].onState, onState);
});

test("rejects traversal, absolute paths, backslashes, unsupported formats and unknown fields", async () => {
  const { executor, calls } = fixture();
  for (const testcase of ["../outside.yaml", "/etc/passwd.yaml", "C:/outside.yaml", "tests" + String.fromCharCode(92) + "case.yaml", "tests/case.txt", "tests/case" + String.fromCharCode(0) + ".yaml"]) {
    await assert.rejects(
      executor.invoke("httprunner.inspect_testcase", { testcase }),
      error => error.code === "INVALID_TESTCASE_PATH",
    );
  }
  await assert.rejects(
    executor.invoke("httprunner.inspect_testcase", { testcase: "tests/case.yaml", command: "help" }),
    error => error.code === "INVALID_TOOL_INPUT",
  );
  assert.equal(calls.length, 0);
});

test("rejects a workspace resolver that changes the requested relative path", async () => {
  const { executor, calls } = fixture({
    resolveTestcase: async () => ({ relativePath: "../outside.yaml" }),
  });
  await assert.rejects(
    executor.invoke("httprunner.run_testcase", { testcase: "tests/smoke.yaml" }, { approved: true }),
    error => error.code === "TESTCASE_RESOLUTION_FAILED",
  );
  assert.equal(calls.length, 0);
});
