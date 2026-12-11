import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_EXTENSIONS = Object.freeze({
  "windows-x64": [".exe"],
  "windows-arm64": [".exe"],
  "macos-universal": [".dmg", ".zip"],
});

export async function verifyDesktopArtifacts({ directory = path.resolve("release"), platform } = {}) {
  const required = REQUIRED_EXTENSIONS[platform];
  if (!required) throw new Error(`Unsupported desktop target platform: ${platform ?? "(missing)"}.`);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Desktop artifact directory is unavailable: ${directory} (${error.message}).`);
  }
  const files = [];
  for (const entry of entries) {
    if (!required.includes(path.extname(entry.name).toLowerCase())) continue;
    const filePath = path.join(directory, entry.name);
    const info = await lstat(filePath);
    if (!entry.isFile() || info.isSymbolicLink() || info.size <= 0) {
      throw new Error(`Desktop installer must be a non-empty regular file: ${entry.name}.`);
    }
    files.push(entry.name);
  }
  const missing = required.filter(extension =>
    !files.some(file => path.extname(file).toLowerCase() === extension));
  if (missing.length) {
    throw new Error(`Desktop build for ${platform} is missing required installer type(s): ${missing.join(", ")}.`);
  }
  const expectedArchitecture = platform === "windows-x64" ? "x64"
    : platform === "windows-arm64" ? "arm64"
      : null;
  if (expectedArchitecture && !files.some(file =>
    new RegExp(`(?:^|[-_. ])${expectedArchitecture}(?:[-_. ]|$)`, "i").test(path.basename(file, path.extname(file))))) {
    throw new Error(`Desktop build for ${platform} must include an installer filename identifying the ${expectedArchitecture} architecture.`);
  }
  return files.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const files = await verifyDesktopArtifacts({ platform: process.env.DESKTOP_TARGET_PLATFORM });
  console.log(`Verified desktop installer outputs: ${files.join(", ")}`);
}
