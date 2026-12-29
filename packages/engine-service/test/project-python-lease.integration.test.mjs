import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { ProjectPythonEnvironmentManager } from "../../httprunner-runtime/src/project-python-environment.mjs";
import { HttpRunnerEngineService } from "../src/index.mjs";

function fixtureSpawn() {
  return (executable, args) => {
    const child = spawn(process.execPath, ["-e", `
      const fs = require("node:fs");
      const path = require("node:path");
      const args = process.argv.slice(1);
      if (args[0] === "-m" && args[1] === "venv") {
        const target = args[2] === "--upgrade" ? args[3] : args[2];
        const python = path.join(target, "bin", "python");
        fs.mkdirSync(path.dirname(python), { recursive: true });
        fs.writeFileSync(python, "managed python fixture");
      }
    `, "--", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    return child;
  };
}

test("retries lease acquisition when cleanup removes the resolved generation first", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-engine-lease-race-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"),
      pythonExecutable: process.execPath,
      spawnImpl: fixtureSpawn(),
    });
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.1\n");
    const firstInspection = await manager.inspect(project);
    const first = await manager.install(project, { expectedSha256: firstInspection.sha256 });
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.2\n");
    const secondInspection = await manager.inspect(project);
    const second = await manager.install(project, { expectedSha256: secondInspection.sha256 });

    const resolveNormally = manager.resolve.bind(manager);
    let unblockResolve;
    let enteredResolve;
    const resolveEntered = new Promise(resolve => { enteredResolve = resolve; });
    const blocked = new Promise(resolve => { unblockResolve = resolve; });
    let firstResolve = true;
    manager.resolve = async (...args) => {
      if (firstResolve) {
        firstResolve = false;
        enteredResolve();
        await blocked;
        return first;
      }
      return resolveNormally(...args);
    };

    const acquiring = manager.acquireUsageLease(project);
    await resolveEntered;
    const cleanup = await manager.cleanup(project, { keep: 1 });
    assert.ok(cleanup.removed.includes(firstInspection.sha256),
      "cleanup wins the race and removes the stale generation before lease creation");
    unblockResolve();

    const lease = await acquiring;
    assert.equal(lease.venvDir, second.venvDir,
      "lease acquisition must re-resolve and lease the current generation after losing the race");
    await lease.release();
    assert.equal((await manager.list(project)).environments.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("real HttpRunner child keeps its project Python environment until process exit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-engine-lease-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.1\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"),
      pythonExecutable: process.execPath,
      spawnImpl: fixtureSpawn(),
    });
    const firstInspection = await manager.inspect(project);
    const first = await manager.install(project, { expectedSha256: firstInspection.sha256 });
    let childStarted;
    const started = new Promise(resolve => { childStarted = resolve; });
    let receivedArgs;
    const engine = new HttpRunnerEngineService({
      runtimeManager: {
        async spawnHrp(args, options) {
          receivedArgs = args;
          const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 1200)"], options);
          child.once("spawn", childStarted);
          return child;
        },
      },
      requiresPythonRuntime: async () => true,
      pythonRuntimeManager: {
        async initialize() {
          return {
            executable: process.execPath,
            binDir: path.dirname(process.execPath),
            venvDir: path.dirname(path.dirname(process.execPath)),
          };
        },
      },
      resolveProjectPythonEnvironment: async () => {
        throw new Error("the engine must use the environment returned by the acquired lease");
      },
      acquireProjectPythonEnvironmentLease: cwd => manager.acquireUsageLease(cwd),
    });

    const execution = engine.executeCommand("run", [], { cwd: project, timeoutMs: 10000 });
    await started;
    assert.deepEqual(receivedArgs, ["--venv", first.venvDir, "run"],
      "HttpRunner must receive the leased project environment through --venv");
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.2\n");
    const secondInspection = await manager.inspect(project);
    await manager.install(project, { expectedSha256: secondInspection.sha256 });

    const duringExecution = await manager.cleanup(project, { keep: 1 });
    assert.ok(duringExecution.retained.includes(firstInspection.sha256),
      "cleanup must retain the old environment while the real child is using it");
    assert.ok(!duringExecution.removed.includes(firstInspection.sha256));
    await execution;

    const afterExit = await manager.cleanup(project, { keep: 1 });
    assert.ok(afterExit.removed.includes(firstInspection.sha256),
      "the old environment becomes removable after the child exits and releases its lease");
    assert.equal((await manager.list(project)).environments.length, 1);
    assert.ok(first.venvDir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
