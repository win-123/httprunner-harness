import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { ProjectPythonEnvironmentManager } from "../src/project-python-environment.mjs";

function fakeSpawn({ platform = "darwin", failPip = false, calls = [] } = {}) {
  return (executable, args, options) => {
    const call = { executable, args, options };
    calls.push(call);
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args.includes("--requirement")) {
        const requirementFile = args[args.indexOf("--requirement") + 1];
        call.requirementsContent = await readFile(requirementFile, "utf8");
      }
      if (args[0] === "-m" && args[1] === "venv") {
        const target = args[2] === "--upgrade" ? args[3] : args[2];
        const python = platform === "win32" ? path.join(target, "Scripts", "python.exe") : path.join(target, "bin", "python");
        await mkdir(path.dirname(python), { recursive: true });
        await writeFile(python, "python fixture");
      }
      if (failPip && args.includes("--requirement")) {
        child.stderr.emit("data", "simulated pip failure");
        child.emit("close", 1);
      } else child.emit("close", 0);
    });
    return child;
  };
}

test("requires explicit confirmation of the inspected requirements hash", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const manager = new ProjectPythonEnvironmentManager({ appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python", spawnImpl: fakeSpawn() });
    const inspection = await manager.inspect(project);
    await assert.rejects(manager.install(project), /explicit dependency confirmation/i);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.4\n");
    await assert.rejects(manager.install(project, { expectedSha256: inspection.sha256 }), { code: "PROJECT_DEPENDENCIES_CHANGED" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("creates an isolated project environment and reuses it for the same requirements hash", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\npytest==8.3.5\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    const inspection = await manager.inspect(project);
    const installed = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.equal(installed.installed, true);
    assert.equal(installed.reused, false);
    assert.match(installed.venvPython, /project-python-envs/);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[1].args.slice(0, 5), ["-m", "pip", "install", "--disable-pip-version-check", "--no-input"]);
    assert.equal(calls[1].requirementsContent, "requests==2.32.3\npytest==8.3.5\n");
    assert.ok(calls[1].args.includes("funppy==0.4.3"), "project environments must include the pinned HttpRunner Python plugin bridge");
    const reused = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.equal(reused.reused, true);
    assert.equal(calls.length, 3, "reusing an existing environment must not run venv, pip, or repair commands");
    const resolved = await manager.resolve(project);
    assert.equal(resolved.venvDir, installed.venvDir);
    assert.equal(resolved.sha256, inspection.sha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("repairs an incomplete environment left by an interrupted installation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    const inspection = await manager.inspect(project);
    const projectId = (await import("node:crypto")).createHash("sha256")
      .update(await (await import("node:fs/promises")).realpath(project)).digest("hex");
    const target = path.join(data, "runtime", "project-python-envs", projectId, inspection.sha256);
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "interrupted-install.marker"), "incomplete");
    assert.equal(await manager.resolve(project), null);
    const installed = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.equal(installed.installed, true);
    assert.equal(installed.reused, false);
    assert.equal(calls.length, 3, "the incomplete generation must be replaced with a fresh venv");
    await (await import("node:fs/promises")).access(installed.venvPython);
    assert.equal(await manager.resolve(project).then(result => result.sha256), inspection.sha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("does not publish a project environment when pip installation fails", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python",
      spawnImpl: fakeSpawn({ failPip: true }),
    });
    const inspection = await manager.inspect(project);
    await assert.rejects(manager.install(project, { expectedSha256: inspection.sha256 }), /simulated pip failure/);
    const parent = path.join(root, "data", "runtime", "project-python-envs");
    const projects = await readdir(parent);
    assert.equal(projects.length, 1);
    assert.deepEqual(await readdir(path.join(parent, projects[0])), [], "failed install must leave no staged or published environment");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("supports Windows virtual environment executable layout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python.exe",
      platform: "win32", spawnImpl: fakeSpawn({ platform: "win32" }),
    });
    const inspection = await manager.inspect(project);
    const result = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.match(result.venvPython, /Scripts[\\\\/]python.exe$/);
    assert.ok(result.venvPython.length <= 220, "Windows project venv paths must stay below the legacy MAX_PATH boundary");
    assert.match(result.venvDir, /[a-f0-9]{32}[\\\\/][a-f0-9]{32}$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("uses shortened Windows storage paths consistently for inventory and cleanup without mislabeling hashes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python.exe",
      platform: "win32", spawnImpl: fakeSpawn({ platform: "win32" }),
    });
    const hashes = [];
    for (const version of ["2.32.1", "2.32.2", "2.32.3"]) {
      await writeFile(path.join(project, "requirements.txt"), "requests==" + version + "\n");
      const inspection = await manager.inspect(project);
      hashes.push(inspection.sha256);
      await manager.install(project, { expectedSha256: inspection.sha256 });
    }
    const inventory = await manager.list(project);
    assert.equal(inventory.environments.length, 3);
    assert.equal(inventory.currentSha256, hashes[2]);
    assert.ok(inventory.environments.every(item => /^[a-f0-9]{32}$/.test(item.storageKey)));
    assert.ok(inventory.environments.every(item => item.sha256 === null || /^[a-f0-9]{64}$/.test(item.sha256)));
    assert.equal(inventory.environments.find(item => item.current).sha256, hashes[2]);
    const result = await manager.cleanup(project, { keep: 1 });
    assert.equal(result.removed.length, 2);
    assert.equal(result.retained.length, 1);
    assert.equal((await manager.list(project)).environments.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("isolates concurrent dependency installations across different projects", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-parallel-"));
  const calls = [];
  try {
    const data = path.join(root, "data");
    const firstProject = path.join(root, "project-one");
    const secondProject = path.join(root, "project-two");
    await mkdir(firstProject);
    await mkdir(secondProject);
    await writeFile(path.join(firstProject, "requirements.txt"), "requests==2.32.3\n");
    await writeFile(path.join(secondProject, "requirements.txt"), "six==1.16.0\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    const [firstInspection, secondInspection] = await Promise.all([
      manager.inspect(firstProject), manager.inspect(secondProject),
    ]);
    const [first, second] = await Promise.all([
      manager.install(firstProject, { expectedSha256: firstInspection.sha256 }),
      manager.install(secondProject, { expectedSha256: secondInspection.sha256 }),
    ]);
    assert.notEqual(first.venvDir, second.venvDir,
      "different projects must never share a project Python environment");
    assert.equal(first.installed, true);
    assert.equal(second.installed, true);
    assert.equal(calls.length, 6,
      "both independent projects must complete venv creation, pip installation, and path repair");
    assert.equal((await manager.resolve(firstProject)).venvDir, first.venvDir);
    assert.equal((await manager.resolve(secondProject)).venvDir, second.venvDir);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("serializes concurrent installs for the same project and requirements hash", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    const inspection = await manager.inspect(project);
    const results = await Promise.all([
      manager.install(project, { expectedSha256: inspection.sha256 }),
      manager.install(project, { expectedSha256: inspection.sha256 }),
    ]);
    assert.equal(results.filter(result => result.installed && !result.reused).length, 1);
    assert.equal(results.filter(result => result.reused).length, 1);
    assert.equal(calls.length, 3, "only one venv, pip install, and path repair should run");
    assert.equal(await manager.resolve(project).then(result => result.sha256), inspection.sha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers an abandoned cross-process install lock", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const inspection = await new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn(),
    }).inspect(project);
    const projectId = (await import("node:crypto")).createHash("sha256").update(await (await import("node:fs/promises")).realpath(project)).digest("hex");
    const target = path.join(data, "runtime", "project-python-envs", projectId, inspection.sha256);
    const lockDir = target + ".lock";
    await mkdir(lockDir, { recursive: true });
    await writeFile(path.join(lockDir, "owner.json"), JSON.stringify({ pid: 2147483647, token: "abandoned", createdAt: Date.now() }));
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn(),
    });
    const installed = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.equal(installed.installed, true);
    await assert.rejects((await import("node:fs/promises")).access(lockDir), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("lists project environments and cleanup retains current plus requested recent versions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn(),
    });
    const hashes = [];
    for (const version of ["2.32.1", "2.32.2", "2.32.3"]) {
      await writeFile(path.join(project, "requirements.txt"), "requests==" + version + "\n");
      const inspection = await manager.inspect(project);
      hashes.push(inspection.sha256);
      await manager.install(project, { expectedSha256: inspection.sha256 });
    }
    const inventory = await manager.list(project);
    assert.equal(inventory.environments.length, 3);
    assert.equal(inventory.currentSha256, hashes[2]);
    const result = await manager.cleanup(project, { keep: 1 });
    assert.equal(result.removed.length, 2);
    assert.deepEqual(result.retained, [hashes[2]]);
    assert.equal((await manager.list(project)).environments.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("switches to a new isolated environment when requirements change and preserves the previous one", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const firstInspection = await manager.inspect(project);
    const first = await manager.install(project, { expectedSha256: firstInspection.sha256 });
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.4\n");
    const secondInspection = await manager.inspect(project);
    assert.notEqual(secondInspection.sha256, firstInspection.sha256);
    const second = await manager.install(project, { expectedSha256: secondInspection.sha256 });
    assert.notEqual(second.venvDir, first.venvDir);
    assert.equal((await manager.resolve(project)).venvDir, second.venvDir);
    const inventory = await manager.list(project);
    assert.equal(inventory.environments.length, 2);
    assert.ok(inventory.environments.some(item => item.sha256 === firstInspection.sha256));
    assert.ok(inventory.environments.some(item => item.sha256 === secondInspection.sha256 && item.current));
    await (await import("node:fs/promises")).access(first.venvPython);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed replacement dependency installation leaves the previous environment intact", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const successful = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ calls }),
    });
    const firstInspection = await successful.inspect(project);
    const first = await successful.install(project, { expectedSha256: firstInspection.sha256 });
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.4\n");
    const changed = await successful.inspect(project);
    const failing = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn({ failPip: true }),
    });
    await assert.rejects(failing.install(project, { expectedSha256: changed.sha256 }), /simulated pip failure/);
    await (await import("node:fs/promises")).access(first.venvPython);
    const inventory = await successful.list(project);
    assert.deepEqual(inventory.environments.map(item => item.sha256), [firstInspection.sha256]);
    assert.equal(await successful.resolve(project), null, "the changed requirements must not silently select the stale environment");
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("terminates a project dependency command that exceeds its execution timeout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-timeout-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const spawnImpl = (executable, args, options) => {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      options.signal.addEventListener("abort", () => queueMicrotask(() => child.emit("close", null, "SIGTERM")), { once: true });
      return child;
    };
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"), pythonExecutable: "/managed/python", spawnImpl, commandTimeoutMs: 25,
    });
    const inspection = await manager.inspect(project);
    await assert.rejects(
      manager.install(project, { expectedSha256: inspection.sha256 }),
      /dependency command timed out/i,
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("cleanup preserves a project environment while a usage lease is active", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-lease-"));
  try {
    const project = path.join(root, "project");
    const data = path.join(root, "data");
    await mkdir(project);
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: data, pythonExecutable: "/managed/python", spawnImpl: fakeSpawn(),
    });
    const hashes = [];
    for (const version of ["2.32.1", "2.32.2"]) {
      await writeFile(path.join(project, "requirements.txt"), "requests==" + version + "\n");
      const inspection = await manager.inspect(project);
      hashes.push(inspection.sha256);
      await manager.install(project, { expectedSha256: inspection.sha256 });
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const lease = await manager.acquireUsageLease(project);
    assert.ok(lease);
    assert.equal(lease.sha256, hashes[1]);
    const installMarker = path.join(lease.venvDir, ".httprunner-installed-at");
    const markerMtimeBeforeLeaseChurn = (await stat(installMarker)).mtimeMs;
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\n");
    const current = await manager.inspect(project);
    await manager.install(project, { expectedSha256: current.sha256 });
    // Separate install generations so their immutable install timestamps are ordered;
    // lease file churn must not affect the retention order.
    await new Promise(resolve => setTimeout(resolve, 30));
    const cleanup = await manager.cleanup(project, { keep: 1 });
    assert.equal((await stat(installMarker)).mtimeMs, markerMtimeBeforeLeaseChurn,
      "creating and inspecting usage leases must not mutate the immutable install marker");
    assert.ok(cleanup.retained.includes(hashes[1]), "an active usage lease must retain a non-current environment");
    assert.ok(cleanup.removed.includes(hashes[0]));
    await (await import("node:fs/promises")).access(lease.venvPython);
    await lease.release();
    const afterRelease = await manager.cleanup(project, { keep: 1 });
    assert.ok(afterRelease.removed.includes(hashes[1]), "the formerly leased environment becomes eligible after release");
    assert.equal((await manager.list(project)).environments.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("installs funppy from the bundled offline wheelhouse before project requirements", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-env-wheelhouse-"));
  const calls = [];
  try {
    const project = path.join(root, "project");
    const wheelhouse = path.join(root, "wheelhouse");
    await mkdir(project);
    await mkdir(wheelhouse);
    await writeFile(path.join(project, "requirements.txt"), "requests==2.32.3\\n");
    const manager = new ProjectPythonEnvironmentManager({
      appDataDir: path.join(root, "data"),
      pythonExecutable: "/managed/python",
      wheelhouseDir: wheelhouse,
      spawnImpl: fakeSpawn({ calls }),
    });
    const inspection = await manager.inspect(project);
    const installed = await manager.install(project, { expectedSha256: inspection.sha256 });
    assert.equal(installed.installed, true);
    const pipCalls = calls.filter(call => call.args[0] === "-m" && call.args[1] === "pip");
    assert.equal(pipCalls.length, 2);
    assert.ok(pipCalls[0].args.includes("--no-index"));
    assert.ok(pipCalls[0].args.includes("--find-links"));
    assert.ok(pipCalls[0].args.includes(wheelhouse));
    assert.ok(pipCalls[0].args.includes("funppy==0.4.3"));
    assert.equal(pipCalls[0].args.includes("--requirement"), false);
    assert.ok(pipCalls[1].args.includes("--requirement"));
    assert.equal(pipCalls[1].args.includes("--no-index"), false,
      "project dependencies may use the package index after the bundled plugin bridge is installed");
  } finally { await rm(root, { recursive: true, force: true }); }
});
