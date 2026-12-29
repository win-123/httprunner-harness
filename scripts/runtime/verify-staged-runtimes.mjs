import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const platform = process.env.DESKTOP_TARGET_PLATFORM;
const specs = {
  "windows-x64": {
    node: ["x64"], python: ["x64"], wheelhouse: ["win32-x64"], httprunner: ["x64"],
  },
  "windows-arm64": {
    node: ["arm64"], python: ["x64"], wheelhouse: ["win32-arm64"], httprunner: ["x64"],
  },
  "macos-universal": {
    node: ["x64", "arm64"], python: ["x64", "arm64"],
    wheelhouse: ["darwin-x64", "darwin-arm64"], httprunner: ["x64", "arm64"],
  },
};
const spec = specs[platform];
if (!spec) throw new Error("DESKTOP_TARGET_PLATFORM must identify a supported production desktop target.");

const root = process.cwd();
const exists = async file => {
  try {
    const info = await stat(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
};
const requireFile = async (file, label) => {
  if (!(await exists(file))) throw new Error(`Staged ${label} is missing or empty: ${path.relative(root, file)}`);
};
const readJson = async (file, label) => {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { throw new Error(`Staged ${label} metadata is missing or invalid: ${error.message}`); }
};

for (const arch of spec.node) {
  const directory = path.join(root, "build/managed-node", arch);
  const executable = path.join(directory, process.platform === "win32" ? "node.exe" : "node");
  await requireFile(executable, `Node.js ${arch} executable`);
  const metadata = await readJson(path.join(directory, "runtime.json"), `Node.js ${arch}`);
  if (metadata.target !== `${process.platform}-${arch}` || typeof metadata.version !== "string" ||
      typeof metadata.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(metadata.sha256)) {
    throw new Error(`Node.js ${arch} metadata does not match its target or lacks an executable SHA-256.`);
  }
  const actualHash = crypto.createHash("sha256").update(await readFile(executable)).digest("hex");
  if (actualHash !== metadata.sha256.toLowerCase()) throw new Error(`Node.js ${arch} executable SHA-256 mismatch.`);
}

for (const arch of spec.python) {
  const directory = path.join(root, "build/managed-python", arch);
  const executable = path.join(directory, "python", process.platform === "win32" ? "python.exe" : "bin/python3");
  await requireFile(executable, `CPython ${arch} executable`);
  const metadata = await readJson(path.join(directory, "runtime.json"), `CPython ${arch}`);
  if (metadata.target !== `${process.platform}-${arch}` || typeof metadata.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(metadata.sha256) || typeof metadata.executableSha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(metadata.executableSha256)) {
    throw new Error(`CPython ${arch} metadata is invalid or lacks an executable SHA-256.`);
  }
  const actualHash = crypto.createHash("sha256").update(await readFile(executable)).digest("hex");
  if (actualHash !== metadata.executableSha256.toLowerCase()) throw new Error(`CPython ${arch} executable SHA-256 mismatch.`);
}

for (const target of spec.wheelhouse) {
  const directory = path.join(root, "build/python-wheelhouse", target);
  const metadata = await readJson(path.join(directory, "wheelhouse.json"), `Python wheelhouse ${target}`);
  if (metadata.target !== target || metadata.package !== "funppy==0.4.3" ||
      !Number.isInteger(metadata.wheelCount) || metadata.wheelCount < 2 ||
      !Array.isArray(metadata.wheels) || metadata.wheels.length !== metadata.wheelCount ||
      !metadata.wheelHashes || typeof metadata.wheelHashes !== "object" ||
      Array.isArray(metadata.wheelHashes) ||
      JSON.stringify(Object.keys(metadata.wheelHashes).sort()) !== JSON.stringify([...metadata.wheels].sort())) {
    throw new Error(`Python wheelhouse metadata is incomplete for ${target}.`);
  }
  for (const wheel of metadata.wheels) {
    if (typeof wheel !== "string" || !wheel.toLowerCase().endsWith(".whl") || path.basename(wheel) !== wheel) {
      throw new Error(`Python wheelhouse contains an invalid file entry for ${target}.`);
    }
    const wheelPath = path.join(directory, wheel);
    await requireFile(wheelPath, `Python wheel ${wheel}`);
    const expectedHash = metadata.wheelHashes[wheel];
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      throw new Error(`Python wheel SHA-256 entry is invalid for ${wheel}.`);
    }
    const actualHash = crypto.createHash("sha256").update(await readFile(wheelPath)).digest("hex");
    if (actualHash !== expectedHash) throw new Error(`Python wheel SHA-256 mismatch for ${wheel}.`);
  }
  if (!metadata.wheels.some(wheel => /^funppy-0\.4\.3-/i.test(wheel))) {
    throw new Error(`Python wheelhouse is missing pinned funppy for ${target}.`);
  }
}

for (const arch of spec.httprunner) {
  const directory = path.join(root, "build/managed-httprunner", arch);
  const executable = path.join(directory, process.platform === "win32" ? "hrp.exe" : "hrp");
  await requireFile(executable, `HttpRunner ${arch} executable`);
  const metadata = await readJson(path.join(directory, "runtime.json"), `HttpRunner ${arch}`);
  if (metadata.target !== `${process.platform}-${arch}` || typeof metadata.version !== "string" ||
      typeof metadata.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(metadata.sha256)) {
    throw new Error(`HttpRunner ${arch} metadata is incomplete.`);
  }
  const actualHash = crypto.createHash("sha256").update(await readFile(executable)).digest("hex");
  if (actualHash !== metadata.sha256.toLowerCase()) throw new Error(`HttpRunner ${arch} executable SHA-256 mismatch.`);
}

console.log(`Verified staged Node.js, CPython, offline Python wheels, and HttpRunner resources for ${platform}.`);
