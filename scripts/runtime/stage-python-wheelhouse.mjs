import crypto from "node:crypto";
import path from "node:path";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";

const platform = process.platform;
if (!["darwin", "win32"].includes(platform)) throw new Error("Python wheelhouse staging supports macOS and Windows packaging hosts only.");
const arches = [...new Set((process.env.HTTPRUNNER_WHEELHOUSE_TARGET_ARCHES || process.arch).split(",").map(value => value.trim()).filter(Boolean))];
if (!arches.length || arches.some(value => !["x64", "arm64"].includes(value))) throw new Error("HTTPRUNNER_WHEELHOUSE_TARGET_ARCHES must contain x64 and/or arm64.");
const python = process.env.PYTHON || (platform === "win32" ? "python" : "python3");
const root = path.resolve("build/python-wheelhouse");
const temp = await mkdtemp(path.join(path.dirname(root), "python-wheelhouse-"));
function run(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: "inherit", windowsHide: true, shell: false });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`Command failed with exit code ${code}: ${executable} ${args.join(" ")}`)));
  });
}
try {
  for (const arch of arches) {
    const target = `${platform}-${arch}`;
    const destination = path.join(temp, target);
    await mkdir(destination, { recursive: true });
    // PyPI does not publish grpcio wheels for Windows ARM64. Use the
    // official x64 CPython build under Windows 11 ARM64's x64 emulation,
    // while keeping the wheelhouse keyed to the native app target.
    const wheelArch = platform === "win32" && arch === "arm64" ? "x64" : arch;
    const tags = platform === "win32"
      ? [wheelArch === "x64" ? "win_amd64" : "win_arm64"]
      : [wheelArch === "x64" ? "macosx_10_9_x86_64" : "macosx_11_0_arm64"];
    const args = ["-m", "pip", "download", "--disable-pip-version-check", "--only-binary=:all:",
      "--python-version", "3.11", "--implementation", "cp", "--abi", "cp311", "--abi", "abi3", "--abi", "none",
      "--dest", destination];
    for (const tag of tags) args.push("--platform", tag);
    args.push("funppy==0.4.3");
    await run(python, args);
    const wheels = (await readdir(destination)).filter(name => name.toLowerCase().endsWith(".whl"));
    if (!wheels.some(name => name.toLowerCase().startsWith("funppy-0.4.3-"))) throw new Error(`funppy wheel is missing for ${target}.`);
    if (wheels.length < 2) throw new Error(`Dependency wheel set for ${target} looks incomplete; refusing to create an installer.`);

    // Resolve the complete dependency graph again using only the staged files.
    // --dry-run plus --target exercises pip's resolver without installing a
    // foreign-architecture wheel into the packaging host's Python.
    const verificationTarget = path.join(temp, `.verify-${target}`);
    const verifyArgs = ["-m", "pip", "install", "--dry-run", "--disable-pip-version-check",
      "--no-input", "--only-binary=:all:", "--no-index", "--find-links", destination,
      "--python-version", "3.11", "--implementation", "cp", "--abi", "cp311", "--abi", "abi3", "--abi", "none",
      "--target", verificationTarget];
    for (const tag of tags) verifyArgs.push("--platform", tag);
    verifyArgs.push("funppy==0.4.3");
    await run(python, verifyArgs);
    await rm(verificationTarget, { recursive: true, force: true });
    const sortedWheels = wheels.sort();
    const wheelHashes = {};
    for (const wheel of sortedWheels) {
      const bytes = await readFile(path.join(destination, wheel));
      wheelHashes[wheel] = crypto.createHash("sha256").update(bytes).digest("hex");
    }
    await writeFile(path.join(destination, "wheelhouse.json"), JSON.stringify({
      product: "httprunner-harness", python: "3.11.18", target, package: "funppy==0.4.3",
      wheelCount: sortedWheels.length, wheels: sortedWheels, wheelHashes,
    }, null, 2) + "\n");
    console.log(`Staged ${wheels.length} binary wheels for ${target}.`);
  }
  await rm(root, { recursive: true, force: true });
  await mkdir(path.dirname(root), { recursive: true });
  // Publish only complete target directories.
  const { cp } = await import("node:fs/promises");
  await cp(temp, root, { recursive: true });
} finally {
  await rm(temp, { recursive: true, force: true });
}
