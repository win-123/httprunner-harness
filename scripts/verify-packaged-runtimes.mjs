import crypto from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const platform = process.env.DESKTOP_TARGET_PLATFORM;
const specs = {
  "windows-x64": { node: ["x64"], python: ["x64"], wheelhouse: ["win32-x64"], httprunner: ["x64"] },
  "windows-arm64": { node: ["arm64"], python: ["x64"], wheelhouse: ["win32-arm64"], httprunner: ["x64"] },
  "macos-universal": { node: ["x64", "arm64"], python: ["x64", "arm64"], wheelhouse: ["darwin-x64", "darwin-arm64"], httprunner: ["x64", "arm64"] },
};


async function resolveResourcesRoot(directory) {
  const start = path.resolve(directory);
  try {
    const info = await lstat(path.join(start, "managed-node"));
    if (info.isDirectory() && !info.isSymbolicLink()) return start;
  } catch {}
  const pending = [start];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = path.join(current, entry.name);
      if (entry.name === "managed-node") return current;
      pending.push(child);
    }
  }
  throw new Error(`Packaged managed runtime resource directories were not found under ${start}.`);
}

async function regularFile(file, label) {
  let info;
  try { info = await lstat(file); }
  catch (error) { throw new Error(`Packaged ${label} is missing or unreadable: ${file} (${error.message}).`); }
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) throw new Error(`Packaged ${label} is not a non-empty regular file: ${file}.`);
  return readFile(file);
}

async function regularFileWithin(rootDirectory, file, label) {
  let resolvedRoot, resolvedFile;
  try {
    [resolvedRoot, resolvedFile] = await Promise.all([realpath(rootDirectory), realpath(file)]);
  } catch (error) {
    throw new Error(`Packaged ${label} is missing or unreadable: ${file} (${error.message}).`);
  }
  const relative = path.relative(resolvedRoot, resolvedFile);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Packaged ${label} resolves outside its managed runtime directory: ${file}.`);
  }
  let info;
  try { info = await lstat(resolvedFile); }
  catch (error) { throw new Error(`Packaged ${label} is missing or unreadable: ${file} (${error.message}).`); }
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) {
    throw new Error(`Packaged ${label} target is not a non-empty regular file: ${file}.`);
  }
  return readFile(resolvedFile);
}

async function metadata(file, label) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { throw new Error(`Packaged ${label} metadata is missing or invalid: ${error.message}.`); }
}

function assertHash(actual, expected, label) {
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/i.test(expected) ||
      crypto.createHash("sha256").update(actual).digest("hex") !== expected.toLowerCase()) {
    throw new Error(`Packaged ${label} SHA-256 mismatch.`);
  }
}

export async function verifyPackagedRuntimes({ directory = process.env.DESKTOP_UNPACKED_DIR, targetPlatform = platform, hostPlatform = process.platform } = {}) {
  const spec = specs[targetPlatform];
  if (!spec) throw new Error("DESKTOP_TARGET_PLATFORM must identify a supported production desktop target.");
  if (!directory) throw new Error("DESKTOP_UNPACKED_DIR must point to the packaged application's Resources directory.");
  const root = await resolveResourcesRoot(directory);
  const executable = name => hostPlatform === "win32" ? `${name}.exe` : name;
  let checked = 0;

  for (const arch of spec.node) {
    const base = path.join(root, "managed-node", arch);
    const bytes = await regularFile(path.join(base, executable("node")), `Node.js ${arch} executable`);
    const info = await metadata(path.join(base, "runtime.json"), `Node.js ${arch}`);
    if (info.target !== `${hostPlatform}-${arch}` || typeof info.version !== "string") throw new Error(`Packaged Node.js ${arch} metadata target/version is invalid.`);
    assertHash(bytes, info.sha256, `Node.js ${arch} executable`);
    checked++;
  }

  for (const arch of spec.python) {
    const base = path.join(root, "managed-python", arch);
    const pythonPath = hostPlatform === "win32" ? path.join(base, "python", "python.exe") : path.join(base, "python", "bin", "python3");
    const bytes = await regularFileWithin(base, pythonPath, `CPython ${arch} executable`);
    const info = await metadata(path.join(base, "runtime.json"), `CPython ${arch}`);
    if (info.target !== `${hostPlatform}-${arch}` || typeof info.version !== "string") throw new Error(`Packaged CPython ${arch} metadata target/version is invalid.`);
    assertHash(bytes, info.executableSha256, `CPython ${arch} executable`);
    checked++;
  }

  for (const target of spec.wheelhouse) {
    const base = path.join(root, "python-wheelhouse", target);
    const info = await metadata(path.join(base, "wheelhouse.json"), `Python wheelhouse ${target}`);
    if (info.target !== target || info.package !== "funppy==0.4.3" ||
        !Array.isArray(info.wheels) || info.wheels.length !== info.wheelCount ||
        !info.wheelHashes || typeof info.wheelHashes !== "object" || Array.isArray(info.wheelHashes) ||
        JSON.stringify(Object.keys(info.wheelHashes).sort()) !== JSON.stringify([...info.wheels].sort())) {
      throw new Error(`Packaged Python wheelhouse metadata is incomplete for ${target}.`);
    }
    for (const wheel of info.wheels) {
      if (typeof wheel !== "string" || path.basename(wheel) !== wheel || !wheel.toLowerCase().endsWith(".whl")) {
        throw new Error(`Packaged Python wheelhouse contains an invalid file entry for ${target}.`);
      }
      const bytes = await regularFile(path.join(base, wheel), `Python wheel ${wheel}`);
      assertHash(bytes, info.wheelHashes[wheel], `Python wheel ${wheel}`);
      checked++;
    }
  }

  for (const arch of spec.httprunner) {
    const base = path.join(root, "managed-httprunner", arch);
    const bytes = await regularFile(path.join(base, executable("hrp")), `HttpRunner ${arch} executable`);
    const info = await metadata(path.join(base, "runtime.json"), `HttpRunner ${arch}`);
    if (info.target !== `${hostPlatform}-${arch}` || typeof info.version !== "string") throw new Error(`Packaged HttpRunner ${arch} metadata target/version is invalid.`);
    assertHash(bytes, info.sha256, `HttpRunner ${arch} executable`);
    checked++;
  }

  return { targetPlatform, resourcesDirectory: root, checkedFiles: checked };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await verifyPackagedRuntimes();
  console.log(`Verified ${result.checkedFiles} packaged managed runtime files for ${result.targetPlatform} in ${result.resourcesDirectory}.`);
}
