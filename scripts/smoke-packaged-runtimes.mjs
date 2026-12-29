import path from "node:path";
import { spawn } from "node:child_process";
import { verifyPackagedRuntimes } from "./verify-packaged-runtimes.mjs";

const targetPlatform = process.env.DESKTOP_TARGET_PLATFORM;
const specs = {
  "windows-x64": { node: ["x64"], python: ["x64"], httprunner: ["x64"] },
  "windows-arm64": { node: ["arm64"], python: ["x64"], httprunner: ["x64"] },
  "macos-universal": { node: ["x64", "arm64"], python: ["x64", "arm64"], httprunner: ["x64", "arm64"] },
};
const spec = specs[targetPlatform];
if (!spec) throw new Error("DESKTOP_TARGET_PLATFORM must identify a supported packaged desktop target.");

function run(executable, args, { cwd, label, timeoutMs = 30_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${label} did not start successfully within ${timeoutMs}ms.`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", error => {
      clearTimeout(timer);
      reject(new Error(`${label} could not be started: ${error.message}`));
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`${label} exited with code ${code}. stdout: ${stdout.trim()} stderr: ${stderr.trim()}`));
        return;
      }
      const output = `${stdout}${stderr}`.trim();
      if (!output) {
        reject(new Error(`${label} started but returned no version output.`));
        return;
      }
      resolve(output);
    });
  });
}

const { resourcesDirectory } = await verifyPackagedRuntimes();
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
if (!isWindows && !isMac) throw new Error(`Packaged runtime smoke checks are unsupported on ${process.platform}.`);

const executable = name => isWindows ? `${name}.exe` : name;
const commands = [
  ...spec.node.map(arch => ({
    label: `Node.js ${arch}`,
    arch,
    file: path.join(resourcesDirectory, "managed-node", arch, executable("node")),
    args: ["--version"],
  })),
  ...spec.python.map(arch => ({
    label: `CPython ${arch}`,
    arch,
    file: path.join(resourcesDirectory, "managed-python", arch, "python", isWindows ? "python.exe" : "bin/python3"),
    args: ["--version"],
  })),
  ...spec.httprunner.map(arch => ({
    label: `HttpRunner ${arch}`,
    arch,
    file: path.join(resourcesDirectory, "managed-httprunner", arch, executable("hrp")),
    args: ["-v"],
  })),
];

let checked = 0;
for (const command of commands) {
  let launchExecutable = command.file;
  let launchArgs = command.args;
  if (isMac && command.arch !== process.arch) {
    if (process.arch !== "arm64" || command.arch !== "x64") {
      console.log(`Skipped ${command.label}: this macOS runner cannot execute that architecture.`);
      continue;
    }
    launchExecutable = "/usr/bin/arch";
    launchArgs = ["-x86_64", command.file, ...command.args];
  } else if (isWindows && command.arch !== process.arch) {
    console.log(`Skipped ${command.label}: this Windows packaging host is ${process.arch}; native target launch is checked on its matching runner.`);
    continue;
  }

  const output = await run(launchExecutable, launchArgs, {
    cwd: resourcesDirectory,
    label: command.label,
  });
  console.log(`Started ${command.label}: ${output.split(String.fromCharCode(10))[0]}`);
  checked++;
}

if (checked === 0) throw new Error("No packaged runtime executable could be smoke-tested on this host.");
console.log(`Successfully launched ${checked} packaged runtime executables for ${targetPlatform}.`);
