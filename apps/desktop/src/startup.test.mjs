import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { getListeningPort, waitForListening } from "./startup.mjs";

test("waits for a real workbench server to listen on an ephemeral loopback port", async t => {
  const server = http.createServer((_request, response) => response.end("ready"));
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  assert.equal(await waitForListening(server), server);
  const port = getListeningPort(server);
  assert.ok(port > 0);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ready");
});

test("returns immediately when the workbench server is already listening", async t => {
  const server = http.createServer();
  t.after(() => server.close());
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  assert.equal(await waitForListening(server), server);
  assert.ok(getListeningPort(server) > 0);
});

test("rejects startup when the workbench server emits an error and removes listeners", async () => {
  const server = new EventEmitter();
  server.listening = false;
  const pending = waitForListening(server);
  const failure = new Error("address already in use");
  server.emit("error", failure);
  await assert.rejects(pending, error => error === failure);
  assert.equal(server.listenerCount("error"), 0);
  assert.equal(server.listenerCount("listening"), 0);
});

test("rejects an unavailable or non-TCP listening address", () => {
  assert.throws(() => getListeningPort({ address: () => null }), /Could not determine/);
  assert.throws(() => getListeningPort({ address: () => "/tmp/workbench.sock" }), /Could not determine/);
});
