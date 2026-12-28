import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { createHarnessApprovalRequestHandler } from "../../../packages/engine-service/src/harness-approval-broker.mjs";

function toolResultPayload(request) {
  const blocks = (request.messages ?? []).flatMap(message => message.content ?? []);
  const result = blocks.findLast(block => block.type === "tool_result");
  assert.ok(result, "model request must contain the native tool result");
  const text = Array.isArray(result.content)
    ? result.content.map(item => item.text ?? "").join("")
    : result.content;
  assert.equal(typeof text, "string");
  return JSON.parse(text);
}

function messagesResponse(content, stopReason) {
  const events = [
    { type: "message_start", message: { id: "plugin-manager-runtime-test", model: "deepseek-v4-pro", usage: { input_tokens: 3, output_tokens: 0 } } },
    {
      type: "content_block_start",
      index: 0,
      content_block: content.type === "text" ? { type: "text", text: "" } : content
    }
  ];
  if (content.type === "text") {
    events.push({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: content.text }
    });
  }
  events.push(
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } },
    { type: "message_stop" }
  );
  return events.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join("");
}

test("real DSH SDK profile exposes plugin_manager and executes separately approved read-only inventories", async t => {
  const root = await mkdtemp(join(tmpdir(), "httprunner-dsh-plugin-manager-"));
  const requests = [];
  const approvals = [];
  let fixtureError;
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      try {
        const current = JSON.parse(body);
        requests.push(current);
        const previousPluginPage = requests.length === 2 ? toolResultPayload(current) : undefined;
        const action = requests.length <= 2 ? "list_plugins"
          : requests.length === 3 ? "list_bundles" : undefined;
        const offset = requests.length === 2 ? previousPluginPage.nextOffset : 0;
        if (requests.length === 2) assert.equal(typeof offset, "number", "first plugin page must return nextOffset");
        const call = action === undefined
          ? { type: "text", text: "native-plugin-manager-list-complete" }
          : {
            type: "tool_use",
            id: "plugin-manager-" + action + "-" + requests.length,
            name: "plugin_manager",
            input: { action, offset, limit: 1 }
          };
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(messagesResponse(call, action === undefined ? "end_turn" : "tool_use"));
      } catch (error) {
        fixtureError = error;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: String(error) }));
      }
    });
  });
  t.after(async () => {
    await new Promise(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DSH_")));
  Object.assign(env, {
    DSH_PERMISSION_MODE: "workspace-write",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_AGENTS_HOME: join(root, "agents"),
    DSH_PRIMARY_RUNTIME: "",
    DEEPSEEK_API_KEY: "keyless-plugin-manager-test",
    DEEPSEEK_BASE_URL: "http://127.0.0.1:" + address.port,
    NODE_OPTIONS: "",
    NODE_PATH: ""
  });
  const harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome: join(root, "dsh-home"),
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });
  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return { outcome: "allowed-once" };
      }
    }));
    await harness.start();
    const result = await harness.run("Read the native plugin and bundle inventories.");
    assert.ok(result && typeof result === "object", "DSH run must resolve with a result object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, 4);
    const advertised = requests[0].tools.map(tool => tool.name);
    assert.ok(advertised.includes("plugin_manager"), "SDK profile must advertise native plugin_manager");
    assert.equal(approvals.length, 3, "each native plugin_manager call must request its own approval");
    for (const approval of approvals) {
      assert.equal(approval.toolName, "plugin_manager");
      assert.equal(approval.risk, "control");
    }
    const firstPluginPage = toolResultPayload(requests[1]);
    const secondPluginPage = toolResultPayload(requests[2]);
    const firstBundlePage = toolResultPayload(requests[3]);
    assert.equal(firstPluginPage.entries.length, 1);
    assert.ok(firstPluginPage.total > 1);
    assert.equal(firstPluginPage.nextOffset, 1);
    assert.equal(secondPluginPage.entries.length, 1);
    assert.equal(secondPluginPage.nextOffset, secondPluginPage.total > 2 ? 2 : null);
    assert.ok(Array.isArray(firstBundlePage.entries));
    assert.equal(typeof firstBundlePage.total, "number");
    assert.equal(firstBundlePage.nextOffset, firstBundlePage.total > 1 ? 1 : null);
  } finally {
    await harness.close();
  }
});
