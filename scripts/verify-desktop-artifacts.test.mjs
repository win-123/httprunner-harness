import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyDesktopArtifacts } from "./verify-desktop-artifacts.mjs";

async function withDirectory(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "httprunner-desktop-artifacts-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("accepts non-empty Windows x64 installer", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "HttpRunner-Harness-0.2.0-x64.exe"), "installer");
  assert.deepEqual(await verifyDesktopArtifacts({ directory, platform: "windows-x64" }), ["HttpRunner-Harness-0.2.0-x64.exe"]);
}));

test("rejects Windows build without an executable installer", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "latest.yml"), "metadata");
  await assert.rejects(verifyDesktopArtifacts({ directory, platform: "windows-arm64" }), /missing required installer type/);
}));


test("rejects a Windows installer whose filename identifies the wrong architecture", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "HttpRunner-Harness-0.2.0-x64.exe"), "installer");
  await assert.rejects(verifyDesktopArtifacts({ directory, platform: "windows-arm64" }), /must include an installer filename identifying the arm64 architecture/);
}));

test("rejects Windows installers without an architecture marker", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "HttpRunner Harness Setup.exe"), "installer");
  await assert.rejects(verifyDesktopArtifacts({ directory, platform: "windows-x64" }), /must include an installer filename identifying the x64 architecture/);
}));
test("requires both DMG and ZIP for macOS universal build", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "HttpRunner-Harness-universal.dmg"), "dmg");
  await assert.rejects(verifyDesktopArtifacts({ directory, platform: "macos-universal" }), /\.zip/);
}));

test("rejects empty installer files", async () => withDirectory(async directory => {
  await writeFile(path.join(directory, "HttpRunner-Harness-0.2.0-x64.exe"), "");
  await assert.rejects(verifyDesktopArtifacts({ directory, platform: "windows-x64" }), /non-empty regular file/);
}));

test("rejects unknown target platform", async () => {
  await assert.rejects(verifyDesktopArtifacts({ platform: "linux-x64" }), /Unsupported desktop target platform/);
});
