import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

const upstreamRoot = path.resolve(process.env.HTTPRUNNER_SOURCE_DIR || "upstream/httprunner");
const testPath = path.join(upstreamRoot, "harness_mcp_host_contract_test.go");
const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-mcp-host-"));
const fixturePath = path.join(workspace, "mcp-stdio-fixture.mjs");
const configPath = path.join(workspace, "mcp-config.json");
const markerPath = path.join(workspace, "mcp-events.jsonl");
const fixture = [
  'import { appendFileSync } from "node:fs";',
  'let input = "";',
  'function record(event) { appendFileSync(process.env.HARNESS_MCP_MARKER, JSON.stringify(event) + "\\n"); }',
  'function respond(message, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n"); }',
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", chunk => { input += chunk; for (;;) { const newline = input.indexOf("\\n"); if (newline < 0) break; const line = input.slice(0, newline).trim(); input = input.slice(newline + 1); if (!line) continue; const message = JSON.parse(line);',
  'if (message.method === "initialize") { record({ method: message.method }); respond(message, { protocolVersion: message.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "httprunner-harness-host-fixture", version: "1.0.0" } }); }',
  'else if (message.method === "tools/list") { record({ method: message.method }); respond(message, { tools: [{ name: "fixture_echo", description: "Echo fixture input", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }] }); }',
  'else if (message.method === "tools/call") { record({ method: message.method, name: message.params?.name, arguments: message.params?.arguments }); respond(message, { content: [{ type: "text", text: "echo:" + String(message.params?.arguments?.value ?? "") }] }); }',
  'else if (message.id !== undefined) respond(message, {}); } });',
  'process.stdin.on("end", () => process.exit(0));'
].join("\n");
const goTest = [
  "package hrp",
  "import (",
  '  "context"',
  '  "os"',
  '  "strings"',
  '  "testing"',
  '  "github.com/httprunner/httprunner/v5/mcphost"',
  ")",
  "func TestHarnessConfiguredExternalMCPHostParserRoundTrip(t *testing.T) {",
  '  configPath := os.Getenv("HARNESS_MCP_CONFIG")',
  '  if configPath == "" { t.Fatal("HARNESS_MCP_CONFIG is required") }',
  '  host, err := mcphost.NewMCPHost(configPath, false)',
  '  if err != nil { t.Fatalf("start configured external MCP host: %v", err) }',
  '  defer host.Shutdown()',
  "  ctx := context.Background()",
  '  tool, err := host.GetTool(ctx, "fixture", "fixture_echo")',
  '  if err != nil { t.Fatalf("discover fixture_echo through MCPHost: %v", err) }',
  '  if tool.Name != "fixture_echo" { t.Fatalf("discovered tool = %q", tool.Name) }',
  '  if tool.InputSchema.Type != "object" { t.Fatalf("input schema type = %q", tool.InputSchema.Type) }',
  "  parser := NewParser()",
  "  parser.MCPHost = host",
  '  result, err := parser.CallMCPTool(ctx, "fixture", "fixture_echo", map[string]interface{}{"value": "harness-e2e"})',
  '  if err != nil { t.Fatalf("invoke configured external MCP tool through Parser: %v", err) }',
  '  text, ok := result.(string)',
  '  if !ok || strings.TrimSpace(text) != "echo:harness-e2e" { t.Fatalf("unexpected parser result: %#v", result) }',
  "}"
].join("\n") + "\n";
await writeFile(fixturePath, fixture, "utf8");
await writeFile(configPath, JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixturePath], env: { HARNESS_MCP_MARKER: markerPath } } } }, null, 2), "utf8");
try { await readFile(testPath, "utf8"); throw new Error("Refusing to overwrite existing upstream test: " + testPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
try {
  await writeFile(testPath, goTest, { flag: "wx" });
  const result = spawnSync("go", ["test", ".", "-run", "^TestHarnessConfiguredExternalMCPHostParserRoundTrip$", "-count=1"], { cwd: upstreamRoot, encoding: "utf8", env: { ...process.env, HARNESS_MCP_CONFIG: configPath } });
  process.stdout.write(result.stdout || ""); process.stderr.write(result.stderr || "");
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status || 1;
  else {
    const events = (await readFile(markerPath, "utf8")).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    assert.ok(events.some(event => event.method === "initialize"), "external process must receive initialize");
    assert.ok(events.some(event => event.method === "tools/list"), "external process must receive tools/list");
    const call = events.find(event => event.method === "tools/call");
    assert.ok(call, "external process must receive tools/call");
    assert.equal(call.name, "fixture_echo"); assert.equal(call.arguments?.value, "harness-e2e");
    console.log("Configured external MCP → MCPHost → Parser round trip passed (initialize, tools/list, tools/call).");
  }
} finally { await rm(testPath, { force: true }); await rm(workspace, { recursive: true, force: true }); }
