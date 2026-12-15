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

export function verifyPeExecutable(buffer, fileName) {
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


function verifyZipArchive(buffer, fileName) {
  assert.ok(buffer.length >= 22, `${fileName} is too small to be a ZIP archive`);
  let endOffset = -1;
  const searchStart = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= searchStart; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }
  assert.notEqual(endOffset, -1, `${fileName} is missing the ZIP end-of-central-directory record`);
  const diskNumber = buffer.readUInt16LE(endOffset + 4);
  const centralDirectoryDisk = buffer.readUInt16LE(endOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(endOffset + 8);
  const totalEntries = buffer.readUInt16LE(endOffset + 10);
  const centralDirectorySize = buffer.readUInt32LE(endOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(endOffset + 16);
  const commentLength = buffer.readUInt16LE(endOffset + 20);
  assert.equal(diskNumber, 0, `${fileName} must be a single-disk ZIP archive`);
  assert.equal(centralDirectoryDisk, 0, `${fileName} central directory must be on disk zero`);
  assert.ok(totalEntries > 0, `${fileName} must contain at least one ZIP entry`);
  assert.equal(entriesOnDisk, totalEntries, `${fileName} has inconsistent ZIP entry counts`);
  assert.equal(endOffset + 22 + commentLength, buffer.length,
    `${fileName} has a truncated or trailing ZIP end record`);
  assert.ok(centralDirectoryOffset + centralDirectorySize <= endOffset,
    `${fileName} has an invalid ZIP central directory range`);
  let cursor = centralDirectoryOffset;
  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;
  for (let index = 0; index < totalEntries; index += 1) {
    assert.ok(cursor + 46 <= centralDirectoryEnd,
      `${fileName} has a truncated ZIP central directory entry`);
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50,
      `${fileName} has an invalid ZIP central directory signature`);
    cursor += 46 + buffer.readUInt16LE(cursor + 28) +
      buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
  }
  assert.equal(cursor, centralDirectoryEnd,
    `${fileName} ZIP central directory size does not match its entries`);
  return { entries: totalEntries };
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
  assert.ok(windowsInstallerMachines.every(machine => [0x014c, 0x8664, 0xaa64].includes(machine)),
    "Windows installer bootstrap executables must use a supported PE machine architecture");

  const dmg = await readFile(path.join(directory, EXPECTED_INSTALLERS[2]));
  assert.ok(dmg.length > 512, "macOS DMG must contain a complete disk image");
  assert.equal(dmg.toString("ascii", dmg.length - 512, dmg.length - 508), "koly",
    "macOS DMG is missing its UDIF trailer");
  const zip = await readFile(path.join(directory, EXPECTED_INSTALLERS[3]));
  const zipSummary = verifyZipArchive(zip, EXPECTED_INSTALLERS[3]);

  const installerStats = await Promise.all(EXPECTED_INSTALLERS.map(async name => ({
    name, size: (await stat(path.join(directory, name))).size,
  })));
  assert.ok(installerStats.every(item => item.size > 1024 * 1024), "installer assets must not be placeholder files");
  return { releaseTag, runtimeTargets: EXPECTED_TARGETS, windowsInstallerMachines, macosZipEntries: zipSummary.entries, installers: installerStats };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const directory = process.env.HTTPRUNNER_RELEASE_ASSET_DIR || "dist";
  const publicKeyPem = process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
  const releaseTag = process.env.HTTPRUNNER_RELEASE_TAG;
  const result = await verifyDevelopmentRelease({ directory, publicKeyPem, releaseTag });
  console.log(JSON.stringify({ status: "passed", ...result }, null, 2));
}
