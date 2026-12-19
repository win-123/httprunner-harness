import test from "node:test";
import assert from "node:assert/strict";
import { executeWorkflowSequence } from "../src/workflow-runner.mjs";

function plan(count = 3) {
  return { runnable: true, steps: Array.from({ length: count }, (_, index) => ({
    nodeId: "node-" + index, title: "Node " + index,
    command: "run", args: ["run", "tests/" + index + ".yaml", "--log-json"],
  })) };
}
function mockEngine(handler = async () => ({ status: "succeeded", exitCode: 0, signal: null })) {
  const calls = [];
  return { calls, executeCommand: async (...args) => { calls.push(args); return handler(...args); } };
}
const resolve = async testcase => ({ relative: testcase });

test("executes request nodes sequentially and records each result", async () => {
  const engine = mockEngine();
  const events = [];
  const result = await executeWorkflowSequence({ preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd(), onEvent: event => events.push(event) });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(engine.calls.map(call => call[1][0]), ["tests/0.yaml", "tests/1.yaml", "tests/2.yaml"]);
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  assert.equal(events.filter(event => event.type === "step-start").length, 3);
  assert.equal(events.filter(event => event.type === "step-complete").length, 3);
});

test("stops after first failed request and marks later nodes skipped", async () => {
  const engine = mockEngine(async () => ({ status: "failed", exitCode: 7, signal: null }));
  const result = await executeWorkflowSequence({ preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd() });
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 7);
  assert.equal(engine.calls.length, 1);
  assert.deepEqual(result.steps.map(step => step.status), ["failed", "skipped", "skipped"]);
});

test("honors cancellation before starting the next request", async () => {
  const controller = new AbortController();
  const engine = mockEngine(async () => { controller.abort(); return { status: "cancelled", exitCode: null, signal: "SIGTERM" }; });
  const result = await executeWorkflowSequence({ preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd(), signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(engine.calls.length, 1);
  assert.deepEqual(result.steps.map(step => step.status), ["cancelled", "skipped", "skipped"]);
});

test("stops safely when testcase resolution fails", async () => {
  const engine = mockEngine();
  const result = await executeWorkflowSequence({ preflight: plan(), engineService: engine, resolveTestcase: async () => { throw new Error("outside workspace"); }, cwd: process.cwd() });
  assert.equal(result.status, "failed");
  assert.equal(engine.calls.length, 0);
  assert.equal(result.steps[0].error, "outside workspace");
  assert.equal(result.steps[1].status, "skipped");
});

test("requires a successful preflight and managed engine", async () => {
  await assert.rejects(() => executeWorkflowSequence({ preflight: { runnable: false, steps: [] }, engineService: mockEngine(), resolveTestcase: resolve }), /preflight/);
  await assert.rejects(() => executeWorkflowSequence({ preflight: plan(), resolveTestcase: resolve }), /engine service/);
});


test("reruns the prefix to rebuild context before the selected node", async () => {
  const engine = mockEngine();
  const events = [];
  const result = await executeWorkflowSequence({
    preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
    startNodeId: "node-1", onEvent: event => events.push(event),
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(engine.calls.map(call => call[1][0]), ["tests/0.yaml", "tests/1.yaml", "tests/2.yaml"]);
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  assert.equal(result.steps[0].contextRebuilt, true);
  assert.equal(result.steps[1].contextRebuilt, undefined);
  assert.equal(result.steps[2].contextRebuilt, undefined);
  assert.equal(events.find(event => event.type === "step-start").contextRebuilt, true);
});

test("rejects a rerun start node outside the preflight plan", async () => {
  await assert.rejects(() => executeWorkflowSequence({
    preflight: plan(), engineService: mockEngine(), resolveTestcase: resolve,
    startNodeId: "missing-node",
  }), /not part of this executable workflow/);
});


test("keeps the remaining suffix skipped when a selected-node rerun fails", async () => {
  const engine = mockEngine(async () => engine.calls.length === 2
    ? ({ status: "failed", exitCode: 9, signal: null })
    : ({ status: "succeeded", exitCode: 0, signal: null }));
  const result = await executeWorkflowSequence({
    preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
    startNodeId: "node-1",
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "failed", "skipped"]);
  assert.equal(result.steps[0].contextRebuilt, true);
  assert.equal(engine.calls.length, 2);
});


test("stops a node rerun when a context-rebuild prefix step fails", async () => {
  const engine = mockEngine(async () => ({ status: "failed", exitCode: 8, signal: null }));
  const result = await executeWorkflowSequence({
    preflight: plan(), engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
    startNodeId: "node-2",
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.steps.map(step => step.status), ["failed", "skipped", "skipped"]);
  assert.equal(result.steps[0].contextRebuilt, true);
  assert.equal(engine.calls.length, 1);
});

test("passes extracted HttpRunner values through extract and assert workflow nodes", async () => {
  const calls = [];
  const engine = {
    async executeCommand(command, args, options) {
      calls.push({ command, args });
      options.onOutput({ stream: "stdout", text: JSON.stringify({ type: "extract", extracted: { access_token: "secret-value", status_code: 200 } }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const preflight = { runnable: true, steps: [
    { nodeId: "login", type: "request", title: "Login", args: ["run", "login.yaml", "--log-json"] },
    { nodeId: "extract-token", type: "extract", title: "Extract token", config: { mappings: [
      { name: "token", fromNodeId: "login", path: "access_token" },
      { name: "status", fromNodeId: "login", path: "status_code" },
    ] } },
    { nodeId: "check-status", type: "assert", title: "Check status", config: { variable: "status", operator: "equals", expected: 200 } },
  ] };
  const result = await executeWorkflowSequence({
    preflight, engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
  });
  assert.equal(result.status, "succeeded");
  assert.equal(calls.length, 1);
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  assert.deepEqual(result.steps[0].extractedNames, ["access_token", "status_code"]);
  assert.deepEqual(result.steps[1].extractedNames, ["token", "status"]);
  assert.deepEqual(result.contextNames.sort(), ["access_token", "status", "status_code", "token"]);
  assert.equal(JSON.stringify(result).includes("secret-value"), false);
});

test("fails an assertion and skips following workflow nodes", async () => {
  const preflight = { runnable: true, steps: [
    { nodeId: "check", type: "assert", title: "Check token", config: { variable: "token", operator: "exists" } },
    { nodeId: "later", type: "request", title: "Later", args: ["run", "later.yaml", "--log-json"] },
  ] };
  const engine = mockEngine();
  const result = await executeWorkflowSequence({
    preflight, engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
  });
  assert.equal(result.status, "failed");
  assert.equal(engine.calls.length, 0);
  assert.deepEqual(result.steps.map(step => step.status), ["failed", "skipped"]);
});


test("injects extracted workflow context into the next testcase using a temporary overlay", async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-workflow-runner-"));
  const login = path.join(root, "login.json");
  const next = path.join(root, "next.json");
  await writeFile(login, JSON.stringify({ config: { variables: {} } }));
  const original = JSON.stringify({ config: { variables: { tenant: "demo" } }, teststeps: [] }, null, 2);
  await writeFile(next, original);
  const calls = [];
  const engine = {
    async executeCommand(command, args, options) {
      calls.push(args[0]);
      if (calls.length === 1) options.onOutput({ stream: "stdout", text: JSON.stringify({ type: "extract", extracted: { access_token: "private-token" } }) + "\n" });
      else {
        const injected = JSON.parse(await readFile(path.join(root, args[0]), "utf8"));
        assert.deepEqual(injected.config.variables, { tenant: "demo", access_token: "private-token", token: "private-token" });
      }
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const preflight = { runnable: true, steps: [
    { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
    { nodeId: "extract", type: "extract", title: "Extract", config: { mappings: [{ name: "token", fromNodeId: "login", path: "access_token" }] } },
    { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
  ] };
  try {
    const result = await executeWorkflowSequence({
      preflight, engineService: engine, cwd: root, startNodeId: "next",
      resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
    });
    assert.equal(result.status, "succeeded");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].startsWith("harness-workflow-"), true);
    assert.equal(await readFile(next, "utf8"), original);
    const leftovers = (await (await import("node:fs/promises")).readdir(root)).filter(name => name.startsWith("harness-workflow-"));
    assert.deepEqual(leftovers, []);
    assert.equal(JSON.stringify(result).includes("private-token"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("fails extraction explicitly when HttpRunner stdout exceeds the capture limit", async () => {
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stdout", text: "x".repeat(1024 * 1024 + 1) });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const preflight = { runnable: true, steps: [
    { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
    { nodeId: "extract", type: "extract", title: "Extract", config: { mappings: [
      { name: "token", fromNodeId: "login", path: "access_token" },
    ] } },
    { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
  ] };
  const result = await executeWorkflowSequence({
    preflight, engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
  });
  assert.equal(result.status, "failed");
  assert.match(result.steps[1].error, /exceeded the 1 MiB capture limit/);
  assert.equal(result.steps[2].status, "skipped");
  assert.equal(result.steps[0].outputTruncated, true);
});


test("fails extraction when captured output is truncated even if the requested value was already seen", async () => {
  let executions = 0;
  const engine = {
    async executeCommand(command, args, options) {
      executions += 1;
      options.onOutput({ stream: "stdout", text: JSON.stringify({
        type: "extract", extracted: { access_token: "captured-before-truncation" },
      }) + "\n" });
      options.onOutput({ stream: "stdout", text: "x".repeat(1024 * 1024 + 1) });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const preflight = { runnable: true, steps: [
    { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
    { nodeId: "extract", type: "extract", title: "Extract", config: { mappings: [
      { name: "token", fromNodeId: "login", path: "access_token" },
    ] } },
    { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
  ] };
  const result = await executeWorkflowSequence({
    preflight, engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "failed", "skipped"]);
  assert.match(result.steps[1].error, /exceeded the 1 MiB capture limit/);
  assert.equal(executions, 1, "the request after the failed extraction must not execute");
});

test("ignores a stale workspace summary when child output only forges the saved message", async () => {
  const { mkdtemp, readFile, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-stale-"));
  const summary = path.join(root, "hrp_summary.json");
  const original = JSON.stringify({ details: [{ in_out: { export_vars: { access_token: "stale-token" } } }] });
  await writeFile(summary, original, "utf8");
  const old = new Date(Date.now() - 5000);
  await utimes(summary, old, old);
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stderr", text: JSON.stringify({ message: "summary saved successfully", path: "hrp_summary.json" }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [{ nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] }] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.deepEqual(result.contextNames, []);
    assert.equal(await readFile(summary, "utf8"), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("accepts a changed HttpRunner summary when its filesystem timestamp collides with the previous file", async () => {
  const { mkdtemp, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-same-mtime-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const timestamp = new Date("2020-01-01T00:00:00.000Z");
  await writeFile(summaryPath, JSON.stringify({ details: [{ in_out: { export_vars: { token: "old-token" } } }] }), "utf8");
  await utimes(summaryPath, timestamp, timestamp);
  const engine = {
    async executeCommand(command, args, options) {
      await writeFile(summaryPath, JSON.stringify({
        details: [{ in_out: { export_vars: { token: "fresh-token" } } }],
      }), "utf8");
      await utimes(summaryPath, timestamp, timestamp);
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully", path: "hrp_summary.json",
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
        { nodeId: "assert", type: "assert", title: "Assert fresh token", config: {
          variable: "token", operator: "equals", expected: "fresh-token",
        } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "succeeded", JSON.stringify(result.steps));
    assert.deepEqual(result.contextNames, ["token"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ignores an unchanged stale timestamped HttpRunner result summary", async () => {
  const { mkdir, mkdtemp, readFile, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-results-stale-"));
  const resultDirectory = path.join(root, "results", "old-run");
  const summaryPath = path.join(resultDirectory, "hrp_summary.json");
  await mkdir(resultDirectory, { recursive: true });
  const original = JSON.stringify({ details: [{ in_out: { export_vars: { token: "stale-token" } } }] });
  await writeFile(summaryPath, original, "utf8");
  const old = new Date(Date.now() - 5000);
  await utimes(summaryPath, old, old);
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully",
        path: path.relative(root, summaryPath),
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [{ nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] }] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.deepEqual(result.contextNames, []);
    assert.equal(await readFile(summaryPath, "utf8"), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts a newly created timestamped HttpRunner result summary", async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-results-new-"));
  const resultDirectory = path.join(root, "results", "new-run");
  const summaryPath = path.join(resultDirectory, "hrp_summary.json");
  const engine = {
    async executeCommand(command, args, options) {
      await mkdir(resultDirectory, { recursive: true });
      await writeFile(summaryPath, JSON.stringify({
        details: [{ in_out: { export_vars: { token: "fresh-token" } } }],
      }), "utf8");
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully",
        path: path.relative(root, summaryPath),
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
        { nodeId: "assert", type: "assert", title: "Assert fresh token", config: {
          variable: "token", operator: "equals", expected: "fresh-token",
        } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "succeeded", JSON.stringify(result.steps));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parallel workflow runs consume only their own timestamped result summaries", async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-results-parallel-"));
  const run = (runId, token) => {
    const resultDirectory = path.join(root, "results", runId);
    const summaryPath = path.join(resultDirectory, "hrp_summary.json");
    const engine = {
      async executeCommand(command, args, options) {
        await new Promise(resolve => setImmediate(resolve));
        await mkdir(resultDirectory, { recursive: true });
        await writeFile(summaryPath, JSON.stringify({
          details: [{ in_out: { export_vars: { token } } }],
        }), "utf8");
        options.onOutput({ stream: "stderr", text: JSON.stringify({
          message: "summary saved successfully",
          path: path.relative(root, summaryPath),
        }) + "\n" });
        return { status: "succeeded", exitCode: 0, signal: null };
      },
    };
    return executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
        { nodeId: "assert", type: "assert", title: "Assert own token", config: {
          variable: "token", operator: "equals", expected: token,
        } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
  };
  try {
    const [first, second] = await Promise.all([
      run("parallel-a", "token-a"),
      run("parallel-b", "token-b"),
    ]);
    assert.equal(first.status, "succeeded", JSON.stringify(first.steps));
    assert.equal(second.status, "succeeded", JSON.stringify(second.steps));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("releases the workspace execution lock after a failed run", async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-lock-recovery-"));
  const resultDirectory = path.join(root, "results", "recovered-run");
  const summaryPath = path.join(resultDirectory, "hrp_summary.json");
  const makeRun = engine => executeWorkflowSequence({
    preflight: { runnable: true, steps: [
      { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
      { nodeId: "assert", type: "assert", title: "Assert token", config: {
        variable: "token", operator: "equals", expected: "recovered-token",
      } },
    ] },
    engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
  });
  const failingEngine = { async executeCommand() { throw new Error("simulated engine failure"); } };
  const succeedingEngine = { async executeCommand(command, args, options) {
    await mkdir(resultDirectory, { recursive: true });
    await writeFile(summaryPath, JSON.stringify({
      details: [{ in_out: { export_vars: { token: "recovered-token" } } }],
    }), "utf8");
    options.onOutput({ stream: "stderr", text: JSON.stringify({
      message: "summary saved successfully",
      path: path.relative(root, summaryPath),
    }) + "\n" });
    return { status: "succeeded", exitCode: 0, signal: null };
  } };
  try {
    const firstPromise = makeRun(failingEngine);
    const secondPromise = makeRun(succeedingEngine);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.status, "failed");
    assert.equal(second.status, "succeeded", JSON.stringify(second.steps));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("serializes parallel workflow runs that share a timestamped result path", async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-results-shared-"));
  const resultDirectory = path.join(root, "results", "shared-run");
  const summaryPath = path.join(resultDirectory, "hrp_summary.json");
  const run = token => {
    const engine = {
      async executeCommand(command, args, options) {
        await new Promise(resolve => setImmediate(resolve));
        await mkdir(resultDirectory, { recursive: true });
        await writeFile(summaryPath, JSON.stringify({
          details: [{ in_out: { export_vars: { token } } }],
        }), "utf8");
        options.onOutput({ stream: "stderr", text: JSON.stringify({
          message: "summary saved successfully",
          path: path.relative(root, summaryPath),
        }) + "\n" });
        return { status: "succeeded", exitCode: 0, signal: null };
      },
    };
    return executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
        { nodeId: "assert", type: "assert", title: "Assert own token", config: {
          variable: "token", operator: "equals", expected: token,
        } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
  };
  try {
    const [first, second] = await Promise.all([run("shared-token-a"), run("shared-token-b")]);
    assert.equal(first.status, "succeeded", JSON.stringify(first.steps));
    assert.equal(second.status, "succeeded", JSON.stringify(second.steps));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts a changed timestamped HttpRunner result summary when its mtime collides", async () => {
  const { mkdir, mkdtemp, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-results-mtime-"));
  const resultDirectory = path.join(root, "results", "2026-12-15-08-00-00");
  const summaryPath = path.join(resultDirectory, "hrp_summary.json");
  const timestamp = new Date("2020-01-01T00:00:00.000Z");
  await mkdir(resultDirectory, { recursive: true });
  await writeFile(summaryPath, JSON.stringify({
    details: [{ in_out: { export_vars: { token: "old-token" } } }],
  }), "utf8");
  await utimes(summaryPath, timestamp, timestamp);
  const engine = {
    async executeCommand(command, args, options) {
      await writeFile(summaryPath, JSON.stringify({
        details: [{ in_out: { export_vars: { token: "fresh-token" } } }],
      }), "utf8");
      await utimes(summaryPath, timestamp, timestamp);
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully",
        path: path.relative(root, summaryPath),
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
        { nodeId: "assert", type: "assert", title: "Assert fresh token", config: {
          variable: "token", operator: "equals", expected: "fresh-token",
        } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "succeeded", JSON.stringify(result.steps));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects a workspace summary symlink that resolves outside the workspace", async t => {
  const { mkdtemp, rm, symlink, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-symlink-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "harness-summary-outside-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const outsideSummary = path.join(outside, "hrp_summary.json");
  await writeFile(outsideSummary, JSON.stringify({
    details: [{ in_out: { export_vars: { token: "outside-token" } } }],
  }), "utf8");
  try {
    try {
      await symlink(outsideSummary, summaryPath);
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) {
        t.skip("symbolic links are unavailable in this environment");
        return;
      }
      throw error;
    }
    const engine = {
      async executeCommand(command, args, options) {
        options.onOutput({ stream: "stderr", text: JSON.stringify({
          message: "summary saved successfully", path: "hrp_summary.json",
        }) + "\n" });
        return { status: "succeeded", exitCode: 0, signal: null };
      },
    };
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "failed");
    assert.match(result.steps[0].error, /outside the workspace/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("rejects an HttpRunner summary larger than the bounded read limit", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-oversize-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 0x20);
  const engine = {
    async executeCommand(command, args, options) {
      await writeFile(summaryPath, oversized);
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully", path: "hrp_summary.json",
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "failed");
    assert.match(result.steps[0].error, /exceeds the 10 MB limit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not delete a workspace summary file based only on child-process output", async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-preserve-"));
  const summary = path.join(root, "hrp_summary.json");
  const original = JSON.stringify({ details: [{ in_out: { export_vars: { access_token: "from-summary" } } }] });
  await writeFile(summary, original, "utf8");
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stderr", text: JSON.stringify({ message: "summary saved successfully", path: "hrp_summary.json" }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [{ nodeId: "run", type: "request", title: "Run", args: ["run", "case.json", "--log-json"] }] },
      engineService: engine, resolveTestcase: async relative => ({ relative }), cwd: root,
    });
    assert.equal(result.status, "succeeded");
    assert.equal(await readFile(summary, "utf8"), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("preserves extracted special property names without changing object prototypes", async () => {
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stdout", text: JSON.stringify({
        type: "extract",
        extracted: JSON.parse('{"__proto__":{"polluted":true},"constructor":"safe-constructor","token":"safe-token"}'),
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  const result = await executeWorkflowSequence({
    preflight: { runnable: true, steps: [
      { nodeId: "request", type: "request", title: "Request", args: ["run", "case.yaml", "--log-json"] },
      { nodeId: "assert-proto", type: "assert", title: "Check own proto key", config: { variable: "__proto__", operator: "exists" } },
    ] },
    engineService: engine, resolveTestcase: resolve, cwd: process.cwd(),
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.contextNames.sort(), ["__proto__", "constructor", "token"]);
  assert.equal(({}).polluted, undefined);
});

test("reports assertion failure details consistently in result and completion event", async () => {
  const events = [];
  const result = await executeWorkflowSequence({
    preflight: { runnable: true, steps: [
      { nodeId: "check", type: "assert", title: "Check status", config: { variable: "http_status", operator: "equals", expected: 200 } },
      { nodeId: "later", type: "request", title: "Later", args: ["run", "later.yaml", "--log-json"] },
    ] },
    engineService: mockEngine(), resolveTestcase: resolve, cwd: process.cwd(),
    onEvent: event => events.push(event),
  });
  const step = result.steps[0];
  const completion = events.find(event => event.type === "step-complete" && event.nodeId === "check");
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 1);
  assert.equal(step.status, "failed");
  assert.equal(step.exitCode, 1);
  assert.deepEqual(step.assertion, { variable: "http_status", operator: "equals", passed: false });
  assert.equal(step.error, "Workflow assertion failed for variable: http_status");
  assert.deepEqual(completion.assertion, step.assertion);
  assert.equal(completion.error, step.error);
  assert.equal(result.steps[1].status, "skipped");
});

test("later request and extract mappings override earlier workflow variables", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-variable-precedence-"));
  await writeFile(path.join(root, "first.yaml"), JSON.stringify({ config: { variables: {} } }));
  await writeFile(path.join(root, "second.yaml"), JSON.stringify({ config: { variables: {} } }));
  let calls = 0;
  const engine = {
    async executeCommand(command, args, options) {
      calls += 1;
      const value = calls === 1 ? "from-first-request" : "from-second-request";
      options.onOutput({ stream: "stdout", text: JSON.stringify({ type: "extract", extracted: { shared: value } }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "first", type: "request", title: "First", args: ["run", "first.yaml", "--log-json"] },
        { nodeId: "second", type: "request", title: "Second", args: ["run", "second.yaml", "--log-json"] },
        { nodeId: "remap", type: "extract", title: "Remap", config: { mappings: [{ name: "shared", fromNodeId: "first", path: "shared" }] } },
        { nodeId: "check", type: "assert", title: "Check precedence", config: { variable: "shared", operator: "equals", expected: "from-first-request" } },
      ] },
      engineService: engine, resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }), cwd: root,
    });
    assert.equal(result.status, "succeeded");
    assert.equal(calls, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("cleans temporary testcase overlays after engine errors, failures, and cancellation", async () => {
  const { mkdtemp, readdir, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  for (const mode of ["throw", "failed", "cancelled"]) {
    const root = await mkdtemp(path.join(os.tmpdir(), "harness-overlay-cleanup-"));
    await writeFile(path.join(root, "login.json"), JSON.stringify({ config: { variables: {} } }));
    await writeFile(path.join(root, "next.json"), JSON.stringify({ config: { variables: {} } }));
    const controller = new AbortController();
    let calls = 0;
    const engine = {
      async executeCommand(command, args, options) {
        calls += 1;
        if (calls === 1) {
          options.onOutput({ stream: "stdout", text: JSON.stringify({
            type: "extract", extracted: { access_token: "cleanup-secret" },
          }) + "\n" });
          return { status: "succeeded", exitCode: 0, signal: null };
        }
        if (mode === "throw") throw new Error("engine transport failed");
        if (mode === "cancelled") {
          controller.abort();
          return { status: "cancelled", exitCode: null, signal: "SIGTERM" };
        }
        return { status: "failed", exitCode: 17, signal: null };
      },
    };
    try {
      const result = await executeWorkflowSequence({
        preflight: { runnable: true, steps: [
          { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
          { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
        ] },
        engineService: engine,
        resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
        cwd: root,
        signal: controller.signal,
      });
      assert.equal(result.status, mode === "cancelled" ? "cancelled" : "failed", mode);
      assert.equal(calls, 2, mode);
      assert.deepEqual((await readdir(root)).filter(name => name.startsWith("harness-workflow-")), [], mode);
      assert.equal((await readdir(root)).sort().join(","), "login.json,next.json", mode);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});


test("cleans a testcase overlay when Summary snapshot fails before engine startup", async () => {
  const { mkdir, mkdtemp, readdir, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-overlay-snapshot-failure-"));
  const resultsDirectory = path.join(root, "results");
  await mkdir(resultsDirectory);
  await writeFile(path.join(root, "login.json"), JSON.stringify({ config: { variables: {} } }));
  await writeFile(path.join(root, "next.json"), JSON.stringify({ config: { variables: {} } }));
  let calls = 0;
  const engine = {
    async executeCommand(command, args, options) {
      calls += 1;
      if (calls === 1) {
        await Promise.all(Array.from({ length: 5001 }, (_, index) =>
          writeFile(path.join(resultsDirectory, "entry-" + index), "x")));
        options.onOutput({ stream: "stdout", text: JSON.stringify({
          type: "extract", extracted: { access_token: "overlay-cleanup-token" },
        }) + "\n" });
      }
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
        { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
      cwd: root,
    });
    assert.equal(result.status, "failed");
    assert.match(result.steps[1].error, /too many entries to safely snapshot/);
    assert.equal(calls, 1, "the engine must not start after the unsafe snapshot fails");
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith("harness-workflow-")), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails the workflow with an explicit diagnostic when overlay cleanup fails", async () => {
  const { mkdir, mkdtemp, readdir, rm, unlink, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-overlay-cleanup-error-"));
  await writeFile(path.join(root, "login.json"), JSON.stringify({ config: { variables: {} } }));
  await writeFile(path.join(root, "next.json"), JSON.stringify({ config: { variables: {} } }));
  let calls = 0;
  const engine = {
    async executeCommand(command, args, options) {
      calls += 1;
      if (calls === 1) {
        options.onOutput({ stream: "stdout", text: JSON.stringify({
          type: "extract", extracted: { access_token: "cleanup-secret" },
        }) + "\n" });
      } else {
        const overlayPath = path.join(root, args[0]);
        await unlink(overlayPath);
        await mkdir(overlayPath);
        await writeFile(path.join(overlayPath, "blocker"), "prevent non-recursive removal");
      }
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
        { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
        { nodeId: "later", type: "request", title: "Later", args: ["run", "next.json", "--log-json"] },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
      cwd: root,
    });
    assert.equal(result.status, "failed");
    assert.match(result.steps[1].error, /temporary testcase overlay cleanup failed/i);
    assert.equal(calls, 2);
    assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "failed", "skipped"]);
    assert.equal((await readdir(root)).some(name => name.startsWith("harness-workflow-")), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("retains engine and overlay cleanup diagnostics when both fail", async () => {
  const { mkdir, mkdtemp, rm, unlink, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-overlay-dual-error-"));
  await writeFile(path.join(root, "login.json"), JSON.stringify({ config: { variables: {} } }));
  await writeFile(path.join(root, "next.json"), JSON.stringify({ config: { variables: {} } }));
  let calls = 0;
  const engine = {
    async executeCommand(command, args, options) {
      calls += 1;
      if (calls === 1) {
        options.onOutput({ stream: "stdout", text: JSON.stringify({
          type: "extract", extracted: { access_token: "cleanup-secret" },
        }) + "\n" });
        return { status: "succeeded", exitCode: 0, signal: null };
      }
      const overlayPath = path.join(root, args[0]);
      await unlink(overlayPath);
      await mkdir(overlayPath);
      await writeFile(path.join(overlayPath, "blocker"), "prevent removal");
      throw new Error("engine crashed before cleanup");
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
        { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
      cwd: root,
    });
    assert.equal(result.status, "failed");
    assert.match(result.steps[1].error, /engine crashed before cleanup/);
    assert.match(result.steps[1].error, /temporary testcase cleanup failed/);
    assert.equal(calls, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("uses a fresh HttpRunner summary to recover extracted values when JSON logs omit them", async () => {
  const { mkdtemp, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-extract-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const summary = {
    success: true,
    details: [{
      success: true,
      records: [{
        name: "login",
        step_type: "request",
        success: true,
        export_vars: { access_token: "summary-token", account: { id: 42 } },
      }],
      in_out: { export_vars: { refresh_token: "summary-refresh-token" } },
    }],
  };
  const engine = {
    async executeCommand(command, args, options) {
      await writeFile(summaryPath, JSON.stringify(summary), "utf8");
      const future = new Date(Date.now() + 2000);
      await utimes(summaryPath, future, future);
      options.onOutput({ stream: "stderr", text: JSON.stringify({
        message: "summary saved successfully", path: "hrp_summary.json",
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.yaml", "--log-json"] },
        { nodeId: "extract", type: "extract", title: "Extract summary values", config: { mappings: [
          { name: "access_token", fromNodeId: "login", path: "access_token" },
          { name: "account_id", fromNodeId: "login", path: "account.id" },
          { name: "refresh_token", fromNodeId: "login", path: "refresh_token" },
        ] } },
        { nodeId: "assert", type: "assert", title: "Assert recovered token", config: {
          variable: "access_token", operator: "equals", expected: "summary-token",
        } },
        { nodeId: "assert-account", type: "assert", title: "Assert nested summary value", config: {
          variable: "account_id", operator: "equals", expected: 42,
        } },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative }),
      cwd: root,
    });
    assert.equal(result.status, "succeeded");
    assert.deepEqual(result.contextNames, ["access_token", "account", "refresh_token", "account_id"]);
    assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded", "succeeded"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("executes a download node, reports integrity metadata, and continues the workflow", async () => {
  const { createServer } = await import("node:http");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createHash } = await import("node:crypto");
  const payload = Buffer.from("workflow-download-runner-fixture");
  const digest = createHash("sha256").update(payload).digest("hex");
  const server = createServer((req, res) => { res.writeHead(200, { "content-length": String(payload.length) }); res.end(payload); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-download-runner-"));
  const engine = mockEngine();
  try {
    const preflight = { runnable: true, steps: [
      { nodeId: "download", type: "download", title: "Download", config: {
        url: "http://127.0.0.1:" + server.address().port + "/artifact",
        outputPath: "artifacts/report.bin", expectedSha256: digest,
      } },
      { nodeId: "after", type: "request", title: "After", args: ["run", "tests/after.yaml", "--log-json"] },
    ] };
    const result = await executeWorkflowSequence({ preflight, engineService: engine, resolveTestcase: resolve, cwd: root });
    assert.equal(result.status, "succeeded");
    assert.equal(result.steps[0].status, "succeeded");
    assert.equal(result.steps[0].artifact.sha256, digest);
    assert.deepEqual(await readFile(path.join(root, "artifacts/report.bin")), payload);
    assert.equal(engine.calls.length, 1);
    assert.equal(result.steps[1].status, "succeeded");
  } finally { server.close(); await rm(root, { recursive: true, force: true }); }
});

test("stops the workflow and skips following nodes when artifact download fails", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-download-fail-"));
  const engine = mockEngine();
  try {
    const preflight = { runnable: true, steps: [
      { nodeId: "download", type: "download", title: "Download", config: {
        url: "file:///etc/passwd", outputPath: "report.txt",
      } },
      { nodeId: "after", type: "request", title: "After", args: ["run", "tests/after.yaml", "--log-json"] },
    ] };
    const result = await executeWorkflowSequence({ preflight, engineService: engine, resolveTestcase: resolve, cwd: root });
    assert.equal(result.status, "failed");
    assert.equal(result.steps[0].status, "failed");
    assert.equal(result.steps[1].status, "skipped");
    assert.equal(engine.calls.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("workflow context overrides testcase defaults without losing nested or unrelated variables", async () => {
  const { mkdtemp, readFile, readdir, rm, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-context-precedence-"));
  const login = path.join(root, "login.json");
  const next = path.join(root, "next.json");
  await writeFile(login, JSON.stringify({ config: { variables: {} } }));
  const original = JSON.stringify({
    config: { variables: { token: "testcase-default", tenant: "tenant-a", nested: { keep: true, mode: "default" } } },
    teststeps: [],
  }, null, 2);
  await writeFile(next, original);
  const observed = [];
  const engine = {
    async executeCommand(command, args, options) {
      if (args[0] === "login.json") {
        options.onOutput({ stream: "stdout", text: JSON.stringify({
          type: "extract",
          extracted: { token: "workflow-token", nested: { mode: "workflow", roles: ["reader", "writer"] } },
        }) + "\n" });
      } else {
        const overlayPath = path.join(root, args[0]);
        const injected = JSON.parse(await readFile(overlayPath, "utf8"));
        assert.deepEqual(injected.config.variables, {
          token: "workflow-token",
          tenant: "tenant-a",
          nested: { mode: "workflow", roles: ["reader", "writer"] },
        });
        observed.push(overlayPath);
      }
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.json", "--log-json"] },
        { nodeId: "next", type: "request", title: "Next", args: ["run", "next.json", "--log-json"] },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative, absolute: path.join(root, relative) }),
      cwd: root,
    });
    assert.equal(result.status, "succeeded");
    assert.equal(observed.length, 1);
    await assert.rejects(() => readFile(observed[0], "utf8"), { code: "ENOENT" });
    assert.equal(await readFile(next, "utf8"), original);
    assert.deepEqual((await readdir(root)).sort(), ["login.json", "next.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("recovers extracted variables when the HttpRunner summary notice is written to stdout", async () => {
  const { mkdtemp, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-stdout-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const summary = {
    success: true,
    details: [{
      success: true,
      records: [{
        name: "login",
        step_type: "request",
        success: true,
        export_vars: { access_token: "stdout-summary-token", profile: { id: 73 } },
      }],
      in_out: { export_vars: { refresh_token: "stdout-refresh-token" } },
    }],
  };
  const engine = {
    async executeCommand(command, args, options) {
      await writeFile(summaryPath, JSON.stringify(summary), "utf8");
      const future = new Date(Date.now() + 2000);
      await utimes(summaryPath, future, future);
      options.onOutput({ stream: "stdout", text: JSON.stringify({
        message: "summary saved successfully", path: "hrp_summary.json",
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.yaml", "--log-json"] },
        { nodeId: "extract", type: "extract", title: "Extract summary values", config: { mappings: [
          { name: "access_token", fromNodeId: "login", path: "access_token" },
          { name: "profile_id", fromNodeId: "login", path: "profile.id" },
          { name: "refresh_token", fromNodeId: "login", path: "refresh_token" },
        ] } },
        { nodeId: "assert-token", type: "assert", title: "Assert stdout summary token", config: {
          variable: "access_token", operator: "equals", expected: "stdout-summary-token",
        } },
        { nodeId: "assert-profile", type: "assert", title: "Assert nested summary value", config: {
          variable: "profile_id", operator: "equals", expected: 73,
        } },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative }),
      cwd: root,
    });
    assert.equal(result.status, "succeeded");
    assert.deepEqual(result.contextNames, ["access_token", "profile", "refresh_token", "profile_id"]);
    assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded", "succeeded"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("finds the final HttpRunner summary notice after verbose output exceeds the capture limit", async () => {
  const { mkdtemp, rm, utimes, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-summary-output-tail-"));
  const summaryPath = path.join(root, "hrp_summary.json");
  const summary = {
    success: true,
    details: [{
      success: true,
      records: [],
      in_out: { export_vars: { access_token: "tail-summary-token" } },
    }],
  };
  const engine = {
    async executeCommand(command, args, options) {
      options.onOutput({ stream: "stdout", text: "verbose HttpRunner diagnostic\n".repeat(50000) });
      await writeFile(summaryPath, JSON.stringify(summary), "utf8");
      const future = new Date(Date.now() + 2000);
      await utimes(summaryPath, future, future);
      options.onOutput({ stream: "stdout", text: JSON.stringify({
        message: "summary saved successfully", path: "hrp_summary.json",
      }) + "\n" });
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const result = await executeWorkflowSequence({
      preflight: { runnable: true, steps: [
        { nodeId: "login", type: "request", title: "Login", args: ["run", "login.yaml", "--log-json"] },
        { nodeId: "extract", type: "extract", title: "Extract summary token", config: { mappings: [
          { name: "access_token", fromNodeId: "login", path: "access_token" },
        ] } },
        { nodeId: "assert", type: "assert", title: "Assert recovered token", config: {
          variable: "access_token", operator: "equals", expected: "tail-summary-token",
        } },
      ] },
      engineService: engine,
      resolveTestcase: async relative => ({ relative }),
      cwd: root,
    });
    assert.equal(result.status, "succeeded", JSON.stringify(result.steps));
    assert.equal(result.steps[0].outputTruncated, true);
    assert.deepEqual(result.steps[0].extractedNames, ["access_token"]);
    assert.deepEqual(result.steps.map(step => step.status), ["succeeded", "succeeded", "succeeded"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("serializes separate workflow executions that target the same workspace", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const cwd = await mkdtemp(path.join(os.tmpdir(), "harness-workflow-sequence-lock-"));
  let active = 0;
  let maximumActive = 0;
  const engineService = {
    async executeCommand() {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise(resolve => setTimeout(resolve, 80));
      active -= 1;
      return { status: "succeeded", exitCode: 0, signal: null };
    },
  };
  try {
    const execute = () => executeWorkflowSequence({
      preflight: plan(1), engineService, resolveTestcase: resolve, cwd,
    });
    const results = await Promise.all([execute(), execute()]);
    assert.deepEqual(results.map(result => result.status), ["succeeded", "succeeded"]);
    assert.equal(maximumActive, 1, "two workflows must not execute HttpRunner concurrently in one workspace");
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
