import assert from "node:assert/strict";
import test from "node:test";
import { resolveBundledRuntimeLayout } from "./bundled-runtime-layout.mjs";

test("Windows x64 selects native runtimes and its x64 wheelhouse", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("win32", "x64"), {
    nodeArch: "x64",
    pythonArch: "x64",
    pythonTarget: "win32-x64",
    pythonWheelhouseTarget: "win32-x64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "win32-x64",
  });
});

test("Windows ARM64 keeps Node native and selects emulated x64 Python and HttpRunner", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("win32", "arm64"), {
    nodeArch: "arm64",
    pythonArch: "x64",
    pythonTarget: "win32-x64",
    pythonWheelhouseTarget: "win32-arm64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "win32-x64",
  });
});

test("macOS universal selects matching native payloads at runtime", () => {
  assert.deepEqual(resolveBundledRuntimeLayout("darwin", "x64"), {
    nodeArch: "x64",
    pythonArch: "x64",
    pythonTarget: "darwin-x64",
    pythonWheelhouseTarget: "darwin-x64",
    httpRunnerArch: "x64",
    httpRunnerTarget: "darwin-x64",
  });
  assert.deepEqual(resolveBundledRuntimeLayout("darwin", "arm64"), {
    nodeArch: "arm64",
    pythonArch: "arm64",
    pythonTarget: "darwin-arm64",
    pythonWheelhouseTarget: "darwin-arm64",
    httpRunnerArch: "arm64",
    httpRunnerTarget: "darwin-arm64",
  });
});

test("unsupported bundled runtime targets are rejected", () => {
  assert.throws(() => resolveBundledRuntimeLayout("linux", "x64"), /Unsupported bundled runtime target/);
  assert.throws(() => resolveBundledRuntimeLayout("win32", "ia32"), /Unsupported bundled runtime target/);
});
