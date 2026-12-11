import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getServicePaths, validateServiceConfig } from "./workbench-service-config.mjs";

test("validates supported Node.js and workbench port values", () => {
  assert.deepEqual(validateServiceConfig({ nodeMajor: 20, port: 4317 }), { nodeMajor: 20, port: 4317 });
  assert.throws(() => validateServiceConfig({ nodeMajor: 18, port: 4317 }), /Node.js 20/);
  for (const port of [0, -1, 65536, 1.5, NaN]) assert.throws(() => validateServiceConfig({ nodeMajor: 20, port }), /PORT/);
});

test("uses platform-specific persistent data directories", () => {
  const linux = getServicePaths({ platform: "linux", env: { XDG_DATA_HOME: "/tmp/data" }, home: "/home/test", root: "/app" });
  assert.equal(linux.dataRoot, "/tmp/data/httprunner-harness");
  assert.equal(linux.pidFile, "/tmp/data/httprunner-harness/workbench.pid");
  const mac = getServicePaths({ platform: "darwin", env: {}, home: "/Users/test", root: "/app" });
  assert.equal(mac.dataRoot, "/Users/test/Library/Application Support/HttpRunner Harness");
  const win = getServicePaths({ platform: "win32", env: { APPDATA: "C:\\Users\\test\\AppData\\Roaming" }, home: "C:\\Users\\test", root: "C:\\app" });
  assert.equal(win.dataRoot, path.join("C:\\Users\\test\\AppData\\Roaming", "HttpRunner Harness"));
});

test("supports explicit workspace, data directory, and port overrides", () => {
  const paths = getServicePaths({ platform: "linux", env: { HTTPRUNNER_HARNESS_WORKSPACE: "/projects/demo", HTTPRUNNER_HARNESS_DATA_DIR: "/var/lib/httprunner", HTTPRUNNER_HARNESS_PORT: "4400" }, home: "/home/test", root: "/app" });
  assert.equal(paths.workspace, "/projects/demo");
  assert.equal(paths.dataRoot, "/var/lib/httprunner");
  assert.equal(paths.port, 4400);
  assert.equal(paths.url, "http://127.0.0.1:4400");
});

test("service command entrypoint has valid Node.js syntax", () => {
  const script = fileURLToPath(new URL("./workbench-service.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--check", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
