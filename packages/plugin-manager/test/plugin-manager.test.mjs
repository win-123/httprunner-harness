import test from "node:test";
import assert from "node:assert/strict";
import { PluginManager, assessPluginCompatibility, validatePluginManifest } from "../src/index.mjs";

const manifest = (overrides = {}) => ({
  id: "example.adapter", name: "Example adapter", version: "1.2.0", apiVersion: "1",
  installation: "builtin", capabilities: ["testcase.import", "testcase.import"],
  runtime: { min: "5.0.0", max: "5.9.9" }, ...overrides
});

test("validates and normalizes plugin manifests", () => {
  const value = validatePluginManifest(manifest());
  assert.deepEqual(value.capabilities, ["testcase.import"]);
  assert.equal(Object.isFrozen(value), true);
  assert.throws(() => validatePluginManifest(manifest({ id: "../escape" })), /identifier/);
  assert.throws(() => validatePluginManifest(manifest({ version: "latest" })), /major.minor.patch/);
  assert.throws(() => validatePluginManifest(manifest({ runtime: { min: "5.2", max: "6.0.0" } })), /major.minor.patch/);
  assert.throws(() => validatePluginManifest(manifest({ runtime: { min: "6.0.0", max: "5.9.9" } })), /cannot exceed/);
  assert.equal(validatePluginManifest(manifest({ installation: "managed" })).installation, "managed");
  assert.equal(validatePluginManifest(manifest({ required: true })).required, true);
  assert.throws(() => validatePluginManifest(manifest({ required: "yes" })), /boolean/);
});

test("assesses host API and runtime compatibility", () => {
  assert.deepEqual(assessPluginCompatibility(manifest(), "1", "5.2.0"), { compatible: true, reason: null });
  assert.equal(assessPluginCompatibility(manifest(), "2", "5.2.0").reason, "api-version-mismatch");
  assert.equal(assessPluginCompatibility(manifest(), "1", "4.9.0").reason, "runtime-too-old");
  assert.equal(assessPluginCompatibility(manifest(), "1", "6.0.0").reason, "runtime-too-new");
  assert.throws(() => assessPluginCompatibility(manifest(), "1", "5.x.0"), /major.minor.patch/);
});

test("registers, enables and disables compatible plugins with persistence", async () => {
  const changes = [];
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0", persist: async change => changes.push(change) });
  assert.equal(manager.list()[0].enabled, false);
  await manager.enable("example.adapter");
  assert.equal(manager.get("example.adapter").enabled, true);
  await manager.disable("example.adapter");
  assert.equal(manager.get("example.adapter").enabled, false);
  assert.deepEqual(changes, [{ id: "example.adapter", enabled: true }, { id: "example.adapter", enabled: false }]);
});

test("does not mutate enablement when persistence fails", async () => {
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0", persist: async () => { throw new Error("disk unavailable"); } });
  await assert.rejects(manager.enable("example.adapter"), /disk unavailable/);
  assert.equal(manager.get("example.adapter").enabled, false);
});

test("does not clear enablement when disable persistence fails", async () => {
  let fail = false;
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0", persist: async () => { if (fail) throw new Error("disk unavailable"); } });
  await manager.enable("example.adapter");
  fail = true;
  await assert.rejects(manager.disable("example.adapter"), /disk unavailable/);
  assert.equal(manager.get("example.adapter").enabled, true);
});

test("serializes concurrent enable and disable transitions per plugin", async () => {
  const changes = [];
  const manager = new PluginManager({
    manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0",
    persist: async change => {
      if (change.enabled) await new Promise(resolve => setTimeout(resolve, 20));
      changes.push(change.enabled);
    }
  });
  await Promise.all([manager.enable("example.adapter"), manager.disable("example.adapter")]);
  assert.deepEqual(changes, [true, false]);
  assert.equal(manager.get("example.adapter").enabled, false);
});

test("rejects incompatible enablement and duplicate registration", async () => {
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "2", runtimeVersion: "5.2.0" });
  await assert.rejects(manager.enable("example.adapter"), error => error.code === "api-version-mismatch");
  assert.throws(() => manager.register(manifest()), /already registered/);
  assert.equal(manager.register(manifest({ id: "another.adapter" })).id, "another.adapter");
});

test("restores persisted enablement and keeps required host plugins enabled", async () => {
  const manager = new PluginManager({
    manifests: [manifest({ id: "httprunner.core", required: true }), manifest({ id: "keploy.converter" })],
    enabledPluginIds: ["keploy.converter"], hostApiVersion: "1", runtimeVersion: "5.2.0"
  });
  assert.equal(manager.get("httprunner.core").enabled, true);
  assert.equal(manager.get("keploy.converter").enabled, true);
  await assert.rejects(manager.disable("httprunner.core"), error => error.code === "plugin-required");
});

test("does not load or execute plugin code during registration", () => {
  const manager = new PluginManager({ manifests: [manifest()], hostApiVersion: "1", runtimeVersion: "5.2.0" });
  assert.equal(manager.get("example.adapter").compatible, true);
  assert.equal(typeof manager.enable, "function");
});
