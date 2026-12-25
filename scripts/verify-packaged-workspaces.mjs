import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractFile, listPackage } from "@electron/asar";

const REQUIRED_PACKAGES = Object.freeze([
  "@httprunner-harness/runtime",
  "@httprunner-harness/engine",
  "@httprunner-harness/performance",
  "@httprunner-harness/results",
  "yaml",
  "proper-lockfile",
  "graceful-fs",
  "retry",
  "signal-exit",
]);

function collectTargets(value, output = []) {
  if (typeof value === "string") {
    if (value.startsWith("./") && !value.includes("*")) output.push(value.slice(2));
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTargets(item, output);
    return output;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectTargets(item, output);
  }
  return output;
}

export async function verifyPackagedWorkspaces(asarPath) {
  if (!asarPath) throw new Error("Usage: node scripts/verify-packaged-workspaces.mjs <app.asar>");
  const absoluteAsarPath = path.resolve(asarPath);
  await readFile(absoluteAsarPath);
  const entries = await listPackage(absoluteAsarPath);
  const packagedFiles = new Set(entries.map(entry => entry.replace(/^[/\\]+/, "")));

  for (const packageName of REQUIRED_PACKAGES) {
    const packageRoot = `node_modules/${packageName}`;
    const packageJsonPath = `${packageRoot}/package.json`;
    if (!packagedFiles.has(packageJsonPath)) {
      throw new Error(`Packaged app.asar is missing ${packageJsonPath}; required runtime dependency was not materialized.`);
    }

    const packageJson = JSON.parse((await extractFile(absoluteAsarPath, packageJsonPath)).toString("utf8"));
    const targets = new Set([
      ...(typeof packageJson.main === "string" ? [packageJson.main.replace(/^\.\//, "")] : []),
      ...(typeof packageJson.module === "string" ? [packageJson.module.replace(/^\.\//, "")] : []),
      ...collectTargets(packageJson.exports),
    ]);
    if (targets.size === 0) {
      throw new Error(`Package ${packageName} has no verifiable main/module/exports entry.`);
    }
    for (const target of targets) {
      const targetPath = `${packageRoot}/${target}`;
      if (!packagedFiles.has(targetPath)) {
        throw new Error(`Packaged app.asar is missing declared entry ${targetPath} for ${packageName}.`);
      }
    }
    console.log(`Verified ${packageName}: package metadata and ${targets.size} entry file(s).`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await verifyPackagedWorkspaces(process.argv[2]);
}
