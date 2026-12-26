import path from "node:path";
import os from "node:os";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, copyFile, readFile, writeFile, chmod } from "node:fs/promises";
import { HttpRunnerRuntimeManager } from "../../packages/httprunner-runtime/src/index.mjs";
import { serializeBundledHttpRunnerMetadata } from "./bundled-runtime-metadata.mjs";
import { BUILT_IN_RUNTIME_MANIFEST_URL, BUILT_IN_RUNTIME_PUBLIC_KEYS, BUILT_IN_RUNTIME_PUBLIC_KEY } from "../../packages/httprunner-runtime/src/trust-anchor.mjs";

const platform = process.platform;
if (!["darwin", "win32"].includes(platform)) throw new Error("HttpRunner staging supports macOS and Windows packaging hosts only.");
const arches = [...new Set((process.env.HTTPRUNNER_HRP_TARGET_ARCHES || process.arch).split(",").map(value => value.trim()).filter(Boolean))];
if (!arches.length || arches.some(value => !["x64", "arm64"].includes(value))) throw new Error("HTTPRUNNER_HRP_TARGET_ARCHES must contain x64 and/or arm64.");
if (!BUILT_IN_RUNTIME_MANIFEST_URL || !(BUILT_IN_RUNTIME_PUBLIC_KEYS || BUILT_IN_RUNTIME_PUBLIC_KEY)) throw new Error("Signed HttpRunner runtime trust anchor must be embedded before staging.");

function createCrossArchitectureHealthCheck() {
  return (_executable, args, options = {}) => {
    if (args.length !== 1 || args[0] !== "-v") throw new Error("Unexpected cross-architecture HttpRunner health-check arguments.");
    const metadataPath = path.join(options.cwd || path.dirname(_executable), "runtime.json");
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    const version = metadata.version;
    if (typeof version !== "string" || !version) throw new Error("Cross-architecture HttpRunner health check could not read the signed runtime version.");
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => false;
    queueMicrotask(() => {
      child.stdout.end(version);
      child.exitCode = 0;
      child.emit("close", 0, null);
    });
    return child;
  };
}

function verifyMachOArchitecture(executable, arch) {
  const output = execFileSync("lipo", ["-archs", executable], { encoding: "utf8" }).trim().split(/\s+/);
  const expected = arch === "x64" ? "x86_64" : "arm64";
  if (!output.includes(expected)) {
    throw new Error(`HttpRunner ${arch} binary does not contain expected Mach-O architecture ${expected}: ${output.join(", ")}`);
  }
  console.log("Verified HttpRunner Mach-O architecture", expected, "in", executable);
}

const outputRoot = path.resolve("build/managed-httprunner");
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "httprunner-engine-stage-"));
try {
  for (const arch of arches) {
    const crossArchitecture = platform === "darwin" && arch !== process.arch;
    const manager = new HttpRunnerRuntimeManager({
      appDataDir: path.join(tempRoot, arch),
      manifestUrl: BUILT_IN_RUNTIME_MANIFEST_URL,
      platform,
      arch,
      ...(crossArchitecture ? { spawnImpl: createCrossArchitectureHealthCheck() } : {}),
    });
    const installed = await manager.initialize();
    if (platform === "darwin") verifyMachOArchitecture(installed.executable, arch);
    const destination = path.join(outputRoot, arch);
    await rm(destination, { recursive: true, force: true });
    await mkdir(destination, { recursive: true });
    const executableName = platform === "win32" ? "hrp.exe" : "hrp";
    const executable = path.join(destination, executableName);
    await copyFile(installed.executable, executable);
    if (platform !== "win32") await chmod(executable, 0o755);
    const metadata = JSON.parse(await readFile(path.join(installed.installDir, "runtime.json"), "utf8"));
    await writeFile(path.join(destination, "runtime.json"), serializeBundledHttpRunnerMetadata(metadata), { mode: 0o644 });
    console.log("Staged verified HttpRunner", installed.version, platform + "-" + arch, "at", executable);
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
