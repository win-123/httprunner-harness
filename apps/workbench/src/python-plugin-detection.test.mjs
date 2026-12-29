import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { requiresPythonRuntimeForRun } from "./python-plugin-detection.mjs";

test("detects a root debugtalk.py for a testcase in a nested directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-detect-"));
  try {
    await mkdir(path.join(root, "api", "cases"), { recursive: true });
    await writeFile(path.join(root, "debugtalk.py"), "def custom(): return 1\n");
    await writeFile(path.join(root, "api", "cases", "case.yaml"), "teststeps: []\n");
    assert.equal(await requiresPythonRuntimeForRun(root, ["api/cases/case.yaml"]), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects a nested debugtalk.py using HttpRunner's upward lookup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-detect-"));
  try {
    await mkdir(path.join(root, "service", "cases"), { recursive: true });
    await writeFile(path.join(root, "service", "debugtalk.py"), "def custom(): return 1\n");
    await writeFile(path.join(root, "service", "cases", "case.yaml"), "teststeps: []\n");
    assert.equal(await requiresPythonRuntimeForRun(root, ["service/cases/case.yaml"]), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps ordinary Go testcase projects on the Python-free path", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-detect-"));
  try {
    await mkdir(path.join(root, "api", "cases"), { recursive: true });
    await writeFile(path.join(root, "api", "cases", "case.yaml"), "teststeps: []\n");
    assert.equal(await requiresPythonRuntimeForRun(root, ["api/cases/case.yaml"]), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not inspect testcase paths outside the workspace", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-detect-"));
  try {
    assert.equal(await requiresPythonRuntimeForRun(root, ["../outside/case.yaml"]), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not initialize Python when a native plugin takes precedence", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-detect-"));
  try {
    await mkdir(path.join(root, "service", "cases"), { recursive: true });
    await writeFile(path.join(root, "service", "debugtalk.py"), "def custom(): return 1\n");
    await writeFile(path.join(root, "service", "debugtalk.bin"), "native plugin");
    assert.equal(await requiresPythonRuntimeForRun(root, ["service/cases/case.yaml"]), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("keeps the real HttpRunner execution path Python-free for ordinary YAML/JSON projects", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { HttpRunnerEngineService } = await import("../../../packages/engine-service/src/index.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-integration-"));
  let initialized = 0;
  let receivedArgs;
  let markSpawned;
  const spawned = new Promise(resolve => { markSpawned = resolve; });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    pid: 123,
    exitCode: null,
    killed: false,
    kill() { this.killed = true; return true; },
  });
  try {
    await mkdir(path.join(root, "cases"), { recursive: true });
    await writeFile(path.join(root, "cases", "case.yaml"), "teststeps: []\\n");
    const engine = new HttpRunnerEngineService({
      runtimeManager: {
        spawnHrp: async args => { receivedArgs = args; markSpawned(); return child; },
      },
      pythonRuntimeManager: {
        initialize: async () => {
          initialized += 1;
          throw new Error("ordinary YAML/JSON projects must not initialize bundled Python");
        },
      },
      requiresPythonRuntime: requiresPythonRuntimeForRun,
    });
    const execution = engine.executeCommand("run", ["cases/case.yaml"], { cwd: root });
    await spawned;
    assert.deepEqual(receivedArgs, ["run", "cases/case.yaml"]);
    assert.equal(initialized, 0);
    child.stdout.end();
    child.stderr.end();
    child.stdout.end();
    child.stderr.end();
    child.emit("close", 0, null);
    assert.equal((await execution).status, "succeeded");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("connects debugtalk.py detection to bundled Python initialization and HttpRunner --venv", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { HttpRunnerEngineService } = await import("../../../packages/engine-service/src/index.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-integration-"));
  let initialized = 0;
  let receivedArgs;
  let markSpawned;
  const spawned = new Promise(resolve => { markSpawned = resolve; });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    pid: 124,
    exitCode: null,
    killed: false,
    kill() { this.killed = true; return true; },
  });
  try {
    await mkdir(path.join(root, "cases"), { recursive: true });
    await writeFile(path.join(root, "debugtalk.py"), "def custom(): return 1\\n");
    await writeFile(path.join(root, "cases", "case.yaml"), "teststeps: []\\n");
    const engine = new HttpRunnerEngineService({
      runtimeManager: {
        spawnHrp: async args => { receivedArgs = args; markSpawned(); return child; },
      },
      pythonRuntimeManager: {
        initialize: async () => {
          initialized += 1;
          return {
            executable: "/app/runtime/python/bin/python3",
            binDir: "/app/runtime/python/bin",
            venvDir: "/app/runtime/python-venv",
          };
        },
      },
      requiresPythonRuntime: requiresPythonRuntimeForRun,
    });
    const execution = engine.executeCommand("run", ["cases/case.yaml"], { cwd: root });
    await spawned;
    assert.equal(initialized, 1);
    assert.deepEqual(receivedArgs, ["--venv", "/app/runtime/python-venv", "run", "cases/case.yaml"]);
    child.emit("close", 0, null);
    assert.equal((await execution).status, "succeeded");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
