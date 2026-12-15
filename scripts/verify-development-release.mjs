import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const EXPECTED_TARGETS = ["darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"];
const EXPECTED_INSTALLERS = [
  "HttpRunner.Harness-0.2.0-x64.exe",
  "HttpRunner.Harness-0.2.0-arm64.exe",
  "HttpRunner.Harness-0.2.0-universal.dmg",
  "HttpRunner.Harness-0.2.0-universal.zip",
];

function decodeManifest(envelope, publicKeyPem) {
  assert.ok(envelope && typeof envelope.payload === "string" && typeof envelope.signature === "string",
    "development manifest must be a signed envelope");
  const payload = Buffer.from(envelope.payload, "base64");
  assert.ok(payload.length > 0, "manifest payload must not be empty");
  assert.ok(crypto.verify(null, payload, publicKeyPem, Buffer.from(envelope.signature, "base64")),
    "development runtime manifest signature is invalid");
  return JSON.parse(payload.toString("utf8"));
}

function verifyPeExecutable(buffer, fileName) {
  assert.ok(buffer.length >= 0x40, `${fileName} is too small to be a PE executable`);
  assert.equal(buffer.toString("ascii", 0, 2), "MZ", `${fileName} is missing the DOS header`);
  const peOffset = buffer.readUInt32LE(0x3c);
  assert.ok(peOffset + 6 <= buffer.length, `${fileName} has an invalid PE header offset`);
  assert.equal(buffer.toString("ascii", peOffset, peOffset + 4), "PE\0\0",
    `${fileName} is missing the PE signature`);
  const machine = buffer.readUInt16LE(peOffset + 4);
  assert.ok([0x014c, 0x8664, 0xaa64].includes(machine),
    `${fileName} has an unsupported PE machine type: 0x${machine.toString(16)}`);
  return machine;
}

export async function verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag }) {
  assert.ok(publicKeyPem, "the one-run Ed25519 public key is required");
  assert.ok(releaseTag, "the immutable development release tag is required");
  const names = new Set(await readdir(directory));
  for (const name of EXPECTED_INSTALLERS) assert.ok(names.has(name), `missing published installer: ${name}`);
  const manifestEnvelope = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
  const manifest = decodeManifest(manifestEnvelope, publicKeyPem);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.product, "httprunner-harness");
  assert.equal(manifest.engine, "HttpRunner");
  assert.match(manifest.sourceCommit || "", /^[a-f0-9]{40}$/i);
  assert.deepEqual(Object.keys(manifest.artifacts).sort(), [...EXPECTED_TARGETS].sort());

  for (const target of EXPECTED_TARGETS) {
    const artifact = manifest.artifacts[target];
    assert.ok(artifact && typeof artifact.url === "string", `missing runtime URL for ${target}`);
    const url = new URL(artifact.url);
    assert.equal(url.pathname.split("/").at(-3), "download");
    assert.equal(url.pathname.split("/").at(-2), releaseTag,
      `runtime URL for ${target} must use this immutable release tag`);
    const fileName = path.basename(url.pathname);
    assert.ok(names.has(fileName), `missing published runtime binary: ${fileName}`);
    const binary = await readFile(path.join(directory, fileName));
    assert.equal(binary.length, artifact.size, `runtime size mismatch for ${target}`);
    assert.equal(crypto.createHash("sha256").update(binary).digest("hex"), artifact.sha256,
      `runtime SHA-256 mismatch for ${target}`);
  }

  const windowsInstallerMachines = [
    verifyPeExecutable(await readFile(path.join(directory, EXPECTED_INSTALLERS[0])), EXPECTED_INSTALLERS[0]),
    verifyPeExecutable(await readFile(path.join(directory, EXPECTED_INSTALLERS[1])), EXPECTED_INSTALLERS[1]),
  ];
  assert.deepEqual(windowsInstallerMachines, [0x8664, 0xaa64],
    "Windows x64 and ARM64 installers must contain their matching PE machine architectures");

  const dmg = await readFile(path.join(directory, EXPECTED_INSTALLERS[2]));
  assert.ok(dmg.length > 512, "macOS DMG must contain a complete disk image");
  assert.equal(dmg.toString("ascii", dmg.length - 512, dmg.length - 508), "koly",
    "macOS DMG is missing its UDIF trailer");
  const zip = await readFile(path.join(directory, EXPECTED_INSTALLERS[3]));
  assert.ok(zip.length > 4 && zip[0] === 0x50 && zip[1] === 0x4b,
    "macOS ZIP installer is not a valid ZIP archive");

  const installerStats = await Promise.all(EXPECTED_INSTALLERS.map(async name => ({
    name, size: (await stat(path.join(directory, name))).size,
  })));
  assert.ok(installerStats.every(item => item.size > 1024 * 1024), "installer assets must not be placeholder files");
  return { releaseTag, runtimeTargets: EXPECTED_TARGETS, windowsInstallerMachines, installers: installerStats };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const directory = process.env.HTTPRUNNER_RELEASE_ASSET_DIR || "dist";
  const publicKeyPem = process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
  const releaseTag = process.env.HTTPRUNNER_RELEASE_TAG;
  const result = await verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag });
  console.log(JSON.stringify({ status: "passed", ...result }, null, 2));
}
