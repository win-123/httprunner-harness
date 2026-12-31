import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { McpStdioClient, bindMcpShutdown, validateMcpToolCall } from "../apps/workbench/src/mcp-client.mjs";
import { requiresMcpConfirmation, validateMcpConfirmation } from "../apps/workbench/src/server.mjs";

function fakeSpawn({ invalidOutput = false } = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = signal => {
    setImmediate(() => child.emit("close", 0, signal || "SIGTERM"));
    return true;
  };
  child.stdin.setEncoding("utf8");
  child.stdin.on("data", chunk => {
    for (const line of chunk.split("\n").filter(Boolean)) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      if (invalidOutput && request.method === "initialize") {
        child.stdout.write("this is not json\n");
        continue;
      }
      let result = {};
      if (request.method === "initialize") result = {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-httprunner", version: "test" }
      };
      if (request.method === "tools/list") result = {
        tools: [{ name: "list_available_devices", description: "List connected devices", inputSchema: { type: "object", properties: {} } }]
      };
      if (request.method === "tools/call") result = {
        content: [{ type: "text", text: JSON.stringify({ success: true, platform: request.params.arguments.platform }) }],
        isError: false
      };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  return child;
}

test("validates MCP calls against dynamically discovered tools and bounded JSON arguments", () => {
  const tools = [{ name: "tap_xy" }];
  assert.deepEqual(validateMcpToolCall({ name: "tap_xy", arguments: { x: 0.2, y: 0.4 } }, tools), {
    name: "tap_xy", arguments: { x: 0.2, y: 0.4 }
  });
  assert.throws(() => validateMcpToolCall({ name: "not_discovered", arguments: {} }, tools), /not in the discovered/);
  assert.throws(() => validateMcpToolCall({ name: "tap_xy", arguments: [] }, tools), /JSON object/);
  assert.throws(() => validateMcpToolCall({ name: "tap_xy", arguments: { data: "x".repeat(1024 * 1024) } }, tools), /exceed 1 MiB/);
});

test("starts stdio MCP server, initializes, discovers tools and invokes a tool", async () => {
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => fakeSpawn(),
    requestTimeoutMs: 1000, toolTimeoutMs: 1000
  });
  const initialized = await client.start();
  assert.equal(initialized.serverInfo.name, "fake-httprunner");
  assert.equal(initialized.tools.length, 1);
  assert.equal(initialized.tools[0].name, "list_available_devices");
  const result = await client.callTool({ name: "list_available_devices", arguments: { platform: "android" } });
  assert.equal(result.content[0].type, "text");
  assert.match(result.content[0].text, /android/);
  assert.equal(client.status.running, true);
  await client.stop();
  assert.equal(client.status.running, false);
});

test("rejects invalid JSON-RPC stdout instead of treating it as logs", async () => {
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace",
    spawnImpl: () => fakeSpawn({ invalidOutput: true }),
    requestTimeoutMs: 100
  });
  await assert.rejects(() => client.start(), /invalid JSON-RPC/);
});


test("requires explicit confirmation for destructive MCP tools", () => {
  for (const name of ["app_install", "app_uninstall", "app_clear", "app_terminate"]) {
    assert.equal(requiresMcpConfirmation(name), true);
    assert.throws(() => validateMcpConfirmation(name, false), /requires explicit user confirmation/);
    assert.throws(() => validateMcpConfirmation(name, undefined), /requires explicit user confirmation/);
    assert.equal(validateMcpConfirmation(name, true), true);
  }
  for (const name of ["list_available_devices", "screenshot", "tap_xy"]) {
    assert.equal(requiresMcpConfirmation(name), false);
    assert.equal(validateMcpConfirmation(name, false), true);
  }
});


test("stops MCP child exactly once when the Workbench server closes", async () => {
  const server = new EventEmitter();
  let stopCount = 0;
  const cleanup = bindMcpShutdown(server, async () => { stopCount += 1; });
  server.emit("close");
  await cleanup();
  await cleanup();
  assert.equal(stopCount, 1);
});

test("shares an in-flight MCP shutdown across concurrent callers", async () => {
  const server = new EventEmitter();
  let stopCount = 0;
  let release;
  const cleanup = bindMcpShutdown(server, async () => {
    stopCount += 1;
    await new Promise(resolve => { release = resolve; });
  });
  const first = cleanup();
  const second = cleanup();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopCount, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(stopCount, 1);
});


test("rejects a repeated tools/list pagination cursor instead of looping forever", async () => {
  const child = fakeSpawn();
  child.stdin.removeAllListeners("data");
  child.stdin.on("data", chunk => {
    for (const line of chunk.split("\n").filter(Boolean)) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result = {};
      if (request.method === "initialize") result = {
        protocolVersion: "2024-11-05", capabilities: { tools: {} },
        serverInfo: { name: "fake-httprunner", version: "test" }
      };
      if (request.method === "tools/list") result = { tools: [], nextCursor: "repeat-me" };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000
  });
  await assert.rejects(() => client.start(), /repeated.*pagination cursor/);
  assert.equal(client.status.running, false);
});

test("validates MCP arguments against the discovered JSON Schema subset", () => {
  const tools = [{
    name: "create_case",
    inputSchema: {
      type: "object",
      required: ["name", "steps"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 2, maxLength: 40 },
        enabled: { type: "boolean" },
        retries: { type: "integer", minimum: 0, maximum: 5 },
        steps: {
          type: "array", minItems: 1,
          items: {
            type: "object", required: ["method"],
            properties: { method: { type: "string", enum: ["GET", "POST"] } }
          }
        }
      }
    }
  }];
  const valid = {
    name: "smoke", enabled: true, retries: 2,
    steps: [{ method: "GET" }, { method: "POST" }]
  };
  assert.deepEqual(validateMcpToolCall({ name: "create_case", arguments: valid }, tools), {
    name: "create_case", arguments: valid
  });
  assert.throws(() => validateMcpToolCall({
    name: "create_case", arguments: { ...valid, unexpected: true }
  }, tools), /additional property is not allowed/);
  assert.throws(() => validateMcpToolCall({
    name: "create_case", arguments: { ...valid, retries: 9 }
  }, tools), /must be at most 5/);
  assert.throws(() => validateMcpToolCall({
    name: "create_case", arguments: { ...valid, steps: [{ method: "DELETE" }] }
  }, tools), /enum values/);
  assert.throws(() => validateMcpToolCall({
    name: "create_case", arguments: { ...valid, name: "x" }
  }, tools), /at least 2 characters/);
  assert.throws(() => validateMcpToolCall({
    name: "create_case", arguments: { enabled: true, steps: valid.steps }
  }, tools), /missing required property "name"/);
});

test("fails closed for unsupported MCP schema validation keywords", () => {
  const tools = [{
    name: "patterned",
    inputSchema: { type: "object", properties: { token: { type: "string", pattern: "^safe" } } }
  }];
  assert.throws(() => validateMcpToolCall({
    name: "patterned", arguments: { token: "safe-value" }
  }, tools), /unsupported inputSchema keyword: pattern/);
});

