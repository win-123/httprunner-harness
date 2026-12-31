import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  downloadLockedToolchain,
  readToolchainLock,
  resolveLockedToolchainArtifact,
} from "../apps/workbench/src/toolchain-download.mjs";

const fixtureBytes = Buffer.from("trusted-toolchain-archive");
const fixtureHash = createHash("sha256").update(fixtureBytes).digest("hex");

async function makeLock(root, overrides = {}) {
  const lockPath = path.join(root, "toolchain.lock.json");
  const lock = {
    schemaVersion: 1,
    tools: {
      go: {
        version: "1.23.7",
        targets: {
          "linux-x64": {
            url: "https://go.dev/dl/go1.23.7.linux-amd64.tar.gz",
            file: "go1.23.7.linux-amd64.tar.gz",
            archive: "tar.gz",
            sha256: fixtureHash,
            ...overrides,
          },
        },
      },
    },
  };
  await writeFile(lockPath, JSON.stringify(lock));
  return lockPath;
}

test("official Go lock pins all four supported desktop runtime archives", async () => {
  const lock = await readToolchainLock();
  assert.equal(lock.tools.go.version, "1.23.7");
  assert.deepEqual(Object.keys(lock.tools.go.targets).sort(), [
    "darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"
  ]);
  for (const [runtime, artifact] of Object.entries(lock.tools.go.targets)) {
    assert.match(artifact.sha256, /^[a-f0-9]{64}$/);
    assert.equal(new URL(artifact.url).protocol, "https:");
    assert.equal(path.posix.basename(new URL(artifact.url).pathname), artifact.file);
    assert.ok(["tar.gz", "zip"].includes(artifact.archive), runtime);
  }
});

test("resolves only pinned metadata and clearly blocks unapproved Python", async () => {
  const artifact = await resolveLockedToolchainArtifact("go", "linux-x64");
  assert.equal(artifact.version, "1.23.7");
  await assert.rejects(
    resolveLockedToolchainArtifact("python", "win32-x64"),
    /python toolchain is not ready/i
  );
  await assert.rejects(resolveLockedToolchainArtifact("ruby", "linux-x64"), /Unsupported/);
});

test("downloads, verifies and atomically caches a pinned archive", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hrp-toolchain-download-"));
  try {
    const lockPath = await makeLock(root);
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(fixtureBytes, { status: 200 });
    };
    const first = await downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath, fetchImpl,
    });
    assert.equal(first.cached, false);
    assert.equal(first.size, fixtureBytes.length);
    assert.deepEqual(await readFile(first.path), fixtureBytes);
    const second = await downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath, fetchImpl,
    });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects checksum mismatches and oversized downloads without caching them", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hrp-toolchain-reject-"));
  try {
    const lockPath = await makeLock(root);
    await assert.rejects(downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath,
      fetchImpl: async () => new Response("tampered", { status: 200 }),
    }), /SHA-256 verification failed/);
    await assert.rejects(downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath, maxBytes: 1024,
      fetchImpl: async () => new Response(Buffer.alloc(2048, 0x61), { status: 200 }),
    }), /size limit/);
    await assert.rejects(downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath, maxBytes: 1024,
      fetchImpl: async () => new Response(fixtureBytes, {
        status: 200, headers: { "content-length": "2048" },
      }),
    }), /size limit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("allows only approved HTTPS redirects and validates pinned URL hosts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hrp-toolchain-redirect-"));
  try {
    const lockPath = await makeLock(root);
    await assert.rejects(downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath,
      fetchImpl: async () => new Response(null, {
        status: 302, headers: { location: "https://attacker.example/archive.tar.gz" },
      }),
    }), /outside the approved HTTPS hosts/);
    const badLock = await makeLock(root, {
      url: "http://go.dev/dl/go1.23.7.linux-amd64.tar.gz",
    });
    await assert.rejects(resolveLockedToolchainArtifact("go", "linux-x64", {
      lockPath: badLock,
    }), /outside the approved HTTPS hosts/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("honors cancellation before issuing a network request", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hrp-toolchain-cancel-"));
  try {
    const lockPath = await makeLock(root);
    const controller = new AbortController();
    controller.abort();
    let called = false;
    await assert.rejects(downloadLockedToolchain("go", "linux-x64", {
      cacheRoot: root, lockPath, signal: controller.signal,
      fetchImpl: async () => { called = true; return new Response(fixtureBytes); },
    }), /cancelled/);
    assert.equal(called, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
