import test from "node:test";
import assert from "node:assert/strict";
import { resolveBundledRuntimeLayout } from "../src/bundled-runtime-layout.mjs";

test("Windows ARM64 keeps Node native and selects x64 Python and HttpRunner payloads", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("win32", "arm64"), {
    nodeArch: "arm64",
    pythonArch: "x64",
    pythonTarget: "win32-x64",
    pythonWheelhouseTarget: "win32-arm64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "win32-x64",
  });
});

test("Windows x64 selects only x64 runtime payloads", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("win32", "x64"), {
    nodeArch: "x64",
    pythonArch: "x64",
    pythonTarget: "win32-x64",
    pythonWheelhouseTarget: "win32-x64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "win32-x64",
  });
});

test("macOS Universal selects the active native architecture for each runtime", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("darwin", "arm64"), {
    nodeArch: "arm64",
    pythonArch: "arm64",
    pythonTarget: "darwin-arm64",
    pythonWheelhouseTarget: "darwin-arm64",
    httpRunnerArch: "arm64",
    httpRunnerTarget: "darwin-arm64",
  });
  assert.deepEqual(resolveBundledRuntimeLayout("darwin", "x64"), {
    nodeArch: "x64",
    pythonArch: "x64",
    pythonTarget: "darwin-x64",
    pythonWheelhouseTarget: "darwin-x64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "darwin-x64",
  });
});

test("rejects unsupported packaged runtime architectures", () => {
  assert.throws(() => resolveBundledRuntimeLayout("linux", "x64"), /Unsupported bundled runtime target/);
  assert.throws(() => resolveBundledRuntimeLayout("darwin", "ia32"), /Unsupported bundled runtime target/);
});
