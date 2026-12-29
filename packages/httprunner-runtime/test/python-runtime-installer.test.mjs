import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { createManagedPythonEnvironment, resolveManagedPythonPaths, PythonRuntimeManager } from "../src/python-runtime-installer.mjs";

test("resolves managed interpreter paths for Windows and macOS", () => {
  assert.equal(resolveManagedPythonPaths("/runtime", "darwin").executable, "/runtime/python/bin/python3");
  assert.equal(resolveManagedPythonPaths("C:\\runtime", "win32").executable, path.win32.join("C:\\runtime", "python", "python.exe"));
});

test("prepends the managed interpreter directory without discarding PATH", () => {
  const env = createManagedPythonEnvironment({ PATH: "/usr/bin", KEEP: "yes" }, { binDir: "/app/python/bin", executable: "/app/python/bin/python3" }, "darwin");
  assert.equal(env.PATH, "/app/python/bin:/usr/bin");
  assert.equal(env.KEEP, "yes");
  assert.equal(env.HTTPRUNNER_MANAGED_PYTHON, "/app/python/bin/python3");
});

test("installs pinned Python, creates an app-private venv, and installs pinned funppy", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-manager-"));
  const calls = [];
  const spawnImpl = (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-m" && args[1] === "venv") {
        const python = path.join(args[2], "bin", "python");
        await mkdir(path.dirname(python), { recursive: true });
        await writeFile(python, "test");
      }
      if (args[0] === "-m" && args[1] === "pip") assert.ok(args.includes("funppy==0.4.3"));
      child.emit("close", 0, null);
    });
    return child;
  };
  const extractImpl = async (_archive, destination) => {
    const python = path.join(destination, "python", "bin", "python3");
    await mkdir(path.dirname(python), { recursive: true });
    await writeFile(python, "test");
  };
  const downloadImpl = async (_artifact, archive) => writeFile(archive, "verified-fixture");
  try {
    const manager = new PythonRuntimeManager({ appDataDir: root, platform: "darwin", arch: "arm64", spawnImpl, extractImpl, downloadImpl });
    const result = await manager.initialize();
    assert.equal(result.version, "3.11.18");
    assert.ok(calls.some(call => call.args.join(" ").includes("funppy==0.4.3")));
    assert.ok(calls.some(call => call.args[0] === "-c" && call.args[1].includes("metadata.version")), "manager must verify the installed funppy version");
    assert.equal((await manager.status()).available, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("uses bundled Python and installs funppy only from the offline wheelhouse", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-offline-"));
  const bundled = path.join(root, "resources", "managed-python", "arm64");
  const wheelhouse = path.join(root, "resources", "python-wheelhouse");
  const python = path.join(bundled, "python", "bin", "python3");
  const calls = [];
  await mkdir(path.dirname(python), { recursive: true });
  await mkdir(wheelhouse, { recursive: true });
  const wheelName = "funppy-0.4.3-py3-none-any.whl";
  await writeFile(path.join(wheelhouse, wheelName), "fixture-wheel");
  await writeFile(path.join(wheelhouse, "wheelhouse.json"), JSON.stringify({
    product: "httprunner-harness", python: "3.11.18", target: "darwin-arm64",
    package: "funppy==0.4.3", wheelCount: 1, wheels: [wheelName],
    wheelHashes: { [wheelName]: "f36b78f6b00e4ffc0ca0ae15c97cc8653705681563fe446176452b3464f11b33" },
  }));
  await writeFile(python, "bundled-python");
  await writeFile(path.join(bundled, "runtime.json"), JSON.stringify({ runtime: "CPython", version: "3.11.18", target: "darwin-arm64", executableSha256: crypto.createHash("sha256").update("bundled-python").digest("hex") }));
  const spawnImpl = (executable, args) => {
    calls.push({ executable, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-m" && args[1] === "venv") {
        const venvPython = path.join(args[2], "bin", "python");
        await mkdir(path.dirname(venvPython), { recursive: true });
        await writeFile(venvPython, "venv-python");
      }
      if (args[0] === "-m" && args[1] === "pip") {
        assert.ok(args.includes("--no-index"));
        assert.ok(args.includes("--find-links"));
        assert.ok(args.includes(wheelhouse));
        assert.ok(args.includes("funppy==0.4.3"));
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const manager = new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"),
      platform: "darwin",
      arch: "arm64",
      bundledRuntimeDir: bundled,
      wheelhouseDir: wheelhouse,
      spawnImpl,
      downloadImpl: async () => { throw new Error("network must not be used"); },
    });
    const result = await manager.initialize();
    assert.equal(result.executable, python);
    // A packaged interpreter lives under read-only resources; subprocess cwd
    // must instead exist under the writable per-user application data folder.
    assert.deepEqual(await readdir(manager.runtimeDir), []);
    assert.ok(calls.some(call => call.args[0] === "-m" && call.args[1] === "pip"));
    assert.equal(calls.some(call => call.args[0] === "-m" && call.args[1] === "pip" && call.args.includes("--index-url")), false);
    await writeFile(path.join(wheelhouse, wheelName), "tampered-wheel");
    const tamperedManager = new PythonRuntimeManager({
      appDataDir: path.join(root, "tampered-user-data"),
      platform: "darwin",
      arch: "arm64",
      bundledRuntimeDir: bundled,
      wheelhouseDir: wheelhouse,
      spawnImpl: () => { throw new Error("Python must not start with a modified wheel"); },
    });
    await assert.rejects(tamperedManager.initialize(), /wheel SHA-256 verification failed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("accepts an internal CPython executable symlink and rejects links escaping the runtime", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-symlink-"));
  const bundled = path.join(root, "resources", "managed-python", "arm64");
  const wheelhouse = path.join(root, "resources", "python-wheelhouse");
  const bin = path.join(bundled, "python", "bin");
  const python = path.join(bin, "python3");
  const versioned = path.join(bin, "python3.11");
  await mkdir(bin, { recursive: true });
  await mkdir(wheelhouse, { recursive: true });
  await writeFile(versioned, "bundled-python-target");
  await symlink("python3.11", python);
  await writeFile(path.join(bundled, "runtime.json"), JSON.stringify({
    runtime: "CPython", version: "3.11.18", target: "darwin-arm64",
    executableSha256: crypto.createHash("sha256").update("bundled-python-target").digest("hex"),
  }));
  const wheelName = "funppy-0.4.3-py3-none-any.whl";
  await writeFile(path.join(wheelhouse, wheelName), "fixture-wheel");
  await writeFile(path.join(wheelhouse, "wheelhouse.json"), JSON.stringify({
    product: "httprunner-harness", python: "3.11.18", target: "darwin-arm64",
    package: "funppy==0.4.3", wheelCount: 1, wheels: [wheelName],
    wheelHashes: { [wheelName]: crypto.createHash("sha256").update("fixture-wheel").digest("hex") },
  }));
  const spawnImpl = (executable, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      else if (args[0] === "-c") child.stderr.emit("data", "");
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const manager = new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, wheelhouseDir: wheelhouse, spawnImpl,
    });
    const result = await manager.initialize();
    assert.equal(result.executable, python);

    const outside = path.join(root, "outside-python");
    await writeFile(outside, "outside-runtime");
    await rm(python);
    await symlink(outside, python);
    const escaping = new PythonRuntimeManager({
      appDataDir: path.join(root, "other-user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, wheelhouseDir: wheelhouse,
      spawnImpl: () => { throw new Error("Python must not start through an external symlink"); },
    });
    await assert.rejects(escaping.initialize(), /resolves outside its managed runtime directory/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects a modified bundled CPython executable before starting Python", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-tampered-runtime-"));
  const bundled = path.join(root, "resources", "managed-python", "arm64");
  const wheelhouse = path.join(root, "resources", "python-wheelhouse");
  const python = path.join(bundled, "python", "bin", "python3");
  await mkdir(path.dirname(python), { recursive: true });
  await mkdir(wheelhouse, { recursive: true });
  await writeFile(python, "tampered-python");
  await writeFile(path.join(bundled, "runtime.json"), JSON.stringify({
    runtime: "CPython", version: "3.11.18", target: "darwin-arm64",
    executableSha256: crypto.createHash("sha256").update("original-python").digest("hex"),
  }));
  try {
    const manager = new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, wheelhouseDir: wheelhouse,
      spawnImpl: () => { throw new Error("Python must not start with a modified executable"); },
    });
    await assert.rejects(manager.initialize(), /Bundled CPython executable SHA-256 verification failed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("accepts a bundled CPython target override while retaining the native wheelhouse target", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-runtime-target-"));
  const bundled = path.join(root, "resources", "managed-python", "x64");
  const wheelhouse = path.join(root, "resources", "python-wheelhouse");
  const python = path.join(bundled, "python", "bin", "python3");
  await mkdir(path.dirname(python), { recursive: true });
  await mkdir(wheelhouse, { recursive: true });
  await writeFile(python, "bundled-x64-python");
  await writeFile(path.join(bundled, "runtime.json"), JSON.stringify({
    runtime: "CPython", version: "3.11.18", target: "darwin-x64",
    executableSha256: crypto.createHash("sha256").update("bundled-x64-python").digest("hex"),
  }));
  const wheelName = "funppy-0.4.3-py3-none-any.whl";
  const wheelBytes = "fixture-wheel";
  await writeFile(path.join(wheelhouse, wheelName), wheelBytes);
  await writeFile(path.join(wheelhouse, "wheelhouse.json"), JSON.stringify({
    product: "httprunner-harness", python: "3.11.18", target: "darwin-arm64",
    package: "funppy==0.4.3", wheelCount: 1, wheels: [wheelName],
    wheelHashes: { [wheelName]: crypto.createHash("sha256").update(wheelBytes).digest("hex") },
  }));
  const spawnImpl = (executable, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-m" && args[1] === "venv") {
        const venvPython = path.join(args[2], "bin", "python");
        await mkdir(path.dirname(venvPython), { recursive: true });
        await writeFile(venvPython, "venv-python");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const manager = new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, bundledRuntimeTarget: "darwin-x64",
      wheelhouseDir: wheelhouse, spawnImpl,
    });
    const result = await manager.initialize();
    assert.equal(result.executable, python);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects offline wheelhouse metadata for a different architecture", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-wrong-wheelhouse-"));
  const bundled = path.join(root, "resources", "managed-python", "arm64");
  const wheelhouse = path.join(root, "resources", "python-wheelhouse", "darwin-arm64");
  await mkdir(path.join(bundled, "python", "bin"), { recursive: true });
  await mkdir(wheelhouse, { recursive: true });
  await writeFile(path.join(bundled, "python", "bin", "python3"), "bundled-python");
  await writeFile(path.join(bundled, "runtime.json"), JSON.stringify({ runtime: "CPython", version: "3.11.18", target: "darwin-arm64", executableSha256: crypto.createHash("sha256").update("bundled-python").digest("hex") }));
  await writeFile(path.join(wheelhouse, "funppy-0.4.3-py3-none-any.whl"), "fixture-wheel");
  await writeFile(path.join(wheelhouse, "wheelhouse.json"), JSON.stringify({
    product: "httprunner-harness", python: "3.11.18", target: "darwin-x64",
    package: "funppy==0.4.3", wheelCount: 1, wheels: ["funppy-0.4.3-py3-none-any.whl"],
    wheelHashes: { "funppy-0.4.3-py3-none-any.whl": "f36b78f6b00e4ffc0ca0ae15c97cc8653705681563fe446176452b3464f11b33" },
  }));
  try {
    const manager = new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, wheelhouseDir: wheelhouse,
      spawnImpl: () => { throw new Error("Python must not start with mismatched wheelhouse metadata"); },
    });
    await assert.rejects(manager.initialize(), /does not match the current target/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refuses bundled Python initialization when offline wheelhouse is absent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-no-wheelhouse-"));
  const bundled = path.join(root, "resources", "managed-python", "arm64");
  const python = path.join(bundled, "python", "bin", "python3");
  await mkdir(path.dirname(python), { recursive: true });
  await writeFile(python, "bundled-python");
  try {
    assert.throws(() => new PythonRuntimeManager({
      appDataDir: path.join(root, "user-data"), platform: "darwin", arch: "arm64",
      bundledRuntimeDir: bundled, wheelhouseDir: null,
    }), /requires a bundled offline wheelhouse/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("repairs a pre-existing virtual environment when the pinned funppy package is missing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-repair-"));
  const runtimeDir = path.join(root, "runtime", "python-runtime", "3.11.18");
  const python = path.join(runtimeDir, "python", "bin", "python3");
  const venvPython = path.join(root, "runtime", "python-venv", "bin", "python");
  await mkdir(path.dirname(python), { recursive: true });
  await mkdir(path.dirname(venvPython), { recursive: true });
  await writeFile(python, "fixture");
  await writeFile(venvPython, "fixture");
  let funppyInstalled = false;
  const calls = [];
  const spawnImpl = (_executable, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-c" && !funppyInstalled) {
        child.stderr.emit("data", "PackageNotFoundError: funppy");
        child.emit("close", 1, null);
        return;
      }
      if (args[0] === "-m" && args[1] === "pip") {
        assert.ok(args.includes("funppy==0.4.3"));
        funppyInstalled = true;
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const manager = new PythonRuntimeManager({ appDataDir: root, platform: "darwin", arch: "arm64", spawnImpl });
    const result = await manager.initialize();
    assert.equal(result.venvPython, venvPython);
    assert.equal(funppyInstalled, true);
    assert.equal(calls.filter(args => args[0] === "-c").length, 2, "must verify again after repairing the dependency");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cleans failed download artifacts and allows a clean retry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-download-retry-"));
  let downloads = 0;
  const spawnImpl = (_executable, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-m" && args[1] === "venv") {
        const python = path.join(args[2], "bin", "python");
        await mkdir(path.dirname(python), { recursive: true });
        await writeFile(python, "fixture");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  const extractImpl = async (_archive, destination) => {
    const python = path.join(destination, "python", "bin", "python3");
    await mkdir(path.dirname(python), { recursive: true });
    await writeFile(python, "fixture");
  };
  const downloadImpl = async (_artifact, archive) => {
    downloads += 1;
    if (downloads === 1) {
      await writeFile(archive, "partial-download");
      throw new Error("simulated network interruption");
    }
    await writeFile(archive, "complete-download");
  };
  try {
    const manager = new PythonRuntimeManager({ appDataDir: root, platform: "darwin", arch: "arm64", spawnImpl, extractImpl, downloadImpl });
    await assert.rejects(manager.initialize(), /simulated network interruption/);
    const parent = path.join(root, "runtime", "python-runtime");
    assert.deepEqual(await readdir(parent), [], "failed download must leave no archive or staging directory");
    const result = await manager.initialize();
    assert.equal(result.version, "3.11.18");
    assert.equal(downloads, 2, "a failed initialization must be retryable");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("serializes Python installation across independent managers sharing app data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-concurrent-"));
  let downloads = 0;
  const spawnImpl = (_executable, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (args[0] === "--version") child.stdout.emit("data", "Python 3.11.18");
      if (args[0] === "-m" && args[1] === "venv") {
        const python = path.join(args[2], "bin", "python");
        await mkdir(path.dirname(python), { recursive: true });
        await writeFile(python, "fixture");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  const extractImpl = async (_archive, destination) => {
    const python = path.join(destination, "python", "bin", "python3");
    await mkdir(path.dirname(python), { recursive: true });
    await writeFile(python, "fixture");
  };
  const downloadImpl = async (_artifact, archive) => {
    downloads += 1;
    await new Promise(resolve => setTimeout(resolve, 60));
    await writeFile(archive, "verified-fixture");
  };
  try {
    const options = { appDataDir: root, platform: "darwin", arch: "arm64", spawnImpl, extractImpl, downloadImpl };
    const first = new PythonRuntimeManager(options);
    const second = new PythonRuntimeManager(options);
    const results = await Promise.all([first.initialize(), second.initialize()]);
    assert.equal(downloads, 1, "the shared install lock must prevent duplicate runtime downloads");
    assert.equal(results[0].version, "3.11.18");
    assert.equal(results[1].version, "3.11.18");
    assert.equal((await first.status()).available, true);
    assert.equal((await second.status()).available, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

