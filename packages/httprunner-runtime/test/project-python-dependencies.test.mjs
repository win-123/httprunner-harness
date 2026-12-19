import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { inspectProjectPythonRequirements, PROJECT_PYTHON_DEPENDENCY_LIMITS } from "../src/project-python-dependencies.mjs";

test("inspects safe project requirements without installing packages", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    await writeFile(path.join(root, "requirements.txt"), "# project deps\nrequests>=2.31,<3\npytest==8.3.5  # pinned\n");
    const result = await inspectProjectPythonRequirements(root);
    assert.deepEqual(result.requirements, ["requests>=2.31,<3", "pytest==8.3.5"]);
    assert.equal(result.count, 2);
    assert.equal(result.installRequired, true);
    assert.equal(result.installSupported, true);
    assert.match(result.message, /explicit confirmation/i);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("accepts an absent dependency file only after caller handles ENOENT", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    await assert.rejects(inspectProjectPythonRequirements(root), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects pip directives, URLs, local paths, and editable requirements", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    for (const value of ["--index-url https://example.com/simple", "-e ./plugin", "git+https://example.com/repo.git", "../outside", "package @ https://example.com/pkg.whl"]) {
      await writeFile(path.join(root, "requirements.txt"), value + "\n");
      await assert.rejects(inspectProjectPythonRequirements(root), /Unsupported requirements syntax on line 1/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects traversal, non-normalized paths, and symlinked dependency files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  const outside = path.join(root, "outside.txt");
  try {
    await writeFile(outside, "requests==2.32.3\n");
    await assert.rejects(inspectProjectPythonRequirements(root, "../outside.txt"), /stay inside/);
    await assert.rejects(inspectProjectPythonRequirements(root, "nested/../requirements.txt"), /stay inside/);
    await symlink(outside, path.join(root, "requirements.txt"));
    await assert.rejects(inspectProjectPythonRequirements(root), /Symbolic links are not allowed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("enforces bounded requirements file size and package count", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    await writeFile(path.join(root, "requirements.txt"), "x".repeat(PROJECT_PYTHON_DEPENDENCY_LIMITS.maxFileBytes + 1));
    await assert.rejects(inspectProjectPythonRequirements(root), /256 KiB limit/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("enforces the maximum number of package entries", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    const entries = Array.from(
      { length: PROJECT_PYTHON_DEPENDENCY_LIMITS.maxPackages + 1 },
      (_, index) => "package-" + index,
    );
    await writeFile(path.join(root, "requirements.txt"), entries.join("\\n") + "\\n");
    await assert.rejects(inspectProjectPythonRequirements(root), /more than 500 package entries/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects invalid UTF-8 and NUL bytes in requirements files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  try {
    await writeFile(path.join(root, "requirements.txt"), Buffer.from([0xff, 0xfe, 0xfd]));
    await assert.rejects(inspectProjectPythonRequirements(root), /valid UTF-8/);
    await writeFile(path.join(root, "requirements.txt"), Buffer.from("requests==2.32.3\\0\\n"));
    await assert.rejects(inspectProjectPythonRequirements(root), /NUL byte/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects a symlinked parent directory inside the project", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "httprunner-project-deps-outside-"));
  try {
    await writeFile(path.join(outside, "requirements.txt"), "requests==2.32.3\\n");
    await symlink(outside, path.join(root, "linked"), "dir");
    await assert.rejects(
      inspectProjectPythonRequirements(root, "linked/requirements.txt"),
      /Symbolic links are not allowed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
