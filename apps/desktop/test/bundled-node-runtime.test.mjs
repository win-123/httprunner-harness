import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { loadBundledNodeRuntime } from "../src/bundled-node-runtime.mjs";

async function fixture(platform = "darwin", arch = "arm64") {
  const resourcesPath = await mkdtemp(path.join(os.tmpdir(), "harness-bundled-node-"));
  const runtimeDir = path.join(resourcesPath, "managed-node", arch);
  await mkdir(runtimeDir, { recursive: true });
  const executable = platform === "win32" ? "node.exe" : "node";
  const executablePath = path.join(runtimeDir, executable);
  await writeFile(executablePath, "fixture");
  await writeFile(path.join(runtimeDir, "runtime.json"), JSON.stringify({
    version: "24.22.3", target: platform + "-" + arch, executable,
  }));
  return { resourcesPath, executablePath };
}

test("loads and verifies a bundled Node runtime without a network dependency", async () => {
  const value = await fixture();
  const calls = [];
  try {
    const runtime = await loadBundledNodeRuntime({
      resourcesPath: value.resourcesPath,
      platform: "darwin",
      arch: "arm64",
      verifyImpl: async args => {
        calls.push(args);
        return { ...args, verified: true, version: "24.22.3" };
      },
    });
    assert.equal(runtime.executable, value.executablePath);
    assert.equal(runtime.version, "24.22.3");
    assert.equal(runtime.bundled, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].executablePath, value.executablePath);
  } finally {
    await rm(value.resourcesPath, { recursive: true, force: true });
  }
});

test("rejects a bundled runtime for a different architecture", async () => {
  const value = await fixture("darwin", "x64");
  try {
    await writeFile(path.join(value.resourcesPath, "managed-node", "x64", "runtime.json"), JSON.stringify({
      version: "24.22.3", target: "darwin-arm64", executable: "node",
    }));
    await assert.rejects(loadBundledNodeRuntime({
      resourcesPath: value.resourcesPath, platform: "darwin", arch: "x64",
      verifyImpl: async args => ({ ...args, verified: true, version: "24.22.3" }),
    }), /metadata is invalid or does not match/);
  } finally {
    await rm(value.resourcesPath, { recursive: true, force: true });
  }
});

test("rejects an executable that fails local verification", async () => {
  const value = await fixture();
  try {
    await assert.rejects(loadBundledNodeRuntime({
      resourcesPath: value.resourcesPath, platform: "darwin", arch: "arm64",
      verifyImpl: async args => ({ ...args, verified: false, version: "24.22.3" }),
    }), /failed its executable verification/);
  } finally {
    await rm(value.resourcesPath, { recursive: true, force: true });
  }
});
