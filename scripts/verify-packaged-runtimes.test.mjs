import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { verifyPackagedRuntimes } from "./verify-packaged-runtimes.mjs";

const host = process.platform === "win32" ? "win32" : "darwin";
const target = host === "win32" ? "windows-x64" : "macos-universal";
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const exe = name => host === "win32" ? name + ".exe" : name;

async function put(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, value);
}

async function putJson(file, value) {
  await put(file, JSON.stringify(value));
}

async function fixture(root, fixtureHost = host, fixtureTarget = target) {
  const spec = fixtureTarget === "windows-arm64"
    ? { node: ["arm64"], python: ["x64"], wheelhouse: ["win32-arm64"], hrp: ["x64"] }
    : fixtureHost === "win32"
      ? { node: ["x64"], python: ["x64"], wheelhouse: ["win32-x64"], hrp: ["x64"] }
      : { node: ["x64", "arm64"], python: ["x64", "arm64"], wheelhouse: ["darwin-x64", "darwin-arm64"], hrp: ["x64", "arm64"] };

  for (const arch of spec.node) {
    const bytes = "packaged-node-" + arch;
    const dir = path.join(root, "managed-node", arch);
    await put(path.join(dir, (fixtureHost === "win32" ? "node.exe" : "node")), bytes);
    await putJson(path.join(dir, "runtime.json"), { target: fixtureHost + "-" + arch, version: "24.22.3", sha256: digest(bytes) });
  }
  for (const arch of spec.python) {
    const bytes = "packaged-python-" + arch;
    const dir = path.join(root, "managed-python", arch);
    await put(path.join(dir, "python", fixtureHost === "win32" ? "python.exe" : path.join("bin", "python3")), bytes);
    await putJson(path.join(dir, "runtime.json"), { target: fixtureHost + "-" + arch, version: "3.11.18", executableSha256: digest(bytes) });
  }
  for (const wheelTarget of spec.wheelhouse) {
    const dir = path.join(root, "python-wheelhouse", wheelTarget);
    const wheels = ["funppy-0.4.3-py3-none-any.whl", "grpcio-1.68.1-cp311-cp311-none.whl"];
    const wheelHashes = {};
    for (const wheel of wheels) {
      const bytes = wheelTarget + ":" + wheel;
      await put(path.join(dir, wheel), bytes);
      wheelHashes[wheel] = digest(bytes);
    }
    await putJson(path.join(dir, "wheelhouse.json"), { target: wheelTarget, package: "funppy==0.4.3", wheelCount: wheels.length, wheels, wheelHashes });
  }
  for (const arch of spec.hrp) {
    const bytes = "packaged-hrp-" + arch;
    const dir = path.join(root, "managed-httprunner", arch);
    await put(path.join(dir, (fixtureHost === "win32" ? "hrp.exe" : "hrp")), bytes);
    await putJson(path.join(dir, "runtime.json"), { target: fixtureHost + "-" + arch, version: "5.0.0", sha256: digest(bytes) });
  }
}

test("packaged runtime verifier accepts complete Windows or universal macOS resources", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-ok-"));
  try {
    await fixture(root);
    const result = await verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host });
    assert.equal(result.targetPlatform, target);
    assert.ok(result.checkedFiles >= (host === "win32" ? 5 : 10));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packaged runtime verifier accepts internal CPython symlinks but rejects escaping links", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-python-link-"));
  try {
    await fixture(root);
    if (host === "win32") return;
    const base = path.join(root, "managed-python", "x64");
    const bin = path.join(base, "python", "bin");
    const entry = path.join(bin, "python3");
    const targetFile = path.join(bin, "python3.11");
    const bytes = "packaged-python-x64";
    await rm(entry);
    await writeFile(targetFile, bytes);
    await symlink("python3.11", entry);
    let result = await verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host });
    assert.equal(result.targetPlatform, target);

    const outside = path.join(root, "outside-python");
    await writeFile(outside, bytes);
    await rm(entry);
    await symlink(outside, entry);
    await assert.rejects(
      verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host }),
      /resolves outside its managed runtime directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packaged runtime verifier rejects a missing HttpRunner executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-missing-"));
  try {
    await fixture(root);
    await rm(path.join(root, "managed-httprunner", "x64", exe("hrp")));
    await assert.rejects(
      verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host }),
      /Packaged HttpRunner x64 executable is missing or unreadable/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packaged runtime verifier rejects a modified Node.js executable", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-node-"));
  try {
    await fixture(root);
    await put(path.join(root, "managed-node", "x64", exe("node")), "tampered");
    await assert.rejects(
      verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host }),
      /Packaged Node.js x64 executable SHA-256 mismatch/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packaged runtime verifier rejects a modified offline wheel", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-wheel-"));
  try {
    await fixture(root);
    const wheelTarget = host === "win32" ? "win32-x64" : "darwin-x64";
    await put(path.join(root, "python-wheelhouse", wheelTarget, "funppy-0.4.3-py3-none-any.whl"), "tampered");
    await assert.rejects(
      verifyPackagedRuntimes({ directory: root, targetPlatform: target, hostPlatform: host }),
      /Packaged Python wheel funppy-0.4.3-py3-none-any.whl SHA-256 mismatch/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packaged runtime verifier accepts the Windows ARM64 emulation runtime layout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "httprunner-packaged-runtime-win-arm64-"));
  try {
    await fixture(root, "win32", "windows-arm64");
    const result = await verifyPackagedRuntimes({ directory: root, targetPlatform: "windows-arm64", hostPlatform: "win32" });
    assert.equal(result.checkedFiles, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
