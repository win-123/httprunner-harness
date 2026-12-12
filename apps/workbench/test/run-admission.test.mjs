import test from "node:test";
import assert from "node:assert/strict";
import { assertRunAdmission } from "../src/run-admission.mjs";

test("run admission allows a new run when no run is active", () => {
  assert.equal(assertRunAdmission(null), undefined);
});

test("run admission returns a conflict for an active run without mutating it", () => {
  assert.throws(
    () => assertRunAdmission("active-run-id"),
    error => error.code === "RUN_ALREADY_ACTIVE"
      && error.statusCode === 409
      && /already active/.test(error.message),
  );
});
