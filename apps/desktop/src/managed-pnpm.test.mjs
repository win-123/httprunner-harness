import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createManagedToolPathEnvironment, MANAGED_PNPM_VERSION, prepareManagedPnpm } from "./managed-pnpm.mjs";

function fakeChild(output, code = 0, beforeClose = async () => {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {};
  queueMicrotask(async () => {
    await beforeClose();
    if (output) child.stdout.write(output);
    child.emit("close", code, null);
  });
  return child;
}

test("installs and verifies the pinned pnpm with the managed Node/npm runtime", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "managed-pnpm-"));
  const nodeDirectory = path.join(directory, "runtime");
  const nodeExecutable = path.join(nodeDirectory, "node");
  const npmCli = path.join(nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js");
  const appDataDir = path.join(directory, "app-data");
  try {
    await mkdir(path.dirname(npmCli), { recursive: true });
    await writeFile(nodeExecutable, "");
    await writeFile(npmCli, "");
    let installs = 0;
    const spawnImpl = (command, args) => {
      const script = args[0];
      if (script === npmCli) {
        installs += 1;
        const packageRoot = path.join(appDataDir, "agent-tools", "node_modules", "pnpm");
        return fakeChild("added pnpm", 0, async () => {
          await mkdir(path.join(packageRoot, "bin"), { recursive: true });
          await mkdir(path.join(appDataDir, "agent-tools", "node_modules", ".bin"), { recursive: true });
          await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: MANAGED_PNPM_VERSION, bin: { pnpm: "bin/pnpm.cjs" } }));
          await writeFile(path.join(packageRoot, "bin", "pnpm.cjs"), "");
        });
      }
      return fakeChild(MANAGED_PNPM_VERSION);
    };
    const result = await prepareManagedPnpm({ nodeExecutable, appDataDir, platform: "win32", spawnImpl });
    assert.equal(result.version, MANAGED_PNPM_VERSION);
    assert.equal(installs, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reuses an already installed exact pnpm version without invoking npm", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "managed-pnpm-existing-"));
  const nodeExecutable = path.join(directory, "node");
  const appDataDir = path.join(directory, "app-data");
  const packageRoot = path.join(appDataDir, "agent-tools", "node_modules", "pnpm");
  try {
    await mkdir(path.join(packageRoot, "bin"), { recursive: true });
    await mkdir(path.join(appDataDir, "agent-tools", "node_modules", ".bin"), { recursive: true });
    await writeFile(nodeExecutable, "");
    await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: MANAGED_PNPM_VERSION, bin: { pnpm: "bin/pnpm.cjs" } }));
    await writeFile(path.join(packageRoot, "bin", "pnpm.cjs"), "");
    let calls = 0;
    const result = await prepareManagedPnpm({
      nodeExecutable, appDataDir, spawnImpl: (command, args) => { calls += 1; return fakeChild(MANAGED_PNPM_VERSION); }
    });
    assert.equal(result.version, MANAGED_PNPM_VERSION);
    assert.equal(calls, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a pnpm executable that escapes its package directory", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "managed-pnpm-escape-"));
  const nodeExecutable = path.join(directory, "node");
  const appDataDir = path.join(directory, "app-data");
  const packageRoot = path.join(appDataDir, "agent-tools", "node_modules", "pnpm");
  try {
    await mkdir(packageRoot, { recursive: true });
    await writeFile(nodeExecutable, "");
    await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: MANAGED_PNPM_VERSION, bin: { pnpm: "../../outside.js" } }));
    await assert.rejects(prepareManagedPnpm({ nodeExecutable, appDataDir, spawnImpl: () => fakeChild(MANAGED_PNPM_VERSION) }), /outside/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("prepends app-managed tools while preserving the existing PATH key", () => {
  const tools = path.resolve("app-tools"), node = path.resolve("managed-node");
  const existing = path.resolve("system-bin");
  const result = createManagedToolPathEnvironment({ Path: existing }, [tools, node]);
  assert.equal(result.Path, [tools, node, existing].join(path.delimiter));
});
