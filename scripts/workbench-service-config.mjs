import os from "node:os";
import path from "node:path";

export function validateServiceConfig({ nodeMajor = Number(process.versions.node.split(".")[0]), port = 4317 } = {}) {
  if (!Number.isInteger(nodeMajor) || nodeMajor < 20) throw new Error("Node.js 20 or newer is required.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("HTTPRUNNER_HARNESS_PORT must be an integer from 1 to 65535.");
  return { nodeMajor, port };
}

export function getServicePaths({ platform = process.platform, env = process.env, home = os.homedir(), root = process.cwd() } = {}) {
  const dataRoot = env.HTTPRUNNER_HARNESS_DATA_DIR
    ? path.resolve(env.HTTPRUNNER_HARNESS_DATA_DIR)
    : platform === "win32"
      ? path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "HttpRunner Harness")
      : platform === "darwin"
        ? path.join(home, "Library", "Application Support", "HttpRunner Harness")
        : path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "httprunner-harness");
  const port = Number(env.HTTPRUNNER_HARNESS_PORT || 4317);
  return {
    root: path.resolve(root),
    workspace: path.resolve(env.HTTPRUNNER_HARNESS_WORKSPACE || root),
    dataRoot,
    pidFile: path.join(dataRoot, "workbench.pid"),
    logFile: path.join(dataRoot, "workbench.log"),
    serverFile: path.resolve(root, "apps/workbench/src/server.mjs"),
    port,
    url: "http://127.0.0.1:" + port,
  };
}
