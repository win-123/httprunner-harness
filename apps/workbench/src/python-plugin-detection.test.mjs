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
