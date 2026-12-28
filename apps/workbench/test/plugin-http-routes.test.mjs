import test from "node:test";
import assert from "node:assert/strict";
import { PluginManager } from "../../../packages/plugin-manager/src/index.mjs";
import { createPluginHttpRouteHandler } from "../src/plugin-http-routes.mjs";

const manifest = (id, required = false) => ({
  id, name: id, version: "1.0.0", apiVersion: "1", installation: "builtin",
  required, capabilities: ["testcase.import"]
});

test("lists installed plugin metadata and lifecycle state", async () => {
  const manager = new PluginManager({ manifests: [manifest("httprunner.core", true), manifest("keploy.converter")], hostApiVersion: "1", runtimeVersion: "1.0.0" });
  const route = createPluginHttpRouteHandler({ pluginManager: manager });
  const result = await route("GET", "/api/plugins");
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.plugins.length, 2);
  assert.equal(result.body.plugins.find(item => item.id === "httprunner.core").enabled, true);
});

test("enables and disables managed plugin metadata through API routes", async () => {
  const manager = new PluginManager({ manifests: [manifest("keploy.converter")], hostApiVersion: "1", runtimeVersion: "1.0.0" });
  const route = createPluginHttpRouteHandler({ pluginManager: manager });
  assert.equal((await route("POST", "/api/plugins/keploy.converter/enable")).body.plugin.enabled, true);
  assert.equal((await route("POST", "/api/plugins/keploy.converter/disable")).body.plugin.enabled, false);
});

test("returns explicit errors for unknown, required and unsupported routes", async () => {
  const manager = new PluginManager({ manifests: [manifest("httprunner.core", true)], hostApiVersion: "1", runtimeVersion: "1.0.0" });
  const route = createPluginHttpRouteHandler({ pluginManager: manager });
  assert.equal((await route("POST", "/api/plugins/not-found/enable")).statusCode, 404);
  assert.equal((await route("POST", "/api/plugins/httprunner.core/disable")).statusCode, 409);
  assert.equal(await route("DELETE", "/api/plugins/httprunner.core/disable"), null);
});
