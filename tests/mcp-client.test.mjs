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



function bareMcpChild(onRequest) {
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
    for (const line of chunk.split("\n").filter(Boolean)) onRequest(JSON.parse(line), child);
  });
  return child;
}

test("propagates JSON-RPC tool errors to the caller", async () => {
  const child = bareMcpChild((request, child) => {
    if (request.id === undefined) return;
    if (request.method === "initialize") {
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
        protocolVersion: "2024-11-05", capabilities: { tools: {} },
        serverInfo: { name: "fake-httprunner", version: "test" }
      } }) + "\n");
    } else if (request.method === "tools/list") {
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {
        tools: [{ name: "tap_xy", inputSchema: { type: "object", properties: {} } }]
      } }) + "\n");
    } else if (request.method === "tools/call") {
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: {
        code: -32602, message: "invalid tool arguments"
      } }) + "\n");
    }
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000, toolTimeoutMs: 1000
  });
  await client.start();
  await assert.rejects(() => client.callTool({ name: "tap_xy", arguments: {} }), /invalid tool arguments/);
  await client.stop();
  assert.equal(client.pending.size, 0);
});

test("rejects pending MCP initialization when the child process exits unexpectedly", async () => {
  const child = bareMcpChild((request, child) => {
    if (request.method === "initialize") setImmediate(() => child.emit("close", 17, null));
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000
  });
  await assert.rejects(() => client.start(), /process exited \(code=17/);
  assert.equal(client.pending.size, 0);
  assert.equal(client.status.running, false);
});

test("cleans pending MCP requests after a request timeout", async () => {
  const child = bareMcpChild(() => {});
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 30
  });
  await assert.rejects(() => client.start(), /timed out: initialize/);
  assert.equal(client.pending.size, 0);
  assert.equal(client.status.running, false);
});

test("discovers tools across multiple pages and sends the returned cursor", async () => {
  const requestedCursors = [];
  const child = bareMcpChild((request, child) => {
    if (request.id === undefined) return;
    let result = {};
    if (request.method === "initialize") result = {
      protocolVersion: "2024-11-05", capabilities: { tools: {} },
      serverInfo: { name: "paged-server", version: "test" }
    };
    if (request.method === "tools/list") {
      requestedCursors.push(request.params.cursor ?? null);
      result = request.params.cursor
        ? { tools: [{ name: "second_page_tool", inputSchema: { type: "object", properties: {} } }] }
        : { tools: [{ name: "first_page_tool", inputSchema: { type: "object", properties: {} } }], nextCursor: "page-2" };
    }
    child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000
  });
  const initialized = await client.start();
  assert.deepEqual(requestedCursors, [null, "page-2"]);
  assert.deepEqual(initialized.tools.map(tool => tool.name), ["first_page_tool", "second_page_tool"]);
  await client.stop();
});

test("sends MCP cancellation notification when a tool call times out", async () => {
  const notifications = [];
  const child = bareMcpChild((request, child) => {
    if (request.id === undefined) {
      notifications.push(request);
      return;
    }
    let result = {};
    if (request.method === "initialize") result = {
      protocolVersion: "2024-11-05", capabilities: { tools: {} },
      serverInfo: { name: "slow-server", version: "test" }
    };
    if (request.method === "tools/list") result = {
      tools: [{ name: "slow_tool", inputSchema: { type: "object", properties: {} } }]
    };
    if (request.method === "tools/call") return;
    child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000, toolTimeoutMs: 30
  });
  await client.start();
  await assert.rejects(() => client.callTool({ name: "slow_tool", arguments: {} }), /timed out: tools\/call/);
  assert.equal(client.pending.size, 0);
  const cancelled = notifications.filter(notification => notification.method === "notifications/cancelled");
  assert.ok(cancelled.length >= 1, "tool-call timeout must emit a cancellation notification");
  assert.ok(cancelled.every(notification => notification.params.requestId === 3), "cancellation must target the timed-out request");
  await client.stop();
});


test("validates nested object const and enum values independent of key order", () => {
  const expected = { nested: { first: 1, second: [true, { value: "ok" }] } };
  const reordered = { nested: { second: [true, { value: "ok" }], first: 1 } };
  const tools = [
    { name: "constant_object", inputSchema: { type: "object", properties: { payload: { const: expected } }, required: ["payload"] } },
    { name: "enum_object", inputSchema: { type: "object", properties: { payload: { enum: [expected] } }, required: ["payload"] } }
  ];
  assert.deepEqual(validateMcpToolCall({ name: "constant_object", arguments: { payload: reordered } }, tools).arguments.payload, reordered);
  assert.deepEqual(validateMcpToolCall({ name: "enum_object", arguments: { payload: reordered } }, tools).arguments.payload, reordered);
  assert.throws(() => validateMcpToolCall({
    name: "constant_object", arguments: { payload: { nested: { first: 2, second: [true, { value: "ok" }] } } }
  }, tools), /declared constant/);
});


test("validates nested object const and enum values independent of key order", () => {
  const expected = { nested: { first: 1, second: [true, { value: "ok" }] } };
  const reordered = { nested: { second: [true, { value: "ok" }], first: 1 } };
  const tools = [
    { name: "constant_object", inputSchema: { type: "object", properties: { payload: { const: expected } }, required: ["payload"] } },
    { name: "enum_object", inputSchema: { type: "object", properties: { payload: { enum: [expected] } }, required: ["payload"] } }
  ];
  assert.deepEqual(validateMcpToolCall({ name: "constant_object", arguments: { payload: reordered } }, tools).arguments.payload, reordered);
  assert.deepEqual(validateMcpToolCall({ name: "enum_object", arguments: { payload: reordered } }, tools).arguments.payload, reordered);
  assert.throws(() => validateMcpToolCall({
    name: "constant_object", arguments: { payload: { nested: { first: 2, second: [true, { value: "ok" }] } } }
  }, tools), /declared constant/);
});

test("rejects malformed MCP inputSchema definitions during discovery", async () => {
  const invalidSchemas = [
    { type: "object", properties: { optional: { type: "string", pattern: "^safe" } } },
    { type: "object", properties: { optional: { type: "string", minLength: -1 } } },
    { type: "object", properties: [] },
    { type: "object", required: ["name", "name"] },
    { type: "object", items: { type: "not-a-json-schema-type" } },
    { type: "object", additionalProperties: "yes" }
  ];
  for (const inputSchema of invalidSchemas) {
    const child = bareMcpChild((request, child) => {
      if (request.id === undefined) return;
      let result = {};
      if (request.method === "initialize") result = {
        protocolVersion: "2024-11-05", capabilities: { tools: {} },
        serverInfo: { name: "malformed-schema-server", version: "test" }
      };
      if (request.method === "tools/list") result = { tools: [{ name: "bad_schema", inputSchema }] };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
    });
    const client = new McpStdioClient({
      executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
      requestTimeoutMs: 1000
    });
    await assert.rejects(() => client.start(), /inputSchema|unsupported/);
    assert.equal(client.status.running, false);
  }
});

test("rejects MCP tools without an inputSchema instead of silently substituting an empty schema", async () => {
  const child = bareMcpChild((request, child) => {
    if (request.id === undefined) return;
    let result = {};
    if (request.method === "initialize") result = {
      protocolVersion: "2024-11-05", capabilities: { tools: {} },
      serverInfo: { name: "missing-schema-server", version: "test" }
    };
    if (request.method === "tools/list") result = { tools: [{ name: "missing_schema" }] };
    child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
  });
  const client = new McpStdioClient({
    executable: "/bundled/hrp", cwd: "/workspace", spawnImpl: () => child,
    requestTimeoutMs: 1000
  });
  await assert.rejects(() => client.start(), /missing or invalid inputSchema/);
  assert.equal(client.status.running, false);
});
