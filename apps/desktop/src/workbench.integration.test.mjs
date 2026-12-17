import assert from "node:assert/strict";
import test from "node:test";
import { listen, shutdown } from "../../workbench/src/server.mjs";
import { getListeningPort, waitForListening } from "./startup.mjs";

test("desktop startup can serve the packaged workbench and engine capabilities over loopback", async t => {
  const previousManifestUrl = process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL;
  process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL = "";
  const server = listen({ port: 0, host: "127.0.0.1" });
  t.after(async () => {
    if (server.listening) await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });

  await waitForListening(server);
  const origin = `http://127.0.0.1:${getListeningPort(server)}`;

  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") || "", /text\/html/);
  assert.match(await page.text(), /HttpRunner Harness/);

  const servicesResponse = await fetch(`${origin}/api/services/status`);
  assert.equal(servicesResponse.status, 200);
  const services = await servicesResponse.json();
  assert.equal(typeof services.state, "string");
  assert.ok(services.runtime && typeof services.runtime.phase === "string");
  assert.ok(services.mcp && typeof services.mcp.state === "string");

  const capabilities = await fetch(`${origin}/api/capabilities`);
  assert.equal(capabilities.status, 200);
  const payload = await capabilities.json();
  assert.ok(Array.isArray(payload.commands));
  assert.ok(payload.commands.length > 0);

  try {
    const initialRuntimeResponse = await fetch(`${origin}/api/runtime/status`);
    assert.equal(initialRuntimeResponse.status, 200);
    const initialRuntime = await initialRuntimeResponse.json();
    assert.equal(initialRuntime.managed, true);
    assert.ok(["checking", "manifest", "error"].includes(initialRuntime.phase));

    await new Promise(resolve => setImmediate(resolve));
    const failedRuntimeResponse = await fetch(`${origin}/api/runtime/status`);
    const failedRuntime = await failedRuntimeResponse.json();
    assert.equal(failedRuntime.managed, true);
    assert.equal(failedRuntime.phase, "error");
    assert.match(failedRuntime.message, /not linux|manifest URL is not configured/i);

    const failedServicesResponse = await fetch(`${origin}/api/services/status`);
    assert.equal(failedServicesResponse.status, 200);
    const failedServices = await failedServicesResponse.json();
    assert.equal(failedServices.state, "failed");
    assert.equal(failedServices.runtime.phase, "error");
    assert.equal(failedServices.mcp.state, "stopped");
    assert.match(failedServices.error, /not linux|manifest URL is not configured/i);
  } finally {
    if (previousManifestUrl === undefined) delete process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL;
    else process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL = previousManifestUrl;
  }

  const shutdownResult = await shutdown();
  assert.equal(shutdownResult.stopped, true);
  assert.equal(server.listening, false);
});
