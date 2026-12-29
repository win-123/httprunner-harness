import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

const verifier = fileURLToPath(new URL("./verify-staged-runtimes.mjs", import.meta.url));
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const executableName = (base, platform) => platform === "win32" ? `${base}.exe` : base;

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

async function writeExecutable(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, value);
}

async function createStagedFixture(root, platform) {
  const targetPlatform = platform === "win32" ? "windows-x64" : "macos-universal";
  const spec = platform === "win32"
    ? { node: ["x64"], python: ["x64"], wheelhouse: ["win32-x64"], httprunner: ["x64"] }
    : { node: ["x64", "arm64"], python: ["x64", "arm64"], wheelhouse: ["darwin-x64", "darwin-arm64"], httprunner: ["x64", "arm64"] };

  for (const arch of spec.node) {
    const dir = path.join(root, "build/managed-node", arch);
    const nodeBytes = "node-fixture";
    await writeExecutable(path.join(dir, executableName("node", platform)), nodeBytes);
    await writeJson(path.join(dir, "runtime.json"), { target: `${platform}-${arch}`, version: "24.22.3", sha256: digest(nodeBytes) });
  }
  for (const arch of spec.python) {
    const dir = path.join(root, "build/managed-python", arch);
    const pythonBytes = "python-fixture";
    await writeExecutable(path.join(dir, "python", platform === "win32" ? "python.exe" : path.join("bin", "python3")), pythonBytes);
    await writeJson(path.join(dir, "runtime.json"), { target: `${platform}-${arch}`, sha256: "a".repeat(64), executableSha256: digest(pythonBytes) });
  }
  for (const target of spec.wheelhouse) {
    const dir = path.join(root, "build/python-wheelhouse", target);
    const wheels = ["funppy-0.4.3-py3-none-any.whl", "grpcio-1.68.1-cp311-cp311-none.whl"];
    const wheelHashes = {};
    for (const wheel of wheels) {
      const bytes = `fixture:${target}:${wheel}`;
      await writeFile(path.join(dir, wheel), bytes);
      wheelHashes[wheel] = digest(bytes);
    }
    await writeJson(path.join(dir, "wheelhouse.json"), {
      product: "httprunner-harness", python: "3.11.18", target,
      package: "funppy==0.4.3", wheelCount: wheels.length, wheels, wheelHashes,
    });
  }
  for (const arch of spec.httprunner) {
    const dir = path.join(root, "build/managed-httprunner", arch);
    const executable = executableName("hrp", platform);
    const bytes = `httprunner-fixture:${arch}`;
    await writeExecutable(path.join(dir, executable), bytes);
    await writeJson(path.join(dir, "runtime.json"), { target: `${platform}-${arch}`, version: "5.0.0", sha256: digest(bytes) });
  }
  return targetPlatform;
}

function runVerifier(root, targetPlatform) {
  return spawnSync(process.execPath, [verifier], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DESKTOP_TARGET_PLATFORM: targetPlatform },
  });
}

test("production runtime gate accepts complete staged resources for the current build host", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-ok-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const result = runVerifier(root, target);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Verified staged Node.js, CPython, offline Python wheels, and HttpRunner/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects a missing staged runtime executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-missing-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const nodePath = path.join(root, "build/managed-node/x64", executableName("node", process.platform));
    await rm(nodePath);
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Node.js x64 executable is missing or empty/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects a modified Node.js executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-node-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const nodePath = path.join(root, "build/managed-node/x64", executableName("node", process.platform));
    await writeFile(nodePath, "tampered");
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Node.js x64 executable SHA-256 mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects a modified CPython executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-python-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const pythonPath = path.join(root, "build/managed-python/x64", "python", process.platform === "win32" ? "python.exe" : path.join("bin", "python3"));
    await writeFile(pythonPath, "tampered");
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CPython x64 executable SHA-256 mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects a modified offline wheel", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-wheel-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const wheelhouse = process.platform === "win32" ? "win32-x64" : "darwin-x64";
    await writeFile(path.join(root, "build/python-wheelhouse", wheelhouse, "funppy-0.4.3-py3-none-any.whl"), "tampered");
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Python wheel SHA-256 mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects a modified HttpRunner executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-hrp-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const hrpPath = path.join(root, "build/managed-httprunner/x64", executableName("hrp", process.platform));
    await writeFile(hrpPath, "tampered");
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /HttpRunner x64 executable SHA-256 mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production runtime gate rejects missing per-wheel hash metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-staged-runtime-no-wheel-hash-"));
  try {
    const target = await createStagedFixture(root, process.platform);
    const wheelhouse = process.platform === "win32" ? "win32-x64" : "darwin-x64";
    const metadataPath = path.join(root, "build/python-wheelhouse", wheelhouse, "wheelhouse.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    delete metadata.wheelHashes["funppy-0.4.3-py3-none-any.whl"];
    await writeJson(metadataPath, metadata);
    const result = runVerifier(root, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Python wheelhouse metadata is incomplete/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
