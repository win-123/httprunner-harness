import test from "node:test";
import assert from "node:assert/strict";
import { persistUixtRunHistory } from "./uixt-audit.mjs";

test("UIXT history persistence failures are surfaced as HTTP server errors", async () => {
  const storageError = new Error("disk is read-only");
  Object.freeze(storageError);
  let failureCallbackError;
  await assert.rejects(
    persistUixtRunHistory(
      async () => { throw storageError; },
      [],
      error => { failureCallbackError = error; },
    ),
    error => {
      assert.equal(error.message, "disk is read-only");
      assert.equal(error.statusCode, 500);
      assert.equal(error.runHistoryPersistenceFailure, true);
      assert.equal(error.cause, storageError);
      return true;
    },
  );
  assert.equal(failureCallbackError, storageError);
  assert.equal(Object.hasOwn(storageError, "statusCode"), false);
});

test("UIXT history persistence reports success when the snapshot is saved", async () => {
  const runs = [{ id: "uixt-run" }];
  let saved;
  const result = await persistUixtRunHistory(async snapshot => { saved = snapshot; }, runs);
  assert.deepEqual(saved, runs);
  assert.deepEqual(result, { persisted: true });
});
