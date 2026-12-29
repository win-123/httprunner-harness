/**
 * Resolve the architecture-specific runtime payloads bundled with the desktop app.
 * Windows ARM64 currently runs the x64 HttpRunner and CPython builds through
 * the OS emulation layer; Node.js itself remains native ARM64.
 */
export function resolveBundledRuntimeLayout(platform = process.platform, arch = process.arch) {
  if (!["win32", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) {
    throw new Error(`Unsupported bundled runtime target: ${platform}-${arch}.`);
  }
  const emulatedX64 = platform === "win32" && arch === "arm64";
  return {
    nodeArch: arch,
    pythonArch: emulatedX64 ? "x64" : arch,
    pythonTarget: `${platform}-${emulatedX64 ? "x64" : arch}`,
    pythonWheelhouseTarget: `${platform}-${arch}`,
    httpRunnerArch: emulatedX64 ? "x64" : arch,
    httpRunnerTarget: `${platform}-${emulatedX64 ? "x64" : arch}`,
  };
}
