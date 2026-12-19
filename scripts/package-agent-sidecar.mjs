import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stage = path.join(root, "build", "agent-sidecar");
const sourcePackage = JSON.parse(readFileSync(path.join(root, "apps/agent-sidecar/package.json"), "utf8"));
const brokerSource = path.join(root, "packages/engine-service/src/harness-approval-broker.mjs");

rmSync(stage, { recursive: true, force: true });
mkdirSync(path.join(stage, "apps/agent-sidecar"), { recursive: true });
mkdirSync(path.join(stage, "packages/engine-service/src"), { recursive: true });

writeFileSync(path.join(stage, "package.json"), JSON.stringify({
  name: "@httprunner-harness/packaged-agent-runtime",
  version: sourcePackage.version,
  private: true,
  type: "module",
  engines: sourcePackage.engines,
  dependencies: sourcePackage.dependencies,
}, null, 2) + "\n");

cpSync(path.join(root, "apps/agent-sidecar/src"), path.join(stage, "apps/agent-sidecar/src"), { recursive: true });
cpSync(brokerSource, path.join(stage, "packages/engine-service/src/harness-approval-broker.mjs"));

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const install = spawnSync(npm, ["install", "--omit=dev", "--no-audit", "--no-fund", "--package-lock=true"], {
  cwd: stage,
  encoding: "utf8",
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (install.error) throw install.error;
if (install.status !== 0) throw new Error("Installing the isolated Agent sidecar production dependencies failed (exit " + install.status + ").");

const entrypoint = path.join(stage, "apps/agent-sidecar/src/main.mjs");
const sdkPackage = path.join(stage, "node_modules/@deepseek-ai/dsh-sdk-client/package.json");
JSON.parse(readFileSync(sdkPackage, "utf8"));
console.log("Prepared external Agent sidecar runtime:", entrypoint);
