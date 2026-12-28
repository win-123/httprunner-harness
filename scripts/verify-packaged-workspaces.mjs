import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractAll, extractFile, listPackage } from "@electron/asar";

const REQUIRED_PACKAGES = Object.freeze([
  "@httprunner-harness/runtime",
  "@httprunner-harness/engine",
  "@httprunner-harness/performance",
  "@httprunner-harness/results",
  "@httprunner-harness/plugin-manager",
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
  const packagedFiles = new Set(entries.map(entry => entry.replace(/^[/\\\\]+/, "")));

  const requiredGuideModule = "apps/workbench/web/workflow-guide-navigation.mjs";
  const requiredWorkbenchHtml = "apps/workbench/web/index.html";
  const requiredWorkbenchModule = "apps/workbench/web/workbench.mjs";
  for (const requiredFile of [requiredGuideModule, requiredWorkbenchHtml, requiredWorkbenchModule]) {
    if (!packagedFiles.has(requiredFile)) {
      throw new Error(`Packaged app.asar is missing ${requiredFile}; the guided workbench cannot load completely.`);
    }
  }

  for (const packageName of REQUIRED_PACKAGES) {
    const packageRoot = `node_modules/${packageName}`;
    const packageJsonPath = `${packageRoot}/package.json`;
    if (!packagedFiles.has(packageJsonPath)) {
      throw new Error(`Packaged app.asar is missing ${packageJsonPath}; required runtime dependency was not materialized.`);
    }

    const packageJson = JSON.parse((await extractFile(absoluteAsarPath, packageJsonPath)).toString("utf8"));
    const strictTargets = collectTargets(packageJson.exports).map(target => ({ target, strict: true }));
    const legacyTargets = [
      ...(typeof packageJson.main === "string" ? [packageJson.main] : []),
      ...(typeof packageJson.module === "string" ? [packageJson.module] : []),
    ].map(target => ({ target: (target.startsWith("./") ? target.slice(2) : target), strict: false }));
    const targets = [...strictTargets, ...legacyTargets];
    if (targets.length === 0) {
      throw new Error(`Package ${packageName} has no verifiable main/module/exports entry.`);
    }
    for (const { target, strict } of targets) {
      const normalizedTarget = (target.startsWith("./") ? target.slice(2) : target);
      const candidates = strict
        ? [`${packageRoot}/${normalizedTarget}`]
        : [
            `${packageRoot}/${normalizedTarget}`,
            ...[".js", ".cjs", ".mjs", ".json"].map(extension => `${packageRoot}/${normalizedTarget}${extension}`),
            ...["index.js", "index.cjs", "index.mjs", "index.json"].map(index => `${packageRoot}/${normalizedTarget}/${index}`),
          ];
      if (!candidates.some(candidate => packagedFiles.has(candidate))) {
        throw new Error(`Packaged app.asar is missing resolvable entry ${packageRoot}/${normalizedTarget} for ${packageName}.`);
      }
    }
    console.log(`Verified ${packageName}: package metadata and ${targets.length} entry file(s).`);
  }

  // Extract the exact app.asar and run Node's real package resolver from the
  // workbench entry location. This catches missing transitive dependencies
  // that a simple archive file listing cannot detect.
  const extractedRoot = await mkdtemp(path.join(os.tmpdir(), "httprunner-asar-"));
  const workbenchSourceDir = path.join(extractedRoot, "apps", "workbench", "src");
  const probePath = path.join(workbenchSourceDir, "verify-packaged-dependencies.mjs");
  try {
    await extractAll(absoluteAsarPath, extractedRoot);
    const workbenchHtml = await readFile(path.join(extractedRoot, requiredWorkbenchHtml), "utf8");
    const workbenchModule = await readFile(path.join(extractedRoot, requiredWorkbenchModule), "utf8");
    if (!workbenchHtml.includes('src="/workbench.mjs"') || !workbenchModule.includes('./workflow-guide-navigation.mjs')) {
      throw new Error("Packaged workbench entry module does not load workflow-guide-navigation.mjs.");
    }
    const guideModulePath = path.join(extractedRoot, requiredGuideModule);
    const guideModule = await import(pathToFileURL(guideModulePath).href);
    for (const exportName of ["resolveWorkflowGuideTarget", "focusWorkflowGuideTarget", "activateWorkflowGuideTab", "createWorkflowGuideNavigator"]) {
      if (typeof guideModule[exportName] !== "function") {
        throw new Error(`Packaged workflow guide module is missing export ${exportName}.`);
      }
    }
    console.log("Verified packaged workflow guide module and its navigation exports.");

    await mkdir(workbenchSourceDir, { recursive: true });
    const probe = REQUIRED_PACKAGES
      .map(packageName => `await import(${JSON.stringify(packageName)});`)
      .join("\n");
    await writeFile(probePath, probe, "utf8");
    await import(pathToFileURL(probePath).href);
    console.log("Node ESM successfully resolved and imported every required package from extracted app.asar.");
  } finally {
    await rm(extractedRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await verifyPackagedWorkspaces(process.argv[2]);
}
