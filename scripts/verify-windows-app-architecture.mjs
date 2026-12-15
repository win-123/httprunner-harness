import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifyPeExecutable } from "./verify-development-release.mjs";

const MACHINES = Object.freeze({ x64: 0x8664, arm64: 0xaa64 });

async function findExecutables(directory, targetName, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await findExecutables(fullPath, targetName, found);
    else if (entry.isFile() && entry.name === targetName) found.push(fullPath);
  }
  return found;
}

export async function verifyWindowsAppArchitecture({ directory = "release", architecture }) {
  const expectedMachine = MACHINES[architecture];
  assert.ok(expectedMachine, `Unsupported Windows application architecture: ${architecture}`);
  const candidates = await findExecutables(directory, "HttpRunner Harness.exe");
  assert.equal(candidates.length, 1,
    "the packaged Windows application must contain exactly one HttpRunner Harness.exe");
  const executable = candidates[0];
  const machine = verifyPeExecutable(await readFile(executable), executable);
  assert.equal(machine, expectedMachine,
    `Windows ${architecture} application executable has the wrong PE machine architecture`);
  const helperPath = path.join(path.dirname(executable), "resources", "process-identity-helper", "process-identity-helper.exe");
  const helperBuffer = await readFile(helperPath).catch(error => {
    throw new Error(`Packaged process identity helper is missing or unreadable: ${helperPath} (${error.message}).`);
  });
  const helperMachine = verifyPeExecutable(helperBuffer, helperPath);
  assert.equal(helperMachine, expectedMachine,
    `Windows ${architecture} process identity helper has the wrong PE machine architecture`);
  return { executable, architecture, machine, helperPath, helperMachine };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await verifyWindowsAppArchitecture({
    directory: process.env.DESKTOP_UNPACKED_DIR || "release",
    architecture: process.env.DESKTOP_TARGET_ARCH,
  });
  console.log(JSON.stringify({ status: "passed", ...result }, null, 2));
}
