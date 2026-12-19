import assert from "node:assert/strict";
import test from "node:test";
import { registerAgentIpcHandlers } from "./agent-ipc.mjs";

function setup({ trusted = true, supervisor = null, approvalBroker = null } = {}) {
  const handlers = new Map();
  registerAgentIpcHandlers({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    getSupervisor: () => supervisor,
    getApprovalBroker: () => approvalBroker,
    isTrustedSender: () => trusted,
  });
  return handlers;
}

test("exposes only status and prompt operations to a trusted renderer", async () => {
  const calls = [];
  const supervisor = {
    getStatus: () => ({ state: "ready", pid: 42 }),
    prompt: async (input, sessionId) => { calls.push({ input, sessionId }); return { text: "ok" }; },
  };
  const handlers = setup({ supervisor });
  const event = { sender: {} };
  assert.deepEqual(await handlers.get("httprunner-agent:status")(event), { state: "ready", pid: 42 });
  assert.deepEqual(await handlers.get("httprunner-agent:prompt")(event, { input: "hello", sessionId: "s1" }), { text: "ok" });
  assert.deepEqual(calls, [{ input: "hello", sessionId: "s1" }]);
});

test("rejects untrusted renderers before exposing status or invoking prompts", async () => {
  let called = false;
  const handlers = setup({ trusted: false, supervisor: { getStatus: () => ({ state: "ready" }), prompt: async () => { called = true; } } });
  const event = { sender: {} };
  await assert.rejects(handlers.get("httprunner-agent:status")(event), { code: "AGENT_IPC_FORBIDDEN" });
  await assert.rejects(handlers.get("httprunner-agent:prompt")(event, { input: "hello" }), { code: "AGENT_IPC_FORBIDDEN" });
  assert.equal(called, false);
});

test("rejects oversized, empty, malformed, or unavailable Agent prompts", async () => {
  const ready = setup({ supervisor: { getStatus: () => ({ state: "ready" }), prompt: async () => ({}) } });
  const event = { sender: {} };
  const prompt = ready.get("httprunner-agent:prompt");
  for (const payload of [null, {}, { input: " " }, { input: "x".repeat(32 * 1024 + 1) }, { input: "hello", sessionId: 4 }]) {
    await assert.rejects(prompt(event, payload), { code: "AGENT_IPC_INVALID_INPUT" });
  }
  const idle = setup();
  await assert.rejects(idle.get("httprunner-agent:prompt")(event, { input: "hello" }), { code: "AGENT_NOT_READY" });
  assert.deepEqual(await idle.get("httprunner-agent:status")(event), { state: "idle", pid: null });
});

test("authorizes one-time approval responses and rejects malformed or stale decisions", async () => {
  const calls = [];
  const broker = { respond: (id, outcome) => { calls.push({ id, outcome }); return id === "pending"; } };
  const handlers = setup({ approvalBroker: broker });
  const event = { sender: {} };
  assert.equal(await handlers.get("httprunner-agent:approval:respond")(event, { id: "pending", outcome: "allowed-once" }), true);
  assert.equal(await handlers.get("httprunner-agent:approval:respond")(event, { id: "stale", outcome: "rejected" }), false);
  await assert.rejects(handlers.get("httprunner-agent:approval:respond")(event, { id: "pending", outcome: "allow-all" }), { code: "AGENT_APPROVAL_INVALID" });
  assert.deepEqual(calls, [{ id: "pending", outcome: "allowed-once" }, { id: "stale", outcome: "rejected" }]);
});

test("untrusted renderers cannot answer tool approval requests", async () => {
  const handlers = setup({ trusted: false, approvalBroker: { respond: () => { throw new Error("must not run"); } } });
  await assert.rejects(handlers.get("httprunner-agent:approval:respond")({ sender: {} }, { id: "x", outcome: "rejected" }), { code: "AGENT_IPC_FORBIDDEN" });
});
