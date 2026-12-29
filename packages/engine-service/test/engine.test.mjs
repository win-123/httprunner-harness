import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { HttpRunnerEngineService, HttpRunnerManagedService, listHttpRunnerCommands, validateMcpToolArguments, normalizeMcpToolList } from "../src/index.mjs";
function fakeChild() {
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.pid = 123; return child;
}
test("normalizes MCP tool definitions and rejects malformed or duplicate entries", () => {
  assert.deepEqual(normalizeMcpToolList({ tools: [{ name: "ping" }] }), [
    { name: "ping", description: "", inputSchema: { type: "object", properties: {} } },
  ]);
  for (const tools of [
    [{ name: " " }], [null], [{ name: "duplicate" }, { name: "duplicate" }],
    [{ name: "bad-description", description: 42 }], [{ name: "bad-schema", inputSchema: [] }],
    [{ name: "bad-properties", inputSchema: { properties: [] } }],
    [{ name: "bad-required", inputSchema: { required: "value" } }],
    [{ name: "bad-child", inputSchema: { properties: { nested: null } } }],
    [{ name: "bad-pattern", inputSchema: { pattern: "[" } }],
  ]) assert.throws(() => normalizeMcpToolList({ tools }), /MCP tool|MCP tools\/list/);
});

test("executes supported commands through the managed runtime", async () => {
  const child = fakeChild(); let received;
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } } });
  const promise = engine.executeCommand("convert", ["case.json", "-o", "case.yaml"]);
  await new Promise(resolve => setImmediate(resolve)); child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(received[0], ["convert", "case.json", "-o", "case.yaml"]);
});
test("executes HttpRunner Boomer load tests through the managed Go runtime without initializing Python", async () => {
  const child = fakeChild(); let received; let pythonInitialized = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: { initialize: async () => { pythonInitialized++; throw new Error("Boomer must not initialize Python"); } },
  });
  const args = ["testcases/load.yaml", "--spawn-count", "100", "--spawn-rate", "10", "--loop-count", "20", "--max-rps", "500"];
  const promise = engine.executeCommand("boom", args, { cwd: "/workspace/project" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["boom", ...args]);
  assert.equal(received[1].cwd, "/workspace/project");
  assert.equal(pythonInitialized, 0);
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
});

test("runs ordinary YAML/JSON cases through the Go runtime without initializing Python", async () => {
  const child = fakeChild(); let received; let pythonInitialized = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: {
      pythonVenvPath: "/app-data/runtime/python-venv",
      spawnHrp: async (...args) => { received = args; return child; },
    },
    pythonRuntimeManager: {
      initialize: async () => { pythonInitialized++; throw new Error("plain Go testcase must not initialize Python"); },
    },
  });
  const args = [
    "suite.yaml",
    "--continue-on-failure",
    "--log-requests-off",
    "--http-stat",
    "--log-plugin",
    "--proxy-url", "http://127.0.0.1:8888",
    "--case-timeout", "12",
    "--mcp-config", "./mcp.json",
    "--gen-html-report",
  ];
  const promise = engine.executeCommand("run", args, { cwd: "/workspace/project" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["run", ...args],
    "ordinary API testcase execution must not initialize or select Python");
  assert.equal(received[1].cwd, "/workspace/project");
  assert.equal(pythonInitialized, 0);
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
});

test("initializes Python for run only when the project declares a Python plugin", async () => {
  const child = fakeChild(); let received; let initialized = 0; let inspected;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => {
        initialized++;
        return { executable: "/app/python/bin/python3", binDir: "/app/python/bin", venvDir: "/app/python-venv" };
      },
    },
    requiresPythonRuntime: async (cwd, args) => {
      inspected = { cwd, args };
      return true;
    },
  });
  const promise = engine.executeCommand("run", ["case.yaml"], { cwd: "/workspace/project" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(inspected, { cwd: "/workspace/project", args: ["case.yaml"] });
  assert.equal(initialized, 1);
  assert.deepEqual(received[0], ["--venv", "/app/python-venv", "run", "case.yaml"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("fails closed when a detected debugtalk.py plugin has no Python runtime", async () => {
  let spawned = false;
  const engine = new HttpRunnerEngineService({
    runtimeManager: {
      spawnHrp: async () => { spawned = true; throw new Error("must not spawn without Python plugin support"); },
    },
    requiresPythonRuntime: async () => true,
  });
  await assert.rejects(
    engine.executeCommand("run", ["case.yaml"], { cwd: "/workspace/project" }),
    /contains debugtalk\.py, but the managed Python runtime is unavailable/i,
  );
  assert.equal(spawned, false);
});

test("passes the application-managed Python venv to Python build commands", async () => {
  const child = fakeChild(); let received;
  const pythonVenvPath = "/app-data/runtime/python-venv";
  const engine = new HttpRunnerEngineService({
    runtimeManager: {
      pythonVenvPath,
      spawnHrp: async (...args) => { received = args; return child; },
    },
  });
  const promise = engine.executeCommand("build", ["case.yaml"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["--venv", pythonVenvPath, "build", "case.yaml"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});


test("initializes bundled Python and injects its PATH and venv for plugin commands", async () => {
  const child = fakeChild(); let received; let initialized = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => {
        initialized++;
        return { executable: "/app/python/bin/python3", binDir: "/app/python/bin", venvDir: "/app/python-venv" };
      },
    },
  });
  const promise = engine.executeCommand("build", ["case.yaml"], { env: { PATH: "/custom/bin", EXISTING: "yes" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(initialized, 1);
  assert.deepEqual(received[0], ["--venv", "/app/python-venv", "build", "case.yaml"]);
  assert.equal(received[1].env.PATH, ["/app/python/bin", "/custom/bin"].join(path.delimiter));
  assert.equal(received[1].env.HTTPRUNNER_MANAGED_PYTHON, "/app/python/bin/python3");
  assert.equal(received[1].env.EXISTING, "yes");
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("selects the installed project Python environment for plugin commands", async () => {
  const child = fakeChild(); let received; let resolvedCwd;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async cwd => { resolvedCwd = cwd; return "/data/project-venv"; },
  });
  const promise = engine.executeCommand("pytest", ["tests"], { cwd: "/workspace/project" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resolvedCwd, "/workspace/project");
  assert.deepEqual(received[0], ["--venv", "/data/project-venv", "pytest", "tests"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("selects the project Python environment for startproject", async () => {
  const child = fakeChild(); let received; let state;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async cwd => {
      assert.equal(cwd, "/workspace");
      return "/workspace/.venv";
    },
  });
  const promise = engine.executeCommand("startproject", ["demo"], {
    cwd: "/workspace",
    onState: value => { state = value; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["--venv", "/workspace/.venv", "startproject", "demo"]);
  assert.equal(received[1].env.HTTPRUNNER_MANAGED_PYTHON, "/managed/python");
  assert.equal(state.python.source, "project");
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("rejects invalid project Python environment resolver paths", async () => {
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => { throw new Error("must not spawn"); } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async () => "../outside",
  });
  await assert.rejects(engine.executeCommand("pytest", ["tests"], { cwd: "/workspace" }), /invalid virtual environment path/i);
});

test("does not add Python venv flags to commands that do not need Python plugins", async () => {
  const child = fakeChild(); let received;
  const engine = new HttpRunnerEngineService({
    runtimeManager: {
      pythonVenvPath: "/app-data/runtime/python-venv",
      spawnHrp: async (...args) => { received = args; return child; },
    },
  });
  const promise = engine.executeCommand("convert", ["case.json"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["convert", "case.json"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("lists the pinned HttpRunner v5 CLI command names and lifecycle availability", () => {
  const commands = listHttpRunnerCommands();
  const byName = new Map(commands.map(item => [item.name, item]));
  for (const name of ["adb", "boom", "build", "completion", "convert", "help", "ios", "pytest", "report", "run", "startproject", "wiki"]) {
    assert.equal(byName.get(name)?.available, true, name + " must be available as a one-shot command");
  }
  for (const name of ["mcp-server", "mcphost", "server"]) {
    assert.equal(byName.get(name)?.available, false, name + " requires managed-service lifecycle support");
  }
  assert.equal(byName.has("mcp-host"), false, "the upstream command is mcphost, not mcp-host");
  assert.equal(byName.has("android"), false, "Android device utilities are exposed as adb, not android");
  assert.equal(byName.has("scaffold"), false, "the upstream command is startproject");
});

test("keeps the legacy scaffold entry point mapped to managed upstream startproject", async () => {
  const child = fakeChild(); let received; let initialized = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => {
        initialized++;
        return { executable: "/app/python/bin/python3", binDir: "/app/python/bin", venvDir: "/app/python-venv" };
      },
    },
  });
  const promise = engine.executeCommand("scaffold", ["demo-project"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(initialized, 1);
  assert.deepEqual(received[0], ["--venv", "/app/python-venv", "startproject", "demo-project"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});
test("executes mcphost --dump as a finite managed-runtime command", async () => {
  const child = fakeChild(); let received; const output = [];
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
  });
  const promise = engine.executeCommand("mcphost", [
    "--mcp-config", "./mcp.json", "--dump", "./output/tools.json",
  ], {
    cwd: "/workspace/project",
    onOutput: event => output.push(event),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], [
    "mcphost", "--mcp-config", "./mcp.json", "--dump", "./output/tools.json",
  ], "mcphost --dump must preserve upstream arguments and use the managed runtime");
  assert.equal(received[1].cwd, "/workspace/project");
  child.stdout.write("exported MCP tools\\n");
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(output, [{ stream: "stdout", text: "exported MCP tools\\n" }]);
});

test("rejects unsupported command lifecycle and unsafe arguments", async () => {
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(engine.executeCommand("mcp-server", []), /managed-service/);
  await assert.rejects(engine.executeCommand("mcphost", []), /managed-service/);
  await assert.rejects(engine.executeCommand("not-a-command", []), /Unknown HttpRunner command/);
  await assert.rejects(engine.executeCommand("run", ["bad\0arg"]), /safe strings/);
  await assert.rejects(engine.executeCommand("run", Array(129).fill("x")), /128/);
});
test("validates timeouts and cancellation", async () => {
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(engine.execute(["run"], { timeoutMs: 0 }), /positive finite/);
  const controller = new AbortController(); controller.abort();
  assert.deepEqual(await engine.execute(["run"], { signal: controller.signal }), { status: "cancelled", exitCode: null, signal: null });
});
test("captures stdout and stderr as structured output events", async () => {
  const child = fakeChild(), output = [], states = [];
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { onOutput: event => output.push(event), onState: state => states.push(state) });
  await new Promise(resolve => setImmediate(resolve));
  child.stdout.write("case started\n");
  child.stderr.write("warning\n");
  child.emit("close", 0, null);
  assert.deepEqual(await promise, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(output, [{ stream: "stdout", text: "case started\n" }, { stream: "stderr", text: "warning\n" }]);
  assert.equal(states[0].status, "running");
});
test("marks a process as timed out and terminates it", async () => {
  const child = fakeChild();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const result = await engine.execute(["run"], { timeoutMs: 5 });
  assert.equal(result.status, "timed_out");
  assert.equal(child.killed, true);
});

test("escalates an unresponsive HttpRunner process from SIGTERM to SIGKILL on timeout", async () => {
  const child = fakeChild();
  const signals = [];
  child.kill = signal => {
    signals.push(signal);
    child.killed = true;
    if (signal === "SIGKILL") {
      child.exitCode = 1;
      queueMicrotask(() => {
        child.emit("exit", 1, "SIGKILL");
        child.emit("close", 1, "SIGKILL");
      });
    }
    return true;
  };
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => child },
    terminationGraceMs: 5,
  });
  const result = await engine.execute(["run"], { timeoutMs: 5 });
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"],
    "an unresponsive child must receive forced termination after the grace period");
  assert.deepEqual(result, { status: "timed_out", exitCode: 1, signal: "SIGKILL" });
});

test("does not report a false timeout while an exited process stdio is closing", async () => {
  const child = fakeChild();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const execution = engine.execute(["pytest", "--help"], { timeoutMs: 15 });
  await new Promise(resolve => setImmediate(resolve));
  child.exitCode = 0;
  child.emit("exit", 0, null);
  // Simulate Windows pipe handles draining after the process has exited.
  await new Promise(resolve => setTimeout(resolve, 30));
  child.emit("close", 0, null);
  assert.deepEqual(await execution, { status: "succeeded", exitCode: 0, signal: null });
  assert.equal(child.killed, undefined, "an exited process must not be terminated during stdio drain");
});
test("propagates process spawn errors and removes active listeners", async () => {
  const child = fakeChild();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"]);
  await new Promise(resolve => setImmediate(resolve));
  child.emit("error", new Error("spawn failed"));
  await assert.rejects(promise, /spawn failed/);
});
test("cancels a running process", async () => {
  const child = fakeChild(), controller = new AbortController();
  const engine = new HttpRunnerEngineService({ runtimeManager: { spawnHrp: async () => child } });
  const promise = engine.execute(["run"], { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  assert.deepEqual(await promise, { status: "cancelled", exitCode: null, signal: "SIGTERM" });
});


test("validates the managed MCP request timeout", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const runtimeManager = { spawnHrp: async () => { throw new Error("not used"); } };
  for (const requestTimeoutMs of [0, -1, NaN, Infinity, -Infinity, "100"]) {
    assert.throws(
      () => new HttpRunnerMcpService({ runtimeManager, requestTimeoutMs }),
      { name: "RangeError", message: "requestTimeoutMs must be a positive finite number." },
    );
  }
  assert.doesNotThrow(() => new HttpRunnerMcpService({ runtimeManager, requestTimeoutMs: 1 }));
});

test("manages HttpRunner server lifecycle, output, stop and exit state", async () => {
  const child = fakeChild(); let received; const output = [];
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    command: "server",
    args: ["--port", "8080"],
    onOutput: event => output.push(event),
  });
  assert.equal(service.getStatus().state, "stopped");
  const started = await service.start({ cwd: "/workspace" });
  assert.equal(started.state, "running");
  assert.deepEqual(received[0], ["server", "--port", "8080"]);
  assert.deepEqual(received[1].stdio, ["pipe", "pipe", "pipe"]);
  child.stdout.write("server listening");
  assert.deepEqual(output, [{ command: "server", stream: "stdout", text: "server listening" }]);
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);
  assert.equal(child.killed, true);
});

test("marks HttpRunner server failed when stderr reports a fatal bind startup error", async () => {
  const child = fakeChild();
  const output = [];
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "server",
    onOutput: event => output.push(event),
  });
  await service.start();
  child.stderr.write("HTTP server failed to start: listen tcp 127.0.0.1:8080: bind: address already in use");
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.getStatus().running, true, "the child remains tracked until its close event");
  assert.equal(child.killed, true, "fatal server startup errors must stop the child process");
  await new Promise(resolve => setImmediate(resolve));
  const status = service.getStatus();
  assert.equal(status.state, "failed");
  assert.equal(status.running, false);
  assert.match(status.error, /HTTP server failed to start/);
  assert.match(output.map(event => event.text).join(""), /address already in use/);
});

test("waits for managed process spawn before honoring shutdown", async () => {
  let resolveSpawn;
  const child = fakeChild();
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: () => new Promise(resolve => { resolveSpawn = resolve; }) },
    command: "server",
  });
  const starting = service.start();
  const stopping = service.stop();
  const repeatedStop = service.stop();
  assert.equal(stopping, repeatedStop, "concurrent shutdown calls must share one operation");
  assert.equal(service.getStatus().state, "starting");
  assert.equal(child.killed, undefined);
  resolveSpawn(child);
  await starting;
  const stopped = await stopping;
  assert.equal(child.killed, true, "the process created during startup must receive shutdown");
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);
});

test("rejects duplicate managed-service starts while the first spawn is pending", async () => {
  let resolveSpawn;
  let spawnCount = 0;
  const child = fakeChild();
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: () => { spawnCount += 1; return new Promise(resolve => { resolveSpawn = resolve; }); } },
    command: "server",
  });
  const first = service.start();
  await assert.rejects(service.start(), /service is already active/);
  assert.equal(spawnCount, 1, "only one child may be spawned for concurrent starts");
  resolveSpawn(child);
  assert.equal((await first).state, "running");
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);
});

test("recovers after a managed-service spawn failure and preserves failure during concurrent stop", async () => {
  let rejectSpawn;
  let attempts = 0;
  const child = fakeChild();
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: () => {
      attempts += 1;
      if (attempts === 1) return new Promise((resolve, reject) => { rejectSpawn = reject; });
      return Promise.resolve(child);
    } },
    command: "mcphost",
  });
  const first = service.start();
  const stopping = service.stop();
  rejectSpawn(new Error("initial spawn unavailable"));
  await assert.rejects(first, /initial spawn unavailable/);
  const stopped = await stopping;
  assert.equal(stopped.state, "failed");
  assert.equal(stopped.running, false);
  assert.match(stopped.error, /initial spawn unavailable/);
  const restarted = await service.start();
  assert.equal(restarted.state, "running");
  assert.equal(attempts, 2, "a failed spawn must not permanently block a later start");
  assert.equal((await service.stop()).state, "stopped");
});

test("decodes managed service UTF-8 output split across stream chunks", async () => {
  const child = fakeChild();
  const output = [];
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "mcphost",
    onOutput: event => output.push(event),
  });
  await service.start();
  const bytes = Buffer.from("中文输出", "utf8");
  child.stdout.write(bytes.subarray(0, 2));
  child.stdout.write(bytes.subarray(2, 5));
  child.stdout.write(bytes.subarray(5));
  assert.equal(output.map(event => event.text).join(""), "中文输出");
  assert.ok(output.length > 0, "complete decoded text must be emitted");
  assert.ok(output.every(event =>
    event.command === "mcphost" &&
    event.stream === "stdout" &&
    !event.text.includes("\uFFFD")
  ), "decoded chunks must retain their stream metadata without replacement characters");
  await service.stop();
});

test("terminates managed HttpRunner services when stdout or stderr fails and preserves the failure", async () => {
  for (const streamName of ["stdout", "stderr"]) {
    const child = fakeChild();
    const signals = [];
    child.kill = signal => {
      signals.push(signal);
      queueMicrotask(() => child.emit("close", 0, null));
      return true;
    };
    const service = new HttpRunnerManagedService({
      runtimeManager: { spawnHrp: async () => child },
      command: "mcphost",
    });
    await service.start();
    child[streamName].emit("error", new Error(streamName + " pipe broke"));
    await new Promise(resolve => setImmediate(resolve));
    const status = service.getStatus();
    assert.deepEqual(signals, ["SIGTERM"], streamName + " stream failure should terminate its child");
    assert.equal(status.state, "failed", "a clean close must not erase the earlier stream failure");
    assert.equal(status.running, false);
    assert.match(status.error, new RegExp(streamName + " stream failed.*pipe broke"));
  }
});

test("preserves managed service failures when stop races with stream-error cleanup", async () => {
  const child = fakeChild();
  const signals = [];
  child.kill = signal => {
    signals.push(signal);
    if (signals.length === 2) queueMicrotask(() => child.emit("close", 0, null));
    return true;
  };
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "mcphost",
  });
  await service.start();
  child.stderr.emit("error", new Error("stderr pipe broke"));
  const stopped = await service.stop();
  assert.deepEqual(signals, ["SIGTERM", "SIGTERM"]);
  assert.equal(stopped.state, "failed");
  assert.equal(stopped.running, false);
  assert.match(stopped.error, /stderr stream failed.*stderr pipe broke/);
  assert.equal((await service.stop()).state, "failed", "a later stop must not erase a completed failure");
});

test("does not report a managed process stopped before it is reaped", async () => {
  const child = fakeChild();
  child.kill = signal => { child.killed = true; child.lastSignal = signal; return true; };
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "server",
    shutdownTimeoutMs: 5,
  });
  await service.start();
  const result = await service.stop();
  assert.equal(result.state, "failed");
  assert.equal(result.running, true, "the child remains tracked until its close event");
  assert.equal(child.lastSignal, "SIGKILL");
  child.emit("close", null, "SIGKILL");
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.getStatus().running, false);
});

test("marks an unexpectedly exited HttpRunner managed service as failed", async () => {
  const child = fakeChild();
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "mcphost",
  });
  await service.start();
  child.emit("close", 2, null);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.getStatus().running, false);
  assert.match(service.getStatus().error, /exited/);
});

test("forwards bounded interactive input to a running mcphost process", async () => {
  const child = fakeChild();
  const received = [];
  child.stdin.on("data", chunk => received.push(chunk.toString()));
  const service = new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => child },
    command: "mcphost",
  });
  await service.start();
  const status = service.sendInput("hello host");
  assert.equal(status.state, "running");
  assert.deepEqual(received, ["hello host\n"]);
  assert.throws(() => service.sendInput("bad\0input"), /safe string/);
  assert.throws(() => new HttpRunnerManagedService({
    runtimeManager: { spawnHrp: async () => fakeChild() }, command: "server",
  }).sendInput("not allowed"), /only supported for mcphost/);
  await service.stop();
});

test("probes only configured localhost HttpRunner server health endpoints", async () => {
  const child = fakeChild();
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url, options) => {
    requested.push({ url, method: options.method, redirect: options.redirect });
    return { ok: true, status: 200 };
  };
  try {
    const service = new HttpRunnerManagedService({
      runtimeManager: { spawnHrp: async () => child },
      command: "server",
      healthUrl: "http://127.0.0.1:5000/health",
    });
    assert.equal((await service.checkReadiness()).ready, false);
    await service.start();
    const readiness = await service.checkReadiness();
    assert.equal(readiness.configured, true);
    assert.equal(readiness.ready, true);
    assert.equal(readiness.statusCode, 200);
    assert.deepEqual(requested, [{ url: "http://127.0.0.1:5000/health", method: "GET", redirect: "error" }]);
    await service.stop();
    assert.throws(() => new HttpRunnerManagedService({
      runtimeManager: { spawnHrp: async () => fakeChild() },
      command: "server",
      healthUrl: "http://example.com/health",
    }), /localhost HTTP URL/);
    assert.throws(() => new HttpRunnerManagedService({
      runtimeManager: { spawnHrp: async () => fakeChild() },
      command: "mcphost",
      healthUrl: "http://localhost/health",
    }), /only supported for HttpRunner server/);
  } finally { globalThis.fetch = originalFetch; }
});

test("reports unsuccessful and timed-out HttpRunner server health checks accurately", async () => {
  const child = fakeChild();
  const originalFetch = globalThis.fetch;
  try {
    const service = new HttpRunnerManagedService({
      runtimeManager: { spawnHrp: async () => child },
      command: "server",
      healthUrl: "http://localhost:5000/health",
    });
    await service.start();
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    const unavailable = await service.checkReadiness();
    assert.equal(unavailable.configured, true);
    assert.equal(unavailable.ready, false);
    assert.equal(unavailable.statusCode, 503);
    assert.match(unavailable.error, /503/);

    globalThis.fetch = async (_url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        const error = new Error("aborted"); error.name = "AbortError"; reject(error);
      }, { once: true });
    });
    const timedOut = await service.checkReadiness({ timeoutMs: 10 });
    assert.equal(timedOut.ready, false);
    assert.equal(timedOut.statusCode, null);
    assert.equal(timedOut.error, "Health check timed out.");
    await service.stop();
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects unsupported managed service commands and unsafe arguments", () => {
  const runtimeManager = { spawnHrp: async () => fakeChild() };
  assert.throws(() => new HttpRunnerManagedService({ runtimeManager, command: "mcp-server" }), /Only HttpRunner server and mcphost/);
  assert.throws(() => new HttpRunnerManagedService({ runtimeManager, command: "server", args: ["bad\0arg"] }), /safe strings/);
});

test("starts managed UIXT MCP stdio server and discovers tools", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  let toolListCalls = 0;
  const runtimeManager = { spawnHrp: async (args, options) => {
    assert.deepEqual(args, ["mcp-server"]);
    assert.deepEqual(options.stdio, ["pipe", "pipe", "pipe"]);
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        if (request.method === "initialize") assert.equal(request.params.capabilities.tools.listChanged, true);
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: ++toolListCalls === 1 ? "tap_xy" : "swipe", description: "Dynamic tool", inputSchema: { type: "object", properties: { x: { type: "number" } } } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager });
  const started = await service.start();
  assert.equal(started.state, "ready");
  assert.equal(started.processGeneration, 1);
  assert.equal(started.serverInfo.name, "uixt");
  assert.equal(started.tools[0].name, "tap_xy");
  assert.equal(started.toolListRevision, 0);
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  for (let attempt = 0; attempt < 20 && service.getStatus().toolListRevision === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(service.getStatus().toolListRevision, 1);
  assert.equal(service.getStatus().toolCount, 1);
  assert.equal(service.tools[0].name, "swipe");
  await service.stop();
  assert.equal(service.getStatus().state, "stopped");
});

test("repeats tools/list when another change notification arrives during refresh", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  let listCalls = 0;
  const pendingLists = [];
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        listCalls++;
        if (listCalls === 1) child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "initial", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
        else pendingLists.push(request.id);
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  for (let attempt = 0; attempt < 50 && listCalls < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(listCalls, 2);
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pendingLists.shift(), result: { tools: [{ name: "intermediate", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
  for (let attempt = 0; attempt < 50 && listCalls < 3; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(listCalls, 3, "a second notification must trigger another tools/list request");
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pendingLists.shift(), result: { tools: [{ name: "latest", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
  for (let attempt = 0; attempt < 50 && service.getStatus().toolListRevision < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(service.getStatus().toolListRevision, 2);
  assert.equal(service.tools[0].name, "latest");
  await service.stop();
});

test("rejects MCP tool calls before startup and unknown tool names", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => fakeChild() } });
  await assert.rejects(service.callTool("tap_xy", {}), /not ready/);
});

test("rejects an in-flight MCP tool call when its managed process stops", async () => {
  const child = fakeChild();
  child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      if (request.method === "tools/list") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  const call = service.callTool("tap_xy", {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.pending.size, 1);
  await service.stop();
  await assert.rejects(call, /stopped/);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "stopped");
});

test("rejects MCP tool calls submitted against an outdated tool list revision", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      const result = request.method === "initialize"
        ? { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
        : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  service.toolListRevision = 4;
  await assert.rejects(
    service.callTool("tap_xy", {}, { expectedToolListRevision: 3 }),
    error => error.statusCode === 409 && /definitions changed/.test(error.message),
  );
  await service.stop();
});

test("validates MCP tool arguments against discovered JSON schema", () => {
  const tool = { name: "tap", inputSchema: { type: "object", required: ["x", "mode"], additionalProperties: false, properties: {
    x: { type: "integer", minimum: 0, maximum: 100 }, mode: { type: "string", enum: ["single", "double"] }, enabled: { type: "boolean" }
  } } };
  assert.deepEqual(validateMcpToolArguments(tool, { x: 20, mode: "single", enabled: true }), { x: 20, mode: "single", enabled: true });
  assert.throws(() => validateMcpToolArguments(tool, { mode: "single" }), /required/);
  assert.throws(() => validateMcpToolArguments(tool, { x: "20", mode: "single" }), /integer/);
  assert.throws(() => validateMcpToolArguments(tool, { x: 20, mode: "invalid" }), /allowed value/);
  assert.throws(() => validateMcpToolArguments(tool, { x: 20, mode: "single", extra: true }), /Unknown MCP argument/);
});


test("validates nested MCP objects and array items recursively", () => {
  const tool = { name: "configure", inputSchema: {
    type: "object", additionalProperties: false, required: ["device", "steps"],
    properties: {
      device: { type: "object", additionalProperties: false, required: ["serial"], properties: {
        serial: { type: "string", minLength: 3 }, retries: { type: "integer", minimum: 0, maximum: 5 }
      } },
      steps: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", additionalProperties: false,
        required: ["action"], properties: {
          action: { type: "string", enum: ["tap", "swipe"] },
          point: { type: "array", minItems: 2, maxItems: 2, items: { type: "number", minimum: 0 } }
        } } }
    }
  } };
  const valid = { device: { serial: "ABC-123", retries: 2 }, steps: [{ action: "tap", point: [10, 20] }] };
  assert.deepEqual(validateMcpToolArguments(tool, valid), valid);
  assert.throws(() => validateMcpToolArguments(tool, { ...valid, device: { serial: "ab" } }), /too short/);
  assert.throws(() => validateMcpToolArguments(tool, { ...valid, device: { serial: "ABC", extra: true } }), /Unknown MCP argument/);
  assert.throws(() => validateMcpToolArguments(tool, { ...valid, steps: [{ action: "wait" }] }), /allowed value/);
  assert.throws(() => validateMcpToolArguments(tool, { ...valid, steps: [{ action: "tap", point: [10, -1] }] }), /minimum/);
  assert.throws(() => validateMcpToolArguments(tool, { ...valid, steps: [] }), /too few items/);
});

test("rejects non-JSON MCP arguments before serialization", () => {
  const tool = { name: "json", inputSchema: { type: "object" } };
  const circular = {}; circular.self = circular;
  const sparse = []; sparse.length = 1;
  const invalidValues = [
    { value: undefined }, { value: Number.NaN }, { value: Infinity },
    { value: 1n }, { value: new Date() }, { value: circular },
    { value: sparse }, { value: { nested: { get unsafe() { return "value"; } } } },
  ];
  for (const value of invalidValues) {
    assert.throws(() => validateMcpToolArguments(tool, value), /JSON|plain|circular|sparse|finite|depth/i);
  }
  const deep = {}; let cursor = deep;
  for (let index = 0; index < 66; index += 1) cursor = cursor.child = {};
  assert.throws(() => validateMcpToolArguments(tool, deep), /maximum JSON argument depth/);
  assert.deepEqual(validateMcpToolArguments(tool, { value: null, nested: [1, "ok", true] }), { value: null, nested: [1, "ok", true] });
});

test("preserves JSON-RPC tool errors and clears their pending request", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      else if (request.method === "tools/list") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object" } }] } }) + "\n");
      else if (request.method === "tools/call") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32001, message: "tool execution failed" } }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await service.start();
  await assert.rejects(service.callTool("tap_xy", {}), error => error.code === -32001 && error.message === "tool execution failed");
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "ready");
  await service.stop();
});

test("restarts the MCP process when its JSON-RPC request ID space is exhausted", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
        else if (request.method === "tools/list") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object" } }] } }) + "\n");
        else if (request.method === "tools/call") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "ok" }] } }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager, autoRestart: true, restartDelayMs: 1, restartStableMs: 10000, maxRestartAttempts: 2 });
  await service.start();
  service.nextId = Number.MAX_SAFE_INTEGER + 1;
  await assert.rejects(service.callTool("tap_xy", {}), /request ID space exhausted/);
  for (let attempt = 0; attempt < 100 && (service.processGeneration < 2 || service.getStatus().state !== "ready"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(children.length, 2);
  assert.equal(service.getStatus().state, "ready");
  assert.equal(service.processGeneration, 2);
  assert.equal(service.nextId, 3, "new process handshake should allocate fresh safe IDs");
  await service.stop();
});

test("ignores unknown and duplicate MCP responses without settling another request", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  const calls = [];
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      else if (request.method === "tools/list") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object" } }] } }) + "\n");
      else if (request.method === "tools/call") calls.push(request.id);
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await service.start();
  const first = service.callTool("tap_xy", { sequence: 1 });
  const second = service.callTool("tap_xy", { sequence: 2 });
  for (let attempt = 0; attempt < 20 && calls.length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(calls.length, 2);
  const response = id => JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(id) }] } }) + "\n";
  child.stdout.write(response(calls[0]));
  assert.equal((await first).content[0].text, String(calls[0]));
  child.stdout.write(response(calls[0]) + response(999999));
  assert.equal(service.pending.size, 1, "duplicate and unknown IDs must not consume the second request");
  child.stdout.write(response(calls[1]));
  assert.equal((await second).content[0].text, String(calls[1]));
  assert.equal(service.pending.size, 0);
  await service.stop();
});

test("fails the MCP process on malformed JSON-RPC response envelopes", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "1.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await assert.rejects(service.start(), /invalid JSON-RPC envelope/);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
});

test("waits for the managed MCP child to exit before reporting stopped", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false;
  child.kill = signal => {
    child.killed = true;
    assert.equal(signal, "SIGTERM");
    setTimeout(() => child.emit("close", null, "SIGTERM"), 15);
    return true;
  };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  service.child = child;
  service.state = "ready";
  const startedAt = Date.now();
  const status = await service.stop();
  assert.ok(Date.now() - startedAt >= 10);
  assert.equal(status.state, "stopped");
  assert.equal(status.running, false);
  assert.equal(service.child, null);
});

test("force-terminates a managed MCP child that ignores graceful shutdown", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false;
  child.kill = signal => {
    child.killed = true;
    if (signal === "SIGKILL") queueMicrotask(() => child.emit("close", null, "SIGKILL"));
    return true;
  };
  const signals = [];
  const originalKill = child.kill;
  child.kill = signal => { signals.push(signal); return originalKill(signal); };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, shutdownTimeoutMs: 5 });
  service.child = child;
  service.state = "ready";
  const status = await service.stop();
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(status.state, "stopped");
});


test("force-terminates a command process that ignores cancellation", async () => {
  const child = fakeChild(), signals = [];
  child.kill = signal => {
    signals.push(signal);
    if (signal === "SIGKILL") queueMicrotask(() => child.emit("close", null, "SIGKILL"));
    child.killed = true;
    return true;
  };
  const controller = new AbortController();
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => child },
    terminationGraceMs: 5,
  });
  const promise = engine.execute(["run"], { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  const result = await promise;
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(result.status, "cancelled");
  assert.equal(result.signal, "SIGKILL");
});

test("rejects invalid process termination grace periods", () => {
  assert.throws(() => new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => fakeChild() },
    terminationGraceMs: 0,
  }), /terminationGraceMs/);
});


test("does not report MCP stopped when the child ignores SIGKILL", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false;
  const signals = [];
  child.kill = signal => { signals.push(signal); child.killed = true; return true; };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    shutdownTimeoutMs: 5,
  });
  service.child = child;
  service.state = "ready";
  const status = await service.stop();
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(status.state, "failed");
  assert.equal(status.running, true);
  assert.equal(service.child, child);
  assert.match(status.error, /did not confirm process exit/);
});


test("waits for an in-flight MCP spawn before completing shutdown", async () => {
  let resolveSpawn;
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  const signals = [];
  child.kill = signal => {
    signals.push(signal);
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: () => new Promise(resolve => { resolveSpawn = resolve; }) },
    shutdownTimeoutMs: 20,
  });
  const starting = service.start();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(service.start(), /already starting or stopping/);
  const stopping = service.stop();
  resolveSpawn(child);
  const status = await stopping;
  await assert.rejects(starting, /stopped/);
  assert.deepEqual(signals, ["SIGTERM"]);
  assert.equal(status.state, "stopped");
  assert.equal(status.running, false);
  assert.equal(service.child, null);
  assert.equal(service.spawnPromise, null);
});


test("clears discovered MCP capabilities after an unexpected child exit", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  const runtimeManager = { spawnHrp: async () => {
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager, autoRestart: false });
  await service.start();
  assert.equal(service.getStatus().toolCount, 1);
  child.emit("close", 1, null);
  const status = service.getStatus();
  assert.equal(status.state, "failed");
  assert.equal(status.running, false);
  assert.equal(status.toolCount, 0);
  assert.equal(status.serverInfo, null);
  assert.match(status.error, /exited/);
});

test("explicit MCP shutdown cancels a scheduled automatic restart", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager,
    autoRestart: true,
    restartDelayMs: 100,
    restartStableMs: 10000,
    maxRestartAttempts: 3,
  });
  await service.start();
  children[0].emit("close", 1, null);
  // Restart scheduling follows async process-exit reconciliation; let its
  // promise continuation run before asserting the externally visible state.
  await Promise.resolve();
  assert.equal(service.getStatus().state, "restarting");
  assert.ok(service.restartTimer, "unexpected exit should schedule recovery");
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(children.length, 1, "explicit shutdown must prevent the scheduled replacement process");
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.restartTimer, null);
});

test("ignores late events from an exited MCP child after restart", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager, autoRestart: false });
  await service.start();
  const oldChild = children[0];
  oldChild.emit("close", 1, null);
  assert.equal(service.getStatus().state, "failed");
  // Manual reconnect must wait until generation-scoped cleanup has completed.
  await service.exitReconciliationPromise;

  await service.start();
  const newChild = children[1];
  assert.equal(service.getStatus().state, "ready");
  assert.equal(service.getStatus().toolCount, 1);

  oldChild.stdout.write("not-json" + String.fromCharCode(10));
  oldChild.emit("error", new Error("late old-process error"));
  oldChild.emit("close", 2, null);

  assert.equal(service.child, newChild);
  assert.equal(service.getStatus().state, "ready");
  assert.equal(service.getStatus().toolCount, 1);
  assert.equal(service.getStatus().error, null);
  await service.stop();
});

test("automatically restarts an unexpected MCP exit and rediscovers tools", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000, maxRestartAttempts: 2,
  });
  await service.start();
  assert.equal(service.getStatus().processGeneration, 1);
  children[0].emit("close", 1, null);
  for (let attempt = 0; attempt < 50 && service.getStatus().state !== "restarting"; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(service.getStatus().state, "restarting");
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(children.length, 2);
  assert.equal(service.getStatus().processGeneration, 2);
  assert.equal(service.getStatus().state, "ready");
  assert.equal(service.getStatus().toolCount, 1);
  assert.equal(service.getStatus().serverInfo.name, "uixt");
  await service.stop();
});

test("reports the exited MCP process generation before automatic restart", async () => {
  const children = [];
  const exits = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "generation-" + (children.length + 1) } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 5, restartStableMs: 10000,
    onProcessExit: event => { exits.push(event); },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  assert.equal(exits.length, 1);
  assert.deepEqual(exits[0], {
    processGeneration: 1, code: 1, signal: "SIGTERM",
    error: "HttpRunner MCP server exited (code 1, signal SIGTERM).",
  });
  for (let attempt = 0; attempt < 100 && service.getStatus().processGeneration < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(service.getStatus().processGeneration, 2);
  assert.equal(service.getStatus().state, "ready");
  assert.equal(exits.length, 1);
  await service.stop();
});

test("waits for process-exit reconciliation before starting a replacement MCP generation", async () => {
  const children = [];
  const exits = [];
  let releaseExit;
  const exitGate = new Promise(resolve => { releaseExit = resolve; });
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "generation-" + (children.length + 1) } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000,
    onProcessExit: async event => { exits.push(event); await exitGate; },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(exits.length, 1);
  assert.equal(children.length, 1, "replacement must not start before generation cleanup completes");
  assert.equal(service.getStatus().state, "failed");
  releaseExit();
  for (let attempt = 0; attempt < 100 && service.getStatus().processGeneration < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(children.length, 2);
  assert.equal(service.getStatus().processGeneration, 2);
  assert.equal(service.getStatus().state, "ready");
  await service.stop();
});

test("blocks manual MCP restart until process-exit reconciliation completes", async () => {
  const children = [];
  let releaseExit;
  const exitGate = new Promise(resolve => { releaseExit = resolve; });
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, autoRestart: false,
    onProcessExit: async () => { await exitGate; },
  });
  await service.start();
  children[0].emit("close", 1, null);
  for (let attempt = 0; attempt < 50 && !service.exitReconciliationPromise; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(children.length, 1);
  await assert.rejects(service.start(), /process-exit reconciliation is still in progress/);
  assert.equal(children.length, 1, "manual start must not bypass generation cleanup");
  releaseExit();
  await service.exitReconciliationPromise;
  const restarted = await service.start();
  assert.equal(restarted.state, "ready");
  assert.equal(children.length, 2);
  await service.stop();
});

test("keeps MCP restart blocked after process-exit reconciliation fails", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, autoRestart: false,
    onProcessExit: async () => { throw new Error("Workbench cleanup failed"); },
  });
  await service.start();
  children[0].emit("close", 1, null);
  for (let attempt = 0; attempt < 50 && !service.exitReconciliationError; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.match(service.getStatus().error, /MCP process-exit reconciliation failed: Workbench cleanup failed/);
  await assert.rejects(service.start(), /previously failed.*Workbench cleanup failed/);
  assert.equal(children.length, 1, "a failed generation cleanup must never be bypassed by manual restart");
});

test("waits for startup-exit reconciliation before attempting MCP recovery", async () => {
  const children = [];
  let releaseExit;
  const exitGate = new Promise(resolve => { releaseExit = resolve; });
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        if (request.method === "initialize") {
          child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
          continue;
        }
        queueMicrotask(() => child.emit("close", 1, "SIGTERM"));
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 100, autoRestart: true,
    onProcessExit: async () => { await exitGate; },
  });
  const starting = service.start();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(children.length, 1);
  assert.ok(service.exitReconciliationPromise, "startup exit must register its cleanup promise");
  releaseExit();
  await assert.rejects(starting);
  assert.equal(children.length, 1, "recovery must not spawn before startup generation cleanup completes");
  await service.stop();
});

test("bounds MCP auto-restart attempts after repeated spawn failures", async () => {
  let spawnCount = 0;
  const firstChild = new EventEmitter();
  firstChild.stdout = new PassThrough(); firstChild.stderr = new PassThrough(); firstChild.stdin = new PassThrough();
  firstChild.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      const result = request.method === "initialize"
        ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
        : { tools: [] };
      firstChild.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  const runtimeManager = { spawnHrp: async () => {
    spawnCount++;
    if (spawnCount === 1) return firstChild;
    throw new Error("restart spawn failed");
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000, maxRestartAttempts: 2,
  });
  await service.start();
  firstChild.emit("close", 1, null);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(spawnCount, 3);
  assert.equal(service.getStatus().state, "failed");
  assert.match(service.getStatus().error, /restart spawn failed/);
  assert.equal(service.restartTimer, null);
  await service.stop();
});

test("retries MCP startup after an invalid initialization handshake", async () => {
  let spawnCount = 0;
  const createChild = valid => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? (valid
            ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
            : { protocolVersion: request.params.protocolVersion, capabilities: {} })
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    return child;
  };
  const runtimeManager = { spawnHrp: async () => createChild(++spawnCount > 1) };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000, maxRestartAttempts: 2,
  });
  await assert.rejects(service.start(), /invalid initialize response/);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(spawnCount, 2);
  assert.equal(service.getStatus().state, "ready");
  assert.equal(service.getStatus().toolCount, 1);
  await service.stop();
});


test("retries a failed tools/list refresh when a newer change notification arrived", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  let listCalls = 0;
  const pending = [];
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        listCalls++;
        if (listCalls === 1) child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "initial", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
        else pending.push(request.id);
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  for (let attempt = 0; attempt < 50 && listCalls < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(listCalls, 2);
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pending.shift(), error: { code: -32603, message: "temporary tools/list failure" } }) + "\n");
  for (let attempt = 0; attempt < 50 && listCalls < 3; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(listCalls, 3, "a notification during a failed refresh must trigger a follow-up request");
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pending.shift(), result: { tools: [{ name: "latest", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
  for (let attempt = 0; attempt < 50 && service.getStatus().toolListRevision < 1; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(service.getStatus().toolListRevision, 1);
  assert.equal(service.tools[0].name, "latest");
  await service.stop();
});


test("rejects MCP tool calls while refreshed definitions are pending", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  let listRequestId, listCalls = 0;
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        if (listCalls++ === 0) child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "old_tool", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
        else listRequestId = request.id;
      } else if (request.method === "tools/call") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [] } }) + "\n");
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  for (let attempt = 0; attempt < 50 && listRequestId === undefined; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.notEqual(listRequestId, undefined);
  await assert.rejects(
    service.callTool("old_tool", {}, { expectedToolListRevision: 0 }),
    error => error.statusCode === 409 && /being refreshed/.test(error.message),
  );
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: listRequestId, result: { tools: [{ name: "new_tool", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
  for (let attempt = 0; attempt < 50 && service.getStatus().toolListRevision === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(service.tools[0].name, "new_tool");
  await service.stop();
});


test("blocks stale MCP tools after refresh failure until a successful refresh", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  let listCalls = 0, retryRefreshId;
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        listCalls += 1;
        if (listCalls === 1) child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "old_tool", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
        else if (listCalls === 2) child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "duplicate" }, { name: "duplicate" }] } }) + "\n");
        else retryRefreshId = request.id;
      } else if (request.method === "tools/call") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "ok" }] } }) + "\n");
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  const failedRefresh = service.refreshTools();
  await assert.rejects(failedRefresh, /duplicate tool name/);
  assert.equal(service.tools[0].name, "old_tool");
  assert.equal(service.getStatus().toolListRevision, 0);
  assert.equal(service.getStatus().toolListStale, true);
  assert.match(service.getStatus().toolListError, /duplicate tool name/);
  await assert.rejects(service.callTool("old_tool", {}, { expectedToolListRevision: 0 }), error => error.statusCode === 409 && /could not be confirmed/.test(error.message));
  const refreshing = service.refreshTools();
  for (let attempt = 0; attempt < 50 && retryRefreshId === undefined; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.notEqual(retryRefreshId, undefined);
  child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: retryRefreshId, result: { tools: [{ name: "new_tool", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
  await refreshing;
  assert.equal(service.getStatus().toolListStale, false);
  assert.equal(service.getStatus().toolListError, null);
  assert.equal(service.getStatus().toolListRevision, 1);
  assert.equal(service.tools[0].name, "new_tool");
  await service.callTool("new_tool", {}, { expectedToolListRevision: 1 });
  await service.stop();
});

test("times out a UIXT call by stopping MCP and waits for process exit before rejecting", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.exitCode = null;
  let callRequestId = null;
  child.kill = signal => {
    child.killed = true;
    assert.equal(signal, "SIGTERM");
    setTimeout(() => { child.exitCode = 1; child.emit("close", null, "SIGTERM"); }, 20);
    return true;
  };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
      } else if (request.method === "tools/call") {
        callRequestId = request.id;
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    toolCallTimeoutMs: 5,
    shutdownTimeoutMs: 100,
  });
  await service.start();
  const startedAt = Date.now();
  await assert.rejects(service.callTool("tap_xy", {}), error => error.statusCode === 504 && /timed out/.test(error.message));
  assert.ok(callRequestId);
  assert.ok(Date.now() - startedAt >= 15, "call promise must wait for the managed MCP process to exit");
  assert.equal(child.killed, true);
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.pending.size, 0);
});


test("fences stale events across repeated MCP reconnect cycles", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "cycle-" + (children.length) } }
          : { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager, autoRestart: false });
  await service.start();
  assert.equal(service.getStatus().processGeneration, 1);

  for (let cycle = 0; cycle < 12; cycle++) {
    const previous = children.at(-1);
    await service.stop();
    await service.start();
    const current = children.at(-1);
    assert.notEqual(current, previous);
    assert.equal(service.getStatus().processGeneration, cycle + 2);
    assert.equal(service.getStatus().state, "ready");
    assert.equal(service.getStatus().serverInfo.version, "cycle-" + (cycle + 2));

    previous.stdout.write("not-json\n");
    previous.emit("error", new Error("late stale child event " + cycle));
    previous.emit("close", 1, null);
    assert.equal(service.child, current);
    assert.equal(service.getStatus().state, "ready");
    assert.equal(service.getStatus().processGeneration, cycle + 2);
    assert.equal(service.getStatus().serverInfo.version, "cycle-" + (cycle + 2));
    assert.equal(service.getStatus().error, null);
  }
  await service.stop();
});

test("does not restart MCP after shutdown begins during async process-exit reconciliation", async () => {
  const children = [];
  let releaseExit;
  const exitGate = new Promise(resolve => { releaseExit = resolve; });
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000,
    onProcessExit: async () => { await exitGate; },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  await new Promise(resolve => setImmediate(resolve));

  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.running, false);

  releaseExit();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(children.length, 1, "shutdown must prevent a replacement MCP process");
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.getStatus().running, false);
});


test("supports union types and structural JSON enum values in MCP schemas", () => {
  const tool = { name: "configure", inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      value: { type: ["string", "null"] },
      options: { type: "object", enum: [{ enabled: true, labels: ["a", "b"] }] }
    }
  } };
  assert.equal(validateMcpToolArguments(tool, { value: null, options: { labels: ["a", "b"], enabled: true } }).value, null);
  assert.throws(() => validateMcpToolArguments(tool, { value: 3, options: { enabled: true, labels: ["a", "b"] } }), /must be string or null/);
  assert.throws(() => validateMcpToolArguments(tool, { value: "ok", options: { enabled: true, labels: ["a"] } }), /allowed value/);
});

test("reports malformed MCP schema patterns without leaking RegExp errors", () => {
  const tool = { name: "pattern", inputSchema: {
    type: "object", properties: { code: { type: "string", pattern: "[" } }
  } };
  assert.throws(
    () => validateMcpToolArguments(tool, { code: "abc" }),
    /MCP schema .* invalid string pattern/,
  );
});


test("does not reset the MCP restart budget when a process exits before becoming stable", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = signal => {
      queueMicrotask(() => child.emit("close", null, signal));
      return true;
    };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 300, restartStableMs: 20, maxRestartAttempts: 1,
  });

  await service.start();
  assert.ok(service.stabilityTimer);
  children[0].emit("close", 1, null);
  for (let attempt = 0; attempt < 50 && service.getStatus().restartAttempts === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(service.getStatus().restartAttempts, 1);
  assert.equal(service.stabilityTimer, null);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(service.getStatus().restartAttempts, 1, "an unstable exit must not reset the retry budget");
  assert.equal(children.length, 1);

  for (let attempt = 0; attempt < 500 && children.length < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(children.length, 2, "the single permitted retry should start");
  assert.ok(service.stabilityTimer);
  children[1].emit("close", 1, null);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(service.getStatus().restartAttempts, 1);
  assert.equal(service.stabilityTimer, null);
  assert.equal(service.restartTimer, null, "an unstable retry must not regain an exhausted retry budget");
  assert.equal(children.length, 2);
  await service.stop();
});

test("bounds automatic retries after repeated invalid MCP startup handshakes", async () => {
  let spawnCount = 0;
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    spawnCount += 1;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = signal => {
      queueMicrotask(() => child.emit("close", null, signal));
      return true;
    };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {} }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000, maxRestartAttempts: 2,
  });

  await assert.rejects(service.start(), /invalid initialize response/);
  await new Promise(resolve => setTimeout(resolve, 180));

  assert.equal(spawnCount, 3, "initial startup plus exactly two bounded retries");
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.getStatus().restartAttempts, 2);
  assert.equal(service.restartTimer, null);
  assert.equal(service.child, null);
  assert.equal(service.pending.size, 0);
  assert.equal(children.length, 3);
  await service.stop();
});


test("applies the request timeout to the MCP handshake and reaps the child", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.killed = false;
  child.kill = signal => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    requestTimeoutMs: 5,
    shutdownTimeoutMs: 50,
    autoRestart: false,
  });

  await assert.rejects(service.start(), /request timed out: initialize/);
  assert.equal(child.killed, true);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.child, null);
});


test("fails all pending MCP requests and terminates the child after a stdin write error", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = {
    writable: true,
    write(data, callback) {
      const request = JSON.parse(data);
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" },
        } }) + "\n");
      } else if (request.method === "tools/list") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }],
        } }) + "\n");
      } else if (request.method === "tools/call") {
        queueMicrotask(() => callback(new Error("stdin write failed: EPIPE")));
      }
      return true;
    },
    end() {},
  };
  child.killed = false;
  child.kill = signal => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };

  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    autoRestart: false,
  });
  await service.start();

  await assert.rejects(service.callTool("tap_xy", {}), /stdin write failed: EPIPE/);
  assert.equal(child.killed, true);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.child, null);
});


test("decodes MCP stdout correctly when a UTF-8 character spans chunks", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") {
        const frame = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "界面", version: "test" },
        } }) + "\n");
        const marker = frame.indexOf(Buffer.from("界面")) + 1;
        child.stdout.write(frame.subarray(0, marker));
        child.stdout.write(frame.subarray(marker));
      } else if (request.method === "tools/list") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [] } }) + "\n");
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  const started = await service.start();
  assert.equal(started.serverInfo.name, "界面");
  await service.stop();
});


test("rejects an oversized partial MCP frame after complete frames in the same chunk", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, "SIGTERM"));
    return true;
  };
  child.stdin.on("data", data => {
    const request = JSON.parse(data.toString());
    if (request.method !== "initialize") return;
    const response = JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
      protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "test", version: "test" },
    } }) + "\n";
    child.stdout.write(response + "x".repeat(1024 * 1024 + 1));
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await assert.rejects(service.start(), /MCP stdio message exceeds the 1 MB limit/);
  assert.equal(child.killed, true);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
});


test("reports an incomplete MCP frame when the child exits before the newline delimiter", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {
    queueMicrotask(() => child.emit("close", null, "SIGTERM"));
    return true;
  };
  child.stdin.on("data", data => {
    const request = JSON.parse(data.toString());
    if (request.method === "initialize") {
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05" } }).slice(0, -1));
      queueMicrotask(() => child.emit("close", 1, null));
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await assert.rejects(service.start(), /incomplete stdio frame/);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
});


test("fails MCP startup and terminates the child when a notification write fails", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = {
    writable: true,
    write(data, callback) {
      const request = JSON.parse(data);
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "test", version: "test" },
        } }) + "\n");
      } else if (request.method === "notifications/initialized") {
        queueMicrotask(() => callback(new Error("notification write failed: EPIPE")));
      }
      return true;
    },
    end() {},
  };
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, "SIGTERM"));
    return true;
  };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    autoRestart: false,
  });

  await assert.rejects(service.start(), /notification write failed: EPIPE/);
  assert.equal(child.killed, true);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.child, null);
});


test("clears stale tool-list status when stopping during a pending refresh", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.exitCode = null;
  child.kill = () => { child.exitCode = 0; queueMicrotask(() => child.emit("close", 0, null)); return true; };
  let refreshRequestId;
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (!request.id) continue;
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } } }) + "\n");
      } else if (request.method === "tools/list") {
        if (refreshRequestId === undefined && !child.initialListSent) {
          child.initialListSent = true;
          child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "initial", inputSchema: { type: "object", properties: {} } }] } }) + "\n");
        } else refreshRequestId = request.id;
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child } });
  await service.start();
  const refreshing = service.refreshTools();
  for (let attempt = 0; attempt < 50 && refreshRequestId === undefined; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.notEqual(refreshRequestId, undefined);
  assert.equal(service.getStatus().toolListStale, true);
  const stopped = await service.stop();
  await assert.rejects(refreshing, /stopped/);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.toolListStale, false);
  assert.equal(stopped.toolListError, null);
});


test("manual stop during process-exit reconciliation suppresses automatic restart", async () => {
  const children = [];
  let releaseExit;
  const exitGate = new Promise(resolve => { releaseExit = resolve; });
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000,
    onProcessExit: async () => { await exitGate; },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(service.getStatus().state, "failed");
  assert.equal(children.length, 1);
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
  releaseExit();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(children.length, 1, "manual stop must prevent a replacement generation");
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.getStatus().restartAttempts, 0);
});


test("manual stop during failed-start cleanup suppresses automatic restart", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  let killCalled = false;
  let releaseClose;
  const closeGate = new Promise(resolve => { releaseClose = resolve; });
  child.kill = () => {
    killCalled = true;
    closeGate.then(() => {
      child.exitCode = 0;
      child.emit("close", 0, "SIGTERM");
    });
    return true;
  };
  let spawnCount = 0;
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          capabilities: {}, serverInfo: { name: "uixt", version: "test" },
        } }) + "\n");
      }
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => { spawnCount += 1; return child; } },
    restartDelayMs: 1,
  });
  const starting = service.start();
  for (let attempt = 0; attempt < 50 && !killCalled; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(killCalled, true, "failed startup should begin child cleanup");
  const manuallyStopping = service.stop();
  releaseClose();
  await assert.rejects(starting, /invalid initialize response/);
  const stopped = await manuallyStopping;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(stopped.state, "stopped");
  assert.equal(spawnCount, 1, "manual stop must prevent automatic restart after failed startup");
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.getStatus().restartAttempts, 0);
});


test("rechecks MCP tools when the server announces changes during startup discovery", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  let listRequests = 0;
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") {
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          protocolVersion: request.params.protocolVersion, capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "uixt", version: "test" },
        } }) + "\n");
      } else if (request.method === "tools/list") {
        listRequests += 1;
        if (listRequests === 1) {
          child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
        }
        const name = listRequests === 1 ? "stale_tool" : "fresh_tool";
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
          tools: [{ name, inputSchema: { type: "object", properties: {} } }],
        } }) + "\n");
      }
    }
  });
  child.kill = () => { queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    autoRestart: false,
  });
  const started = await service.start();
  assert.equal(listRequests, 2);
  assert.deepEqual(started.tools.map(tool => tool.name), ["fresh_tool"]);
  await service.stop();
});


test("cleans up MCP startup state when process spawning throws synchronously", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp() { throw new Error("spawn failed synchronously"); } },
    autoRestart: false,
  });
  await assert.rejects(service.start(), /spawn failed synchronously/);
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.getStatus().running, false);
  assert.equal(service.spawnPromise, null);
  assert.equal(service.child, null);
  const stopped = await service.stop();
  assert.equal(stopped.state, "stopped");
});


test("does not restart MCP when process-exit reconciliation fails", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000,
    onProcessExit: async () => { throw new Error("session store is read-only"); },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(children.length, 1, "replacement MCP process must not start after failed reconciliation");
  assert.equal(service.getStatus().state, "failed");
  assert.match(service.getStatus().error, /process-exit reconciliation failed.*read-only/i);
  assert.equal(service.getStatus().restartAttempts, 0);
  await service.stop();
});


test("does not restart MCP when synchronous process-exit reconciliation throws", async () => {
  const children = [];
  const runtimeManager = { spawnHrp: async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = signal => { queueMicrotask(() => child.emit("close", null, signal)); return true; };
    child.stdin.on("data", data => {
      for (const line of data.toString().trim().split("\n")) {
        if (!line) continue;
        const request = JSON.parse(line);
        if (!request.id) continue;
        const result = request.method === "initialize"
          ? { protocolVersion: request.params.protocolVersion, capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
          : { tools: [] };
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
      }
    });
    children.push(child);
    return child;
  } };
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager, restartDelayMs: 1, restartStableMs: 10000,
    onProcessExit: () => { throw new Error("synchronous session cleanup failure"); },
  });
  await service.start();
  children[0].emit("close", 1, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(children.length, 1, "replacement MCP process must not start after synchronous reconciliation failure");
  assert.equal(service.getStatus().state, "failed");
  assert.match(service.getStatus().error, /process-exit reconciliation failed.*synchronous session cleanup failure/i);
  assert.equal(service.getStatus().restartAttempts, 0);
  await service.stop();
});


test("fails MCP startup and reaps the child when either stdio stream errors", async () => {
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  for (const streamName of ["stdout", "stderr"]) {
    const child = fakeChild();
    const service = new HttpRunnerMcpService({
      runtimeManager: { spawnHrp: async () => child },
      autoRestart: false,
    });
    const starting = service.start();
    for (let attempt = 0; attempt < 50 && service.pending.size === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.equal(service.pending.size, 1, "initialize request should be waiting for a response");
    child[streamName].emit("error", new Error(streamName + " stream failed"));
    await assert.rejects(starting, new RegExp(streamName + " stream failed"));
    assert.equal(child.killed, true, streamName + " stream failure must terminate the child");
    assert.equal(service.pending.size, 0);
    assert.equal(service.getStatus().state, "failed");
    assert.equal(service.child, null);
  }
});

test("rejects an unsupported MCP protocol version during initialization", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString().trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method !== "initialize") continue;
      child.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: request.id,
        result: { protocolVersion: "2099-01-01", capabilities: {}, serverInfo: { name: "uixt", version: "test" } },
      }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({ runtimeManager: { spawnHrp: async () => child }, autoRestart: false });
  await assert.rejects(service.start(), /unsupported protocol version: 2099-01-01/);
  assert.equal(child.killed, true);
  assert.equal(service.getStatus().state, "failed");
});


test("does not initialize managed Python when a plugin command is already cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  let initialized = 0, spawned = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => { spawned++; return fakeChild(); } },
    pythonRuntimeManager: { initialize: async () => { initialized++; throw new Error("must not initialize"); } },
  });
  assert.deepEqual(await engine.executeCommand("run", ["case.yaml"], { signal: controller.signal }), {
    status: "cancelled", exitCode: null, signal: null,
  });
  assert.equal(initialized, 0);
  assert.equal(spawned, 0);
});

test("does not spawn HttpRunner if cancellation arrives during managed Python initialization", async () => {
  const controller = new AbortController();
  let resolveInitialization, spawned = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => { spawned++; return fakeChild(); } },
    pythonRuntimeManager: {
      initialize: () => new Promise(resolve => { resolveInitialization = resolve; }),
    },
  });
  const execution = engine.executeCommand("run", ["case.yaml"], { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  resolveInitialization({
    executable: "/app/python/bin/python3",
    binDir: "/app/python/bin",
    venvDir: "/app/python-venv",
  });
  assert.deepEqual(await execution, { status: "cancelled", exitCode: null, signal: null });
  assert.equal(spawned, 0);
});


test("does not spawn HttpRunner when managed Python initialization returns invalid paths", async () => {
  let spawned = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => { spawned++; return fakeChild(); } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/python", binDir: "/python/bin", venvDir: "" }),
    },
  });
  await assert.rejects(
    engine.executeCommand("run", ["case.yaml"]),
    /Managed Python initialization returned invalid runtime paths/,
  );
  assert.equal(spawned, 0);
});

test("reports the selected project Python executable and environment in execution state", async () => {
  const child = fakeChild(); let received; let state;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async () => "/workspace/.venv",
  });
  const promise = engine.executeCommand("run", ["case.yaml"], {
    cwd: "/workspace",
    onState: value => { state = value; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["--venv", "/workspace/.venv", "run", "case.yaml"]);
  assert.equal(state.command, "run");
  assert.equal(state.cwd, "/workspace");
  assert.equal(state.python.source, "project");
  assert.equal(state.python.venvDir, "/workspace/.venv");
  assert.equal(state.python.executable, path.join("/workspace/.venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python"));
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("builds Python plugin assets with the selected project Python environment", async () => {
  const child = fakeChild(); let received; let state;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async cwd => cwd === "/workspace/plugin-project" ? "/workspace/plugin-project/.venv" : null,
  });
  const promise = engine.executeCommand("build", ["debugtalk.py"], {
    cwd: "/workspace/plugin-project",
    onState: value => { state = value; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[0], ["--venv", "/workspace/plugin-project/.venv", "build", "debugtalk.py"]);
  assert.equal(state.command, "build");
  assert.equal(state.python.source, "project");
  assert.equal(state.python.venvDir, "/workspace/plugin-project/.venv");
  assert.equal(
    state.python.executable,
    path.join("/workspace/plugin-project/.venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python"),
  );
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});

test("reports the application-managed Python environment when no project environment matches", async () => {
  const child = fakeChild(); let state;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => child },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async () => null,
  });
  const promise = engine.executeCommand("pytest", ["tests"], {
    cwd: "/workspace",
    onState: value => { state = value; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.python.source, "application-managed");
  assert.equal(state.python.executable, "/managed/python");
  assert.equal(state.python.venvDir, "/managed/global-venv");
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
});


test("decodes MCP stderr correctly when UTF-8 characters span stream chunks", async () => {
  const child = fakeChild();
  child.stdin.on("data", data => {
    for (const line of data.toString("utf8").trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      const result = request.method === "initialize"
        ? { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
        : { tools: [] };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    autoRestart: false,
  });
  await service.start();
  const bytes = Buffer.from("中文 stderr 诊断", "utf8");
  child.stderr.write(bytes.subarray(0, 2));
  child.stderr.write(bytes.subarray(2, 7));
  child.stderr.write(bytes.subarray(7));
  assert.equal(service.stderrTail, "中文 stderr 诊断");
  child.stderr.end();
  assert.equal(service.stderrTail, "中文 stderr 诊断");
  await service.stop();
});


test("flushes pending MCP stderr bytes when the process closes before stream end", async () => {
  const child = fakeChild();
  child.stdin.on("data", data => {
    for (const line of data.toString("utf8").trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      const result = request.method === "initialize"
        ? { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } }
        : { tools: [] };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    autoRestart: false,
  });
  await service.start();
  const bytes = Buffer.from("最后诊断", "utf8");
  child.stderr.write(bytes.subarray(0, 3));
  child.stderr.write(bytes.subarray(3, 6));
  child.stderr.write(bytes.subarray(6));
  child.emit("close", 1, "SIGTERM");
  assert.equal(service.stderrTail, "最后诊断");
  assert.equal(service.getStatus().state, "failed");
  assert.equal(service.stderrDecoder, null);
  assert.equal(service.stdoutDecoder, null);
  await service.stop();
});


test("terminates the MCP process when a tool call times out", async () => {
  const child = fakeChild();
  child.stdin = new PassThrough();
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit("close", null, "SIGTERM")); return true; };
  child.stdin.on("data", data => {
    for (const line of data.toString("utf8").trim().split("\n")) {
      if (!line) continue;
      const request = JSON.parse(line);
      if (request.method === "initialize") child.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: request.id,
        result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "uixt", version: "test" } },
      }) + "\n");
      if (request.method === "tools/list") child.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: request.id,
        result: { tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }] },
      }) + "\n");
    }
  });
  const { HttpRunnerMcpService } = await import("../src/index.mjs");
  const service = new HttpRunnerMcpService({
    runtimeManager: { spawnHrp: async () => child },
    toolCallTimeoutMs: 5,
    shutdownTimeoutMs: 50,
    autoRestart: false,
  });
  await service.start();
  await assert.rejects(
    service.callTool("tap_xy", {}),
    error => error.statusCode === 504 && /request timed out: tools\/call/.test(error.message),
  );
  assert.equal(child.killed, true);
  assert.equal(service.pending.size, 0);
  assert.equal(service.getStatus().state, "stopped");
  assert.equal(service.child, null);
});

test("holds a project Python usage lease until the HttpRunner child closes", async () => {
  const child = fakeChild(); let received; let released = 0;
  const venvDir = "/data/project-venv";
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async (...args) => { received = args; return child; } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async () => venvDir,
    acquireProjectPythonEnvironmentLease: async () => ({
      venvDir,
      release: async () => { released++; },
    }),
  });
  const promise = engine.executeCommand("run", ["case.yaml"], { cwd: "/workspace/project" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(released, 0, "the lease remains active while the child is running");
  assert.deepEqual(received[0], ["--venv", venvDir, "run", "case.yaml"]);
  child.emit("close", 0, null);
  assert.equal((await promise).status, "succeeded");
  assert.equal(released, 1, "the lease is released after child close");
});

test("releases a project Python usage lease when process startup fails", async () => {
  let released = 0;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => { throw new Error("spawn failed"); } },
    pythonRuntimeManager: {
      initialize: async () => ({ executable: "/managed/python", binDir: "/managed/bin", venvDir: "/managed/global-venv" }),
    },
    resolveProjectPythonEnvironment: async () => "/data/project-venv",
    acquireProjectPythonEnvironmentLease: async () => ({
      venvDir: "/data/project-venv",
      release: async () => { released++; },
    }),
  });
  await assert.rejects(engine.executeCommand("run", ["case.yaml"], { cwd: "/workspace/project" }), /spawn failed/);
  assert.equal(released, 1);
});
