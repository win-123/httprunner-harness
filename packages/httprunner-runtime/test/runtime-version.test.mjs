import test from "node:test";
import assert from "node:assert/strict";
import { compareRuntimeVersions } from "../src/index.mjs";

test("orders stable releases above prereleases of the same version", () => {
  assert.ok(compareRuntimeVersions("5.1.0-rc.1", "5.1.0") < 0);
  assert.ok(compareRuntimeVersions("5.1.0-beta.2", "5.1.0-rc.1") < 0);
  assert.ok(compareRuntimeVersions("5.1.0-rc.2", "5.1.0-rc.1") > 0);
});

test("compares numeric identifiers numerically and ignores build metadata", () => {
  assert.ok(compareRuntimeVersions("5.10.0", "5.9.9") > 0);
  assert.ok(compareRuntimeVersions("5.1.0-rc.10", "5.1.0-rc.2") > 0);
  assert.equal(compareRuntimeVersions("5.1.0+build.2", "5.1.0+build.1"), 0);
});

test("accepts an optional v prefix", () => {
  assert.equal(compareRuntimeVersions("v5.1.0", "5.1.0"), 0);
});

test("uses case-sensitive ASCII ordering for non-numeric prerelease identifiers", () => {
  assert.ok(compareRuntimeVersions("5.1.0-Alpha", "5.1.0-alpha") < 0);
  assert.ok(compareRuntimeVersions("5.1.0-alpha", "5.1.0-alpha.1") < 0);
});
