import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService } from "../src/index.mjs";

test("decodes split UTF-8 characters intact on stdout and stderr", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  const engine = new HttpRunnerEngineService({
    runtimeManager: { spawnHrp: async () => child },
  });
  const output = [];
  const streamsEnded = Promise.all([once(child.stdout, "end"), once(child.stderr, "end")]);
  const execution = engine.execute(["run", "case.yaml"], {
    onOutput: event => output.push(event),
  });
  await new Promise(resolve => setImmediate(resolve));

  const stdout = Buffer.from("用例通过 😀\n", "utf8");
  const stderr = Buffer.from("警告：编码正常\n", "utf8");
  child.stdout.write(stdout.subarray(0, 2));
  child.stdout.write(stdout.subarray(2, 6));
  child.stdout.end(stdout.subarray(6));
  child.stderr.write(stderr.subarray(0, 4));
  child.stderr.end(stderr.subarray(4));
  await streamsEnded;
  child.emit("close", 0, null);

  assert.deepEqual(await execution, {
    status: "succeeded",
    exitCode: 0,
    signal: null,
  });
  assert.equal(output.filter(event => event.stream === "stdout").map(event => event.text).join(""), "用例通过 😀\n");
  assert.equal(output.filter(event => event.stream === "stderr").map(event => event.text).join(""), "警告：编码正常\n");
});
