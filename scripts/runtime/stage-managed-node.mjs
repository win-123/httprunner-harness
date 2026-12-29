import crypto from "node:crypto";
import path from "node:path";
import { mkdir, mkdtemp, copyFile, chmod, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { installVerifiedNodeRuntime } from "../../packages/httprunner-runtime/src/node-runtime-installer.mjs";
import {
  BUILT_IN_NODE_RUNTIME_PUBLIC_KEY,
  BUILT_IN_NODE_RUNTIME_MANIFEST_URL,
} from "../../packages/httprunner-runtime/src/trust-anchor.mjs";

const platform = process.platform;
if (!["darwin", "win32"].includes(platform)) throw new Error("Managed Node staging supports macOS and Windows packaging hosts only.");
if (typeof BUILT_IN_NODE_RUNTIME_PUBLIC_KEY !== "string" || typeof BUILT_IN_NODE_RUNTIME_MANIFEST_URL !== "string") {
  throw new Error("The signed Node runtime trust anchor must be embedded before staging.");
}
const requested = (process.env.HTTPRUNNER_NODE_TARGET_ARCHES || process.arch).split(",").map(value => value.trim()).filter(Boolean);
const arches = [...new Set(requested)];
if (!arches.length || arches.some(value => !["x64", "arm64"].includes(value))) throw new Error("HTTPRUNNER_NODE_TARGET_ARCHES must contain x64 and/or arm64.");
const outputRoot = path.resolve("build/managed-node");
const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "httprunner-managed-node-"));
try {
  const response = await fetch(BUILT_IN_NODE_RUNTIME_MANIFEST_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || response.status !== 200) throw new Error("Signed Node runtime manifest download failed (HTTP " + response.status + ").");
  const envelope = await response.json();
  for (const arch of arches) {
    const installed = await installVerifiedNodeRuntime({
      appDataDir: path.join(stagingRoot, arch),
      manifestEnvelope: envelope,
      publicKeyPem: BUILT_IN_NODE_RUNTIME_PUBLIC_KEY,
      platform,
      arch,
      // Cross-architecture artifacts are hash-verified from the signed archive;
      // they are executed later on a matching end-user machine.
      verifyExecution: arch === process.arch,
    });
    const destinationDir = path.join(outputRoot, arch);
    await mkdir(destinationDir, { recursive: true });
    const executableName = platform === "win32" ? "node.exe" : "node";
    const executablePath = path.join(destinationDir, executableName);
    await copyFile(installed.executablePath, executablePath);
    if (platform !== "win32") await chmod(executablePath, 0o755);
    await writeFile(path.join(destinationDir, "runtime.json"), JSON.stringify({
      version: installed.version,
      target: installed.target,
      executable: executableName,
      sha256: crypto.createHash("sha256").update(await readFile(executablePath)).digest("hex"),
    }, null, 2) + "\n", { mode: 0o644 });
    console.log("Staged verified Node.js", installed.version, installed.target, "at", executablePath);
  }
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
