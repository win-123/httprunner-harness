import assert from "node:assert/strict";
import test from "node:test";
import { listen } from "../../workbench/src/server.mjs";
import { getListeningPort, waitForListening } from "./startup.mjs";

test("desktop startup can serve the packaged workbench and engine capabilities over loopback", async t => {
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

  const capabilities = await fetch(`${origin}/api/capabilities`);
  assert.equal(capabilities.status, 200);
  const payload = await capabilities.json();
  assert.ok(Array.isArray(payload.commands));
  assert.ok(payload.commands.length > 0);
});
