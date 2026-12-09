import test from "node:test";
import assert from "node:assert/strict";
import { getUixtToolFailure } from "../src/uixt-result.mjs";

test("recognizes MCP protocol errors", () => {
  assert.equal(getUixtToolFailure({ isError: true }), "UIXT MCP tool reported an error.");
});

test("recognizes structured unsuccessful UIXT payloads", () => {
  assert.equal(getUixtToolFailure({ structuredContent: { success: false, message: "device offline" } }), "device offline");
});

test("recognizes unsuccessful JSON text payloads", () => {
  assert.equal(getUixtToolFailure({ content: [{ type: "text", text: JSON.stringify({ success: false, message: "USB disconnected" }) }] }), "USB disconnected");
});

test("does not treat successful or non-JSON text as a failure", () => {
  assert.equal(getUixtToolFailure({ content: [{ type: "text", text: JSON.stringify({ success: true }) }] }), null);
  assert.equal(getUixtToolFailure({ content: [{ type: "text", text: "plain output" }] }), null);
});

test("uses a safe fallback when UIXT reports failure without a message", () => {
  assert.equal(getUixtToolFailure({ structuredContent: { success: false } }), "UIXT tool reported an unsuccessful result.");
});
