import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { createProjectPythonEnvironmentAccessors } from "./project-python-environment-accessors.mjs";

test("read-only project environment operations do not initialize managed Python", async () => {
  let initialized = 0;
  const created = [];
  const accessors = createProjectPythonEnvironmentAccessors({
    appDataDir: path.join(os.tmpdir(), "httprunner-python-provider"),
    wheelhouseDir: path.join(os.tmpdir(), "httprunner-python-wheelhouse"),
    getPythonRuntimeManager: () => ({
      initialize: async () => {
        initialized += 1;
        return { executable: "/managed/python" };
      },
    }),
    createManager: options => {
      const manager = {
        ...options,
        resolve: async () => null,
        list: async () => ({ environments: [], currentSha256: null }),
        cleanup: async () => ({ removed: [], retained: [] }),
      };
      created.push(manager);
      return manager;
    },
  });

  const readManager = accessors.getWithoutPythonBootstrap();
  assert.equal(await readManager.resolve("/workspace"), null);
  assert.deepEqual(await readManager.list("/workspace"), { environments: [], currentSha256: null });
  assert.deepEqual(await readManager.cleanup("/workspace"), { removed: [], retained: [] });
  assert.equal(initialized, 0);
  assert.equal(created.length, 1);
  assert.equal(created[0].wheelhouseDir, path.join(os.tmpdir(), "httprunner-python-wheelhouse"));
  assert.match(created[0].pythonExecutable, /runtime[\\/]python-runtime[\\/]3\.11\.18/);
});

test("Python-dependent operations initialize bundled Python once and share its manager", async () => {
  let initialized = 0;
  const created = [];
  const accessors = createProjectPythonEnvironmentAccessors({
    appDataDir: "C:\\Temp\\httprunner-python-provider",
    platform: "win32",
    getPythonRuntimeManager: () => ({
      initialize: async () => {
        initialized += 1;
        return { executable: "C:\\managed\\python.exe" };
      },
    }),
    createManager: options => {
      const manager = { ...options, install: async () => ({ installed: true }) };
      created.push(manager);
      return manager;
    },
  });

  const manager = await accessors.getForPythonExecution();
  assert.equal(initialized, 1);
  assert.equal(manager.pythonExecutable, "C:\\managed\\python.exe");
  assert.deepEqual(await manager.install(), { installed: true });
  assert.equal(await accessors.getForPythonExecution(), manager);
  assert.equal(accessors.getWithoutPythonBootstrap(), manager);
  assert.equal(initialized, 1);
  assert.equal(created.length, 1);
});


test("builds a Windows deferred interpreter path without initializing Python", () => {
  let initialized = 0;
  let options;
  const accessors = createProjectPythonEnvironmentAccessors({
    appDataDir: "C:\\Temp\\HttpRunner Harness",
    platform: "win32",
    getPythonRuntimeManager: () => ({
      initialize: async () => {
        initialized += 1;
        return { executable: "C:\\managed\\python.exe" };
      },
    }),
    createManager: value => {
      options = value;
      return value;
    },
  });

  const manager = accessors.getWithoutPythonBootstrap();
  assert.equal(manager.pythonExecutable, "C:\\Temp\\HttpRunner Harness\\runtime\\python-runtime\\3.11.18\\python\\python.exe");
  assert.equal(initialized, 0);
  assert.equal(options.platform, "win32");
});


test("deduplicates concurrent managed Python initialization requests", async () => {
  let initialized = 0;
  let created = 0;
  let releaseInitialization;
  const initializationGate = new Promise(resolve => { releaseInitialization = resolve; });
  const accessors = createProjectPythonEnvironmentAccessors({
    appDataDir: path.join(os.tmpdir(), "httprunner-python-concurrent"),
    getPythonRuntimeManager: () => ({
      initialize: async () => {
        initialized += 1;
        await initializationGate;
        return { executable: "/managed/python" };
      },
    }),
    createManager: options => {
      created += 1;
      return { ...options };
    },
  });

  const first = accessors.getForPythonExecution();
  const second = accessors.getForPythonExecution();
  await Promise.resolve();
  assert.equal(initialized, 1);
  releaseInitialization();
  const [firstManager, secondManager] = await Promise.all([first, second]);
  assert.equal(firstManager, secondManager);
  assert.equal(created, 1);
  assert.equal(await accessors.getForPythonExecution(), firstManager);
  assert.equal(initialized, 1);
});
