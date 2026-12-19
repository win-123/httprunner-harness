import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { access, readFile, rm, writeFile } from "node:fs/promises";

const upstreamRoot = path.resolve(process.env.HTTPRUNNER_SOURCE_DIR || "upstream/httprunner");
const testPath = path.join(upstreamRoot, "uixt", "harness_mcp_contract_test.go");
const source = String.raw`package uixt

import (
    "context"
    "errors"
    "sync"
    "testing"
    "time"

    "github.com/mark3labs/mcp-go/client"
    "github.com/mark3labs/mcp-go/mcp"
)

type harnessRecordingMCPClient struct {
    client.MCPClient
    mu sync.Mutex
    request mcp.CallToolRequest
    callErr error
    result *mcp.CallToolResult
    waitForContext bool
    closed bool
}

func (c *harnessRecordingMCPClient) CallTool(ctx context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
    c.mu.Lock()
    c.request = request
    closed := c.closed
    waitForContext := c.waitForContext
    callErr := c.callErr
    result := c.result
    c.mu.Unlock()

    if closed {
        return nil, errors.New("client is closed")
    }
    if waitForContext {
        <-ctx.Done()
        return nil, ctx.Err()
    }
    if callErr != nil {
        return nil, callErr
    }
    return result, nil
}

func (c *harnessRecordingMCPClient) Close() error {
    c.mu.Lock()
    defer c.mu.Unlock()
    c.closed = true
    return nil
}

func TestHarnessXTDriverCallMCPToolSuccessAndArguments(t *testing.T) {
    fake := &harnessRecordingMCPClient{result: &mcp.CallToolResult{}}
    driver := &XTDriver{}
    driver.SetMCPClients(map[string]client.MCPClient{"fixture": fake})

    args := map[string]any{"message": "hello", "count": 3}
    got, err := driver.CallMCPTool(context.Background(), "fixture", "fixture_echo", args)
    if err != nil { t.Fatalf("CallMCPTool returned error: %v", err) }
    if got != fake.result { t.Fatal("CallMCPTool did not return the MCP result") }
    if fake.request.Params.Name != "fixture_echo" { t.Fatalf("tool name = %q", fake.request.Params.Name) }
    arguments, ok := fake.request.Params.Arguments.(map[string]any)
    if !ok { t.Fatalf("arguments have unexpected type %T: %#v", fake.request.Params.Arguments, fake.request.Params.Arguments) }
    if arguments["message"] != "hello" || arguments["count"] != 3 {
        t.Fatalf("arguments were not passed through: %#v", arguments)
    }
}

func TestHarnessXTDriverCallMCPToolMissingServer(t *testing.T) {
    driver := &XTDriver{}
    _, err := driver.CallMCPTool(context.Background(), "missing", "echo", nil)
    if err == nil || err.Error() != "MCP server missing not found" {
        t.Fatalf("expected missing-server error, got %v", err)
    }
}

func TestHarnessXTDriverCallMCPToolTransportError(t *testing.T) {
    fake := &harnessRecordingMCPClient{callErr: errors.New("transport unavailable")}
    driver := &XTDriver{}
    driver.SetMCPClients(map[string]client.MCPClient{"fixture": fake})
    _, err := driver.CallMCPTool(context.Background(), "fixture", "echo", nil)
    if err == nil || !errors.Is(err, fake.callErr) {
        t.Fatalf("expected wrapped transport error, got %v", err)
    }
}

func TestHarnessXTDriverCallMCPToolMCPBusinessError(t *testing.T) {
    fake := &harnessRecordingMCPClient{result: &mcp.CallToolResult{IsError: true}}
    driver := &XTDriver{}
    driver.SetMCPClients(map[string]client.MCPClient{"fixture": fake})
    _, err := driver.CallMCPTool(context.Background(), "fixture", "echo", nil)
    if err == nil || err.Error() != "call MCP tool echo failed" {
        t.Fatalf("expected MCP business error, got %v", err)
    }
}

func TestHarnessXTDriverCallMCPToolContextTimeout(t *testing.T) {
    fake := &harnessRecordingMCPClient{waitForContext: true}
    driver := &XTDriver{}
    driver.SetMCPClients(map[string]client.MCPClient{"fixture": fake})
    ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
    defer cancel()
    _, err := driver.CallMCPTool(ctx, "fixture", "echo", nil)
    if !errors.Is(err, context.DeadlineExceeded) {
        t.Fatalf("expected context deadline exceeded, got %v", err)
    }
}

func TestHarnessXTDriverCallMCPToolClosedClient(t *testing.T) {
    fake := &harnessRecordingMCPClient{result: &mcp.CallToolResult{}}
    if err := fake.Close(); err != nil { t.Fatal(err) }
    driver := &XTDriver{}
    driver.SetMCPClients(map[string]client.MCPClient{"fixture": fake})
    _, err := driver.CallMCPTool(context.Background(), "fixture", "echo", nil)
    if err == nil || err.Error() != "call MCP tool failed: client is closed" {
        t.Fatalf("expected closed-client error, got %v", err)
    }
}
`;

await access(path.join(upstreamRoot, "go.mod"));
let original;
try {
  original = await readFile(testPath, "utf8");
  throw new Error(`Refusing to overwrite existing upstream test: ${testPath}`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
try {
  await writeFile(testPath, source, { flag: "wx" });
  const result = spawnSync("go", ["test", "./uixt", "-run", "^TestHarnessXTDriverCallMCPTool", "-count=1"], {
    cwd: upstreamRoot, encoding: "utf8", env: process.env,
  });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status || 1;
  else console.log("HttpRunner XTDriver external MCP call contract: 6 tests passed.");
} finally {
  await rm(testPath, { force: true });
}
