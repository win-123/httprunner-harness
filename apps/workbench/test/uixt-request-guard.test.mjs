import test from "node:test";
import assert from "node:assert/strict";
import { createUixtRequestGuard } from "../src/uixt-request-guard.mjs";

test("claims a request once and rejects concurrent or later duplicates", () => {
  const guard = createUixtRequestGuard();
  assert.equal(guard.claim("request-0001"), true);
  assert.equal(guard.claim("request-0001"), false);
  assert.equal(guard.has("request-0001"), true);
});

test("bounds retained request identifiers without allowing immediate duplicates", () => {
  const guard = createUixtRequestGuard({ maxEntries: 2 });
  guard.claim("request-0001");
  guard.claim("request-0002");
  assert.equal(guard.claim("request-0003"), true);
  assert.equal(guard.size, 2);
  assert.equal(guard.has("request-0001"), false);
  assert.equal(guard.has("request-0003"), true);
});

test("rejects malformed request identifiers", () => {
  const guard = createUixtRequestGuard();
  assert.throws(() => guard.claim("short"), /requestId/);
  assert.throws(() => guard.claim("x".repeat(129)), /requestId/);
});
