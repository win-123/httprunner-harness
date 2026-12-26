import test from "node:test";
import assert from "node:assert/strict";
import { serializeBundledHttpRunnerMetadata } from "./bundled-runtime-metadata.mjs";

test("serializes bundled HttpRunner metadata as valid JSON with a real trailing newline", () => {
  const metadata = {
    product: "httprunner-harness",
    engine: "HttpRunner",
    version: "5.0.0",
    sourceCommit: "a".repeat(40),
    target: "darwin-x64",
    sha256: "b".repeat(64),
  };
  const serialized = serializeBundledHttpRunnerMetadata(metadata);
  assert.equal(serialized.endsWith("\n"), true);
  assert.equal(serialized.endsWith("\\n"), false);
  assert.deepEqual(JSON.parse(serialized), metadata);
});

test("rejects non-object bundled metadata", () => {
  assert.throws(() => serializeBundledHttpRunnerMetadata(null), /must be an object/);
  assert.throws(() => serializeBundledHttpRunnerMetadata([]), /must be an object/);
});
