import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { verifyWindowsAppArchitecture } from "./verify-windows-app-architecture.mjs";

function pe(machine) {
  const buffer = Buffer.alloc(512);
  buffer.write("MZ", 0, "ascii");
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write("PE\0\0", 0x80, "ascii");
  buffer.writeUInt16LE(machine, 0x84);
  return buffer;
}

test("checks the packaged Windows app executable, not the NSIS bootstrap", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harness-win-arch-"));
  try {
    const unpacked = path.join(directory, "win-unpacked");
    await mkdir(unpacked);
    const executable = path.join(unpacked, "HttpRunner Harness.exe");
    await writeFile(executable, pe(0x8664));
    await assert.rejects(
      verifyWindowsAppArchitecture({ directory, architecture: "x64" }),
      /Packaged process identity helper is missing or unreadable/,
    );
    const helperDirectory = path.join(unpacked, "resources", "process-identity-helper");
    await mkdir(helperDirectory, { recursive: true });
    const helper = path.join(helperDirectory, "process-identity-helper.exe");
    await writeFile(helper, pe(0x8664));
    await writeFile(executable, pe(0x8664));
    const result = await verifyWindowsAppArchitecture({ directory, architecture: "x64" });
    assert.equal(result.machine, 0x8664);
    await assert.rejects(
      verifyWindowsAppArchitecture({ directory, architecture: "arm64" }),
      /wrong PE machine architecture/,
    );
    await writeFile(executable, pe(0xaa64));
    await writeFile(helper, pe(0xaa64));
    const arm = await verifyWindowsAppArchitecture({ directory, architecture: "arm64" });
    assert.equal(arm.machine, 0xaa64);
    assert.equal(arm.helperMachine, 0xaa64);
    await writeFile(helper, pe(0x8664));
    await assert.rejects(
      verifyWindowsAppArchitecture({ directory, architecture: "arm64" }),
      /process identity helper has the wrong PE machine architecture/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
