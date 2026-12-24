import path from "node:path";
import { readFile } from "node:fs/promises";
import { verifyManagedNodeExecutable } from "../../../packages/httprunner-runtime/src/node-runtime-verify.mjs";

export async function loadBundledNodeRuntime({
  resourcesPath,
  platform = process.platform,
  arch = process.arch,
  verifyImpl = verifyManagedNodeExecutable,
} = {}) {
  if (typeof resourcesPath !== "string" || !path.isAbsolute(resourcesPath)) {
    throw new Error("Bundled Node runtime requires an absolute application resources directory.");
  }
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error("No bundled Node.js runtime is available for this operating system.");
  }
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error("No bundled Node.js runtime is available for this architecture.");
  }
  const runtimeDir = path.join(resourcesPath, "managed-node", arch);
  const metadataPath = path.join(runtimeDir, "runtime.json");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  if (!metadata || typeof metadata.version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(metadata.version) ||
      metadata.target !== platform + "-" + arch ||
      metadata.executable !== (platform === "win32" ? "node.exe" : "node")) {
    throw new Error("Bundled Node runtime metadata is invalid or does not match this application architecture.");
  }
  const executablePath = path.join(runtimeDir, metadata.executable);
  const verified = await verifyImpl({ executablePath, expectedVersion: metadata.version });
  if (!verified?.verified || verified.executablePath !== executablePath || verified.version !== metadata.version) {
    throw new Error("Bundled Node runtime failed its executable verification.");
  }
  return { executable: executablePath, executablePath, version: metadata.version, target: metadata.target, verified: true, bundled: true };
}
