import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createProjectTemplate, STARTER_TESTCASE } from "../src/project-template.mjs";

test("new project contains a runnable YAML starter testcase and reports directory", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-template-"));
  const projectPath = path.join(parent, "sample-project");
  try {
    await createProjectTemplate(projectPath);
    assert.equal(await readFile(path.join(projectPath, "testcases", "example.yaml"), "utf8"), STARTER_TESTCASE);
    assert.match(await readFile(path.join(projectPath, "README.md"), "utf8"), /example\.yaml/);
    assert.equal((await stat(path.join(projectPath, "reports"))).isDirectory(), true);
    await assert.rejects(createProjectTemplate(projectPath), /EEXIST/);
    assert.equal(await readFile(path.join(projectPath, "testcases", "example.yaml"), "utf8"), STARTER_TESTCASE,
      "a name collision must not delete the existing project");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
