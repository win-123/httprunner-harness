import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createManagedToolchainEnv,
  managedToolchainCachePath,
  resolveManagedTool,
  runManagedCommand,
} from "../apps/workbench/src/toolchain-runtime.mjs";

test("resolves only manifest-pinned managed Python/Go tools with verified checksums", async () => {
  const resources = await mkdtemp(path.join(tmpdir(), "httprunner-toolchain-"));
  try {
    const root = path.join(resources, "toolchains", "linux-x64", "python");
    await mkdir(root, { recursive: true });
    const binary = path.join(root, "python3");
    await writeFile(binary, "#!/bin/sh\\necho managed-python\\n");
    await chmod(binary, 0o755);
    const hash = createHash("sha256").update(await readFile(binary)).digest("hex");
    await writeFile(path.join(root, "toolchain.json"), JSON.stringify({
      schemaVersion: 1, tool: "python", version: "3.12.8",
      platform: "linux", arch: "x64", binary: "python3"
    }));
    await writeFile(path.join(root, "SHA256SUMS"), `${hash}  python3\\n`);
    const resolved = await resolveManagedTool("python", {
      resourcesPath: resources, platform: "linux", arch: "x64"
    });
    assert.equal(resolved.version, "3.12.8");
    assert.equal(resolved.executable, binary);
    await writeFile(binary, "tampered");
    assert.equal(await resolveManagedTool("python", {
      resourcesPath: resources, platform: "linux", arch: "x64"
    }), null);
  } finally {
    await rm(resources, { recursive: true, force: true });
  }
});

test("rejects unknown tools and incomplete resource paths", async () => {
  await assert.rejects(resolveManagedTool("ruby", { resourcesPath: "/tmp" }), /Unsupported managed tool/);
  await assert.rejects(resolveManagedTool("python", {}), /resources path is required/);
});

test("builds isolated Go cache environment without changing the caller environment", () => {
  const baseEnv = { PATH: "/system/bin", HOME: "/home/test" };
  const env = createManagedToolchainEnv([{
    name: "go", executable: "/resources/go/bin/go",
    binDir: "/resources/go/bin", root: "/resources/go"
  }], { baseEnv, cacheRoot: "/user/cache" });
  assert.equal(env.PATH, `/resources/go/bin${path.delimiter}/system/bin`);
  assert.equal(env.GOROOT, "/resources/go");
  assert.equal(env.GOMODCACHE, path.join("/user/cache", "go", "pkg", "mod"));
  assert.equal(baseEnv.PATH, "/system/bin");
  assert.equal(managedToolchainCachePath("/user/data"), path.join("/user/data", "toolchain-cache"));
});

test("runs managed commands without a shell and captures bounded output", async () => {
  const result = await runManagedCommand(process.execPath, ["-e", "process.stdout.write('ok')"], {
    timeoutMs: 5000, maxOutputBytes: 1024
  });
  assert.equal(result.stdout, "ok");
  await assert.rejects(runManagedCommand(process.execPath, ["-e", "process.exit(7)"], {
    timeoutMs: 5000, maxOutputBytes: 1024
  }), /exit 7/);
});

test("enforces managed command timeout and output caps", async () => {
  await assert.rejects(runManagedCommand(process.execPath, ["-e", "setTimeout(()=>{}, 10000)"], {
    timeoutMs: 50, maxOutputBytes: 1024
  }), /timed out/);
  await assert.rejects(runManagedCommand(process.execPath, ["-e", "process.stdout.write('x'.repeat(4096))"], {
    timeoutMs: 5000, maxOutputBytes: 1024
  }), /output limit/);
});
