import assert from "node:assert/strict";
import path from "node:path";
import { chmod } from "node:fs/promises";
import { McpStdioClient } from "../apps/workbench/src/mcp-client.mjs";

const executable = process.argv[2];
if (!executable) throw new Error("Usage: node scripts/smoke-mcp-stdio.mjs <bundled-hrp-path>");

// GitHub Actions artifact transport does not preserve POSIX executable bits.
await chmod(path.resolve(executable), 0o755);

const client = new McpStdioClient({
  executable: path.resolve(executable),
  cwd: process.cwd(),
  requestTimeoutMs: 15000,
  toolTimeoutMs: 30000,
  onStderr: chunk => process.stderr.write(chunk)
});

try {
  const { serverInfo, tools } = await client.start();
  assert.ok(serverInfo?.name, "MCP server must report serverInfo.name");
  assert.ok(tools.length > 0, "MCP server must dynamically expose at least one tool");
  const names = new Set(tools.map(tool => tool.name));
  for (const required of ["list_available_devices", "tap_xy", "screenshot"]) {
    assert.ok(names.has(required), `Expected HttpRunner UIXT MCP tool: ${required}`);
  }
  assert.ok(tools.every(tool => tool.inputSchema && typeof tool.inputSchema === "object"));
  console.log(JSON.stringify({
    serverInfo,
    toolCount: tools.length,
    requiredTools: ["list_available_devices", "tap_xy", "screenshot"]
  }, null, 2));
} finally {
  await client.stop();
}
