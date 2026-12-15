import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { verifyDevelopmentRelease } from "./verify-development-release.mjs";

const tag = "httprunner-dev-123-1";
function pe(machine) {
  const buffer = Buffer.alloc(2 * 1024 * 1024);
  buffer.write("MZ", 0, "ascii");
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write("PE\0\0", 0x80, "ascii");
  buffer.writeUInt16LE(machine, 0x84);
  return buffer;
}

function zipArchive() {
  const buffer = Buffer.alloc(2 * 1024 * 1024);
  const fileName = Buffer.from("payload");
  buffer.writeUInt32LE(0x04034b50, 0);
  buffer.writeUInt16LE(fileName.length, 26);
  fileName.copy(buffer, 30);
  // Keep the fixture above the release verifier's 1 MiB minimum without
  // allocating a malformed, truncated ZIP end record.
  const centralOffset = 1024 * 1024;
  buffer.writeUInt32LE(0x02014b50, centralOffset);
  buffer.writeUInt16LE(fileName.length, centralOffset + 28);
  fileName.copy(buffer, centralOffset + 46);
  const centralSize = 46 + fileName.length;
  const endOffset = centralOffset + centralSize;
  buffer.writeUInt32LE(0x06054b50, endOffset);
  buffer.writeUInt16LE(1, endOffset + 8);
  buffer.writeUInt16LE(1, endOffset + 10);
  buffer.writeUInt32LE(centralSize, endOffset + 12);
  buffer.writeUInt32LE(centralOffset, endOffset + 16);
  return buffer.subarray(0, endOffset + 22);
}
test("verifies signed manifest, runtime hashes and all installer architectures", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harness-release-verify-"));
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  try {
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-x64.exe"), pe(0x014c));
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-arm64.exe"), pe(0x014c));
    const dmg = Buffer.alloc(2 * 1024 * 1024);
    dmg.write("koly", dmg.length - 512, "ascii");
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-universal.dmg"), dmg);
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-universal.zip"), zipArchive());
    const targets = ["darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"];
    const artifacts = {};
    for (const target of targets) {
      const fileName = `runtime-${target}.bin`;
      const binary = Buffer.from(`binary-${target}`);
      await writeFile(path.join(directory, fileName), binary);
      artifacts[target] = {
        url: `https://github.com/example/repo/releases/download/${tag}/${fileName}`,
        sha256: crypto.createHash("sha256").update(binary).digest("hex"),
        size: binary.length,
        fileName: target.startsWith("win32") ? "hrp.exe" : "hrp",
      };
    }
    const manifest = { schemaVersion: 1, product: "httprunner-harness", engine: "HttpRunner",
      sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06", artifacts };
    const payload = Buffer.from(JSON.stringify(manifest));
    const envelope = { payload: payload.toString("base64"),
      signature: crypto.sign(null, payload, privateKey).toString("base64") };
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(envelope));
    const result = await verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag: tag });
    assert.equal(result.runtimeTargets.length, 4);
    assert.deepEqual(result.windowsInstallerMachines, [0x014c, 0x014c]);
    assert.equal(result.installers.length, 4);
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-x64.exe"), pe(0x014c));
    await assert.rejects(verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag: tag }), /matching PE machine architectures/);
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-x64.exe"), pe(0x014c));
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-arm64.exe"), pe(0x9999));
    await assert.rejects(verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag: tag }), /unsupported PE machine type/);
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-arm64.exe"), pe(0x014c));
    const invalidZip = zipArchive();
    const centralOffset = invalidZip.readUInt32LE(invalidZip.length - 22 + 16);
    invalidZip.writeUInt32LE(0, centralOffset);
    await writeFile(path.join(directory, "HttpRunner.Harness-0.2.0-universal.zip"), invalidZip);
    await assert.rejects(verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag: tag }), /invalid ZIP central directory signature/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("rejects a tampered signed manifest", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const payload = Buffer.from('{"schemaVersion":1}');
  const signature = crypto.sign(null, payload, privateKey);
  const tampered = Buffer.from('{"schemaVersion":2}');
  assert.equal(crypto.verify(null, tampered, publicKey, signature), false);
});
