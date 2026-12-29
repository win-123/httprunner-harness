import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getWorkspace, setWorkspace } from "../src/server.mjs";

test("switching projects updates the active workspace and embedded-runtime environment", async () => {
  const originalWorkspace = getWorkspace();
  const originalEnvironment = process.env.HTTPRUNNER_HARNESS_WORKSPACE;
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "httprunner-workspace-selection-"));
  const projectA = path.join(temporaryRoot, "project-a");
  const projectB = path.join(temporaryRoot, "project-b");
  await Promise.all([
    (async () => { const { mkdir } = await import("node:fs/promises"); await mkdir(projectA); })(),
    (async () => { const { mkdir } = await import("node:fs/promises"); await mkdir(projectB); })(),
  ]);

  try {
    assert.deepEqual(await setWorkspace(projectA), { workspace: projectA });
    assert.equal(getWorkspace(), projectA);
    assert.equal(process.env.HTTPRUNNER_HARNESS_WORKSPACE, projectA);

    assert.deepEqual(await setWorkspace(projectB), { workspace: projectB });
    assert.equal(getWorkspace(), projectB);
    assert.equal(process.env.HTTPRUNNER_HARNESS_WORKSPACE, projectB);

    await assert.rejects(setWorkspace("relative-project"), /绝对路径/);
    await assert.rejects(setWorkspace(path.join(temporaryRoot, "missing-project")));
    assert.equal(getWorkspace(), projectB, "a rejected project selection must not replace the active project");
    assert.equal(process.env.HTTPRUNNER_HARNESS_WORKSPACE, projectB);
  } finally {
    await setWorkspace(originalWorkspace);
    if (originalEnvironment === undefined) delete process.env.HTTPRUNNER_HARNESS_WORKSPACE;
    else process.env.HTTPRUNNER_HARNESS_WORKSPACE = originalEnvironment;
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
