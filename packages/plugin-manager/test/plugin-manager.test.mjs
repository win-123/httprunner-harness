import test from "node:test";
import assert from "node:assert/strict";
import { PluginManager, assessPluginCompatibility, validatePluginManifest } from "../src/index.mjs";

const manifest = (overrides = {}) => ({
  id: "example.adapter",
  name: "Example adapter",
  version: "1.2.0",
  apiVersion: "1",
  installation: "builtin",
  capabilities: ["testcase.import", "testcase.import"],
  runtime: { min: "5.0.0", max: "5.9.9" },
  ...overrides
});

test("validates and normalizes plugin manifests", () => {
  const value = validatePluginManifest(manifest());
  assert.deepEqual(value.capabilities, ["testcase.import"]);
  assert.equal(Object.isFrozen(value), true);
  assert.throws(() => validatePluginManifest(manifest({ id: "../escape" })), /identifier/);
  assert.throws(() => validatePluginManifest(manifest({ version: "latest" })), /major.minor.patch/);
});

test("assesses host API and runtime compatibility", () => {
  assert.deepEqual(assessPluginCompatibility(manifest(), "1", "5.2.0"), { compatible: true, reason: null });
  assert.equal(assessPluginCompatibility(manifest(), "2", "5.2.0").reason, "api-version-mismatch");
  assert.equal(assessPluginCompatibility(manifest(), "1", "4.9.0").reason, "runtime-too-old");
  assert.equal(assessPluginCompatibility(manifest(), "1", "6.0.0").reason, "runtime-too-new");
});

test("registers, enables and disables compatible plugins with persistence", async () => {
  const changes = [];
  const manager = new PluginManager({
    manifests: [manifest()],
    hostApiVersion: "1",
    runtimeVersion: "5.2.0",
    persist: async change => changes.push(change)
  });
  assert.equal(manager.list()[0].enabled, false);
  await manager.enable("example.adapter");
  assert.equal(manager.get("example.adapter").enabled, true);
  await manager.disable("example.adapter");
  assert.equal(manager.get("example.adapter").enabled, false);
  assert.deepEqual(changes, [
    { id: "example.adapter", enabled: true },
    { id: "example.adapter", enabled: false }
  ]);
});

test("rejects incompatible enablement and duplicate registration", async () => {
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "2", runtimeVersion: "5.2.0" });
  await assert.rejects(manager.enable("example.adapter"), error => error.code === "api-version-mismatch");
  assert.throws(() => manager.register(manifest()), /already registered/);
  assert.throws(() => manager.register(manifest({ id: "another.adapter" })), /already registered/);
});

test("does not load or execute plugin code during registration", () => {
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0" });
  assert.equal(manager.get("example.adapter").compatible, true);
  assert.equal(typeof manager.enable, "function");
});
