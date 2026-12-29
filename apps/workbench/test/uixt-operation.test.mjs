import test from "node:test";
import assert from "node:assert/strict";
import { classifyUixtFailure, getUixtRecoveryHint } from "../src/uixt-operation.mjs";

test("classifies operation timeouts before generic MCP failures", () => {
  assert.equal(classifyUixtFailure(Object.assign(new Error("Request timed out"), { statusCode: 504 })), "timeout");
  assert.equal(classifyUixtFailure(Object.assign(new Error("deadline exceeded"), { code: "ETIMEDOUT" })), "timeout");
});

test("classifies explicit user cancellation", () => {
  assert.equal(classifyUixtFailure(Object.assign(new Error("cancelled"), { name: "AbortError" })), "user_cancelled");
  assert.equal(classifyUixtFailure(new Error("Operation stopped by user")), "user_cancelled");
});

test("classifies clear device disconnect signals without guessing from generic errors", () => {
  assert.equal(classifyUixtFailure(new Error("USB disconnected")), "device_disconnected");
  assert.equal(classifyUixtFailure(new Error("device is offline")), "device_disconnected");
  assert.equal(classifyUixtFailure(new Error("Unexpected response")), "unknown");
});

test("classifies MCP protocol failures", () => {
  assert.equal(classifyUixtFailure(new Error("JSON-RPC request failed")), "mcp_error");
  assert.equal(classifyUixtFailure(Object.assign(new Error("failed"), { code: "MCP_ERROR" })), "mcp_error");
});

test("provides a recovery hint for every failure category and a safe fallback", () => {
  for (const category of ["device_disconnected", "timeout", "mcp_error", "user_cancelled", "unknown"]) {
    assert.ok(getUixtRecoveryHint(category).length > 20);
  }
  assert.equal(getUixtRecoveryHint("unrecognized"), getUixtRecoveryHint("unknown"));
});


test("classifies terminal history persistence failures as uncertain outcomes", () => {
  const error = Object.assign(new Error("disk full"), { uixtHistoryPersistenceFailure: true });
  assert.equal(classifyUixtFailure(error), "history_persistence");
  assert.match(getUixtRecoveryHint("history_persistence"), /不要直接重放|是否重试/);
});
