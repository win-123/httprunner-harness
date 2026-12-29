import path from "node:path";
import { ProjectPythonEnvironmentManager } from "@httprunner-harness/runtime";

export function createProjectPythonEnvironmentAccessors({
  appDataDir,
  getPythonRuntimeManager,
  wheelhouseDir = null,
  platform = process.platform,
  createManager = options => new ProjectPythonEnvironmentManager(options),
} = {}) {
  const pathApi = platform === "win32" ? path.win32 : path;
  if (typeof appDataDir !== "string" || !pathApi.isAbsolute(appDataDir)) {
    throw new TypeError("An absolute application data directory is required.");
  }
  if (typeof getPythonRuntimeManager !== "function") {
    throw new TypeError("A managed Python runtime manager factory is required.");
  }

  let installedManager = null;
  let initialization = null;
  const create = pythonExecutable => createManager({ appDataDir, pythonExecutable, wheelhouseDir, platform });

  async function getForPythonExecution() {
    if (installedManager) return installedManager;
    if (!initialization) {
      initialization = (async () => {
        const python = await getPythonRuntimeManager().initialize();
        if (!python || typeof python.executable !== "string" || !pathApi.isAbsolute(python.executable)) {
          throw new Error("Managed Python initialization returned an invalid executable path.");
        }
        installedManager = create(python.executable);
        return installedManager;
      })().catch(error => {
        initialization = null;
        throw error;
      });
    }
    return initialization;
  }

  function getWithoutPythonBootstrap() {
    if (installedManager) return installedManager;
    // resolve/list/cleanup never launch Python. Give the manager a deterministic
    // absolute placeholder path so inspecting dependency status cannot trigger
    // a runtime download, extraction, venv creation, or pip invocation.
    const executableRelative = pathApi.join("python", ...(platform === "win32" ? ["python.exe"] : ["bin", "python3"]));
    const deferredExecutable = pathApi.join(
      appDataDir, "runtime", "python-runtime", "3.11.18", executableRelative,
    );
    return create(deferredExecutable);
  }

  return Object.freeze({ getForPythonExecution, getWithoutPythonBootstrap });
}
