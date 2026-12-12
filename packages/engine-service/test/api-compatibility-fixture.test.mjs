import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService } from "../src/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(HERE, "../../../tests/compatibility/api-extract-reuse.yaml");

test("API compatibility fixture covers request, extraction, variable reuse and assertions", async () => {
  const source = await readFile(fixture, "utf8");
  for (const required of [
    "base_url: http://127.0.0.1:18080",
    "method: GET",
    "url: /resources/42",
    "extract:",
    "extracted_id: body.id",
    "url: /resources/$extracted_id",
    'eq: ["status_code", 200]',
    'eq: ["body.id", "42"]',
  ]) assert.ok(source.includes(required), `fixture is missing ${required}`);
  assert.equal((source.match(/  - name:/g) || []).length, 2, "fixture must contain two sequential steps");
});

test("managed engine forwards API fixture execution and preserves output and exit status", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 321;
  let invocation;
  const engine = new HttpRunnerEngineService({
    runtimeManager: {
      spawnHrp: async (args, options) => {
        invocation = { args, options };
        queueMicrotask(() => {
          child.stdout.end("2 teststeps completed\n");
          child.stderr.end();
          child.emit("close", 0, null);
        });
        return child;
      },
    },
  });
  const output = [];
  const result = await engine.executeCommand("run", [fixture], {
    cwd: path.dirname(fixture),
    onOutput: event => output.push(event),
  });
  assert.deepEqual(invocation.args, ["run", fixture]);
  assert.equal(invocation.options.cwd, path.dirname(fixture));
  assert.deepEqual(result, { status: "succeeded", exitCode: 0, signal: null });
  assert.deepEqual(output, [{ stream: "stdout", text: "2 teststeps completed\n" }]);
});
