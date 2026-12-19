import assert from "node:assert/strict";
import test from "node:test";
import { createHttpRunnerCordisPlugin } from "../src/cordis-agent-plugin.mjs";

function fixture({ approval = true } = {}) {
  const registrations = [];
  const calls = [];
  const plugin = createHttpRunnerCordisPlugin({
    defineTool: definition => definition,
    executor: {
      async invoke(...args) {
        calls.push(args);
        return { status: "succeeded", commands: [] };
      },
    },
    requestApproval: async request => {
      calls.push(["approval", request]);
      return approval;
    },
  });
  plugin.apply({ tools: { register: tool => registrations.push(tool) } });
  return { plugin, registrations, calls };
}

test("registers all three HttpRunner tools with Cordis tools service", () => {
  const { plugin, registrations } = fixture();
  assert.equal(plugin.name, "httprunner-agent-tools");
  assert.deepEqual(plugin.inject, ["tools"]);
  assert.deepEqual(registrations.map(tool => tool.name), [
    "httprunner.list_commands",
    "httprunner.inspect_testcase",
    "httprunner.run_testcase",
  ]);
});

test("read-only tool registrations delegate to the managed executor", async () => {
  const { registrations, calls } = fixture();
  await registrations[0].execute({});
  await registrations[1].execute({ testcase: "tests/smoke.yaml" });
  assert.deepEqual(calls, [
    ["httprunner.list_commands"],
    ["httprunner.inspect_testcase", { testcase: "tests/smoke.yaml" }],
  ]);
});

test("execution requests host approval before invoking the managed executor", async () => {
  const { registrations, calls } = fixture({ approval: true });
  const result = await registrations[2].execute({ testcase: "tests/smoke.yaml" });
  assert.deepEqual(result, { status: "succeeded", commands: [] });
  assert.deepEqual(calls.map(call => call[0]), ["approval", "httprunner.run_testcase"]);
  assert.deepEqual(calls[1][2], { approved: true });
  assert.equal(calls[0][1].capability, "httprunner.run_testcase");
});

test("denied approval never invokes the testcase executor", async () => {
  const { registrations, calls } = fixture({ approval: false });
  const result = await registrations[2].execute({ testcase: "tests/smoke.yaml" });
  assert.deepEqual(result, { status: "approval_denied", testcase: "tests/smoke.yaml" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "approval");
});

test("propagates executor failures without converting them into success results", async () => {
  const failure = new Error("managed HttpRunner runtime failed");
  const plugin = createHttpRunnerCordisPlugin({
    defineTool: definition => definition,
    executor: { invoke: async () => { throw failure; } },
    requestApproval: async () => true,
  });
  const registrations = [];
  plugin.apply({ tools: { register: tool => registrations.push(tool) } });
  await assert.rejects(
    registrations[0].execute({}),
    error => error === failure,
  );
});

test("propagates approval-provider failures and never starts testcase execution", async () => {
  const approvalFailure = new Error("approval service unavailable");
  const calls = [];
  const plugin = createHttpRunnerCordisPlugin({
    defineTool: definition => definition,
    executor: { invoke: async (...args) => { calls.push(args); return { status: "succeeded" }; } },
    requestApproval: async () => { throw approvalFailure; },
  });
  const registrations = [];
  plugin.apply({ tools: { register: tool => registrations.push(tool) } });
  await assert.rejects(
    registrations[2].execute({ testcase: "tests/smoke.yaml" }),
    error => error === approvalFailure,
  );
  assert.equal(calls.length, 0, "approval infrastructure failure must fail closed");
});

test("renders structured tool results as JSON text without losing fields", async () => {
  const payload = { status: "failed", exitCode: 2, details: { testcase: "tests/smoke.json" } };
  const plugin = createHttpRunnerCordisPlugin({
    defineTool: definition => definition,
    executor: { invoke: async () => payload },
    requestApproval: async () => true,
  });
  const registrations = [];
  plugin.apply({ tools: { register: tool => registrations.push(tool) } });
  const rendered = registrations[0].output.render({}, payload);
  assert.deepEqual(rendered, [{ type: "text", text: JSON.stringify(payload) }]);
});

test("requires the host approval provider and executor", () => {
  assert.throws(() => createHttpRunnerCordisPlugin({ defineTool() {} }), /executor/);
  assert.throws(() => createHttpRunnerCordisPlugin({
    defineTool() {},
    executor: { invoke() {} },
  }), /approval request/);
});
