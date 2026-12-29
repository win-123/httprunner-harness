import crypto from "node:crypto";
import path from "node:path";
import os from "node:os";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, chmod, writeFile, readFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { getPythonRuntimeArtifact } from "../../packages/httprunner-runtime/src/python-runtime.mjs";

const execFile = promisify((...args) => {
  const callback = args.pop();
  const child = spawn(args[0], args[1], { ...args[2], windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => stdout += chunk);
  child.stderr.on("data", chunk => stderr += chunk);
  child.once("error", callback);
  child.once("close", code => code === 0 ? callback(null, stdout, stderr) : callback(new Error(stderr || `Command failed: ${args[0]}`)));
});
const platform = process.platform;
if (!["darwin", "win32"].includes(platform)) throw new Error("Python staging supports macOS and Windows packaging hosts only.");
const requested = (process.env.HTTPRUNNER_PYTHON_TARGET_ARCHES || process.arch).split(",").map(value => value.trim()).filter(Boolean);
const arches = [...new Set(requested)];
if (!arches.length || arches.some(value => !["x64", "arm64"].includes(value))) throw new Error("HTTPRUNNER_PYTHON_TARGET_ARCHES must contain x64 and/or arm64.");
const outputRoot = path.resolve("build/managed-python");
const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "httprunner-python-stage-"));
try {
  for (const arch of arches) {
    const artifact = getPythonRuntimeArtifact(platform, arch);
    const archive = path.join(stagingRoot, artifact.fileName);
    const response = await fetch(artifact.url, { signal: AbortSignal.timeout(180000), redirect: "follow" });
    if (!response.ok || !response.body) throw new Error(`CPython download failed for ${artifact.target} (HTTP ${response.status}).`);
    const hash = crypto.createHash("sha256");
    let received = 0;
    const meter = new Transform({ transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > artifact.size) return callback(new Error("CPython archive exceeded pinned size."));
      hash.update(chunk);
      callback(null, chunk);
    }});
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(archive, { flags: "wx", mode: 0o600 }));
    if (received !== artifact.size || hash.digest("hex") !== artifact.sha256.toLowerCase()) throw new Error(`CPython archive integrity verification failed for ${artifact.target}.`);
    const destination = path.join(outputRoot, arch);
    await rm(destination, { recursive: true, force: true });
    await mkdir(destination, { recursive: true });
    await execFile(platform === "win32" ? "tar.exe" : "tar", ["-xzf", archive, "-C", destination], { windowsHide: true });
    const executable = path.join(destination, "python", platform === "win32" ? "python.exe" : "bin/python3");
    const info = await stat(executable);
    if (!info.isFile()) throw new Error(`Staged CPython executable is missing for ${artifact.target}.`);
    if (platform !== "win32") await chmod(executable, 0o755);
    await writeFile(path.join(destination, "runtime.json"), JSON.stringify({
      runtime: "CPython", version: artifact.version, target: artifact.target,
      archive: artifact.fileName, sha256: artifact.sha256, size: artifact.size,
      executableSha256: crypto.createHash("sha256").update(await readFile(executable)).digest("hex"),
    }, null, 2) + "\n", { mode: 0o644 });
    console.log("Staged verified CPython", artifact.version, artifact.target, "at", executable);
  }
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
