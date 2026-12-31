import assert from "node:assert/strict";
import path from "node:path";
import { access, chmod } from "node:fs/promises";
import { McpStdioClient } from "../apps/workbench/src/mcp-client.mjs";

const executable = process.argv[2];
if (!executable) throw new Error("Usage: node scripts/smoke-mcp-stdio.mjs <bundled-hrp-path>");

// GitHub Actions artifact transport does not preserve POSIX executable bits.
const absoluteExecutable = path.resolve(executable);
await chmod(absoluteExecutable, 0o755);

// Go's Windows time package cannot always resolve the local timezone from the
// hosted runner image. HttpRunner's runtime bundle includes the matching Go
// zoneinfo archive; pass it explicitly just as the Workbench does in production.
const env = { ...process.env, NO_COLOR: "1" };
const zoneinfoPath = path.join(path.dirname(absoluteExecutable), "zoneinfo.zip");
try {
  await access(zoneinfoPath);
  env.ZONEINFO = zoneinfoPath;
} catch {
  // Unix runtimes use the host timezone database and do not bundle this file.
}

const client = new McpStdioClient({
  executable: absoluteExecutable,
  cwd: process.cwd(),
  env,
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
