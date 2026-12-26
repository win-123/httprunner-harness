import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function verifyPackagedDesktopLaunch(executablePath, timeoutMs = 60_000) {
  if (!executablePath) throw new Error("Usage: node scripts/verify-packaged-desktop-launch.mjs <packaged-app-executable>");
  const executable = path.resolve(executablePath);
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ["--smoke-test", "--no-sandbox", "--disable-gpu"], {
      env: { ...process.env, HTTPRUNNER_DESKTOP_SMOKE_TEST: "1" },
      stdio: "inherit",
    });
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`Packaged Electron smoke test exceeded ${timeoutMs}ms.`));
    }, timeoutMs);
    child.once("error", error => finish(new Error("Could not launch packaged Electron executable: " + error.message)));
    child.once("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`Packaged Electron smoke test exited with code ${code} (signal ${signal || "none"}).`));
    });
  });
  console.log("Verified packaged Electron launch and workbench renderer initialization.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await verifyPackagedDesktopLaunch(process.argv[2]);
}
