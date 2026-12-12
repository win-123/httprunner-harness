import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HttpRunnerEngineService } from "../src/index.mjs";

function createChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.killed = false;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = signal => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  return child;
}

test("runs concurrent HttpRunner commands with isolated cwd, output and cancellation", async () => {
  const children = [createChild(101), createChild(202)];
  const invocations = [];
  const runtimeManager = {
    spawnHrp: async (args, options) => {
      invocations.push({ args, options });
      return children[invocations.length - 1];
    },
  };
  const engine = new HttpRunnerEngineService({ runtimeManager, defaultTimeoutMs: 5000 });
  const firstController = new AbortController();
  const firstOutput = [];
  const secondOutput = [];

  const first = engine.executeCommand("run", ["suite-a.yaml"], {
    cwd: "/workspace/project-a",
    signal: firstController.signal,
    onOutput: event => firstOutput.push(event),
  });
  const second = engine.executeCommand("run", ["suite-b.yaml"], {
    cwd: "/workspace/project-b",
    onOutput: event => secondOutput.push(event),
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(invocations.map(item => item.args), [
    ["run", "suite-a.yaml"],
    ["run", "suite-b.yaml"],
  ]);
  assert.deepEqual(invocations.map(item => item.options.cwd), [
    "/workspace/project-a",
    "/workspace/project-b",
  ]);

  firstController.abort();
  assert.deepEqual(await first, {
    status: "cancelled",
    exitCode: null,
    signal: "SIGTERM",
  });
  assert.equal(children[0].killed, true);
  assert.equal(children[1].killed, false, "cancelling one run must not terminate another run");

  children[1].stdout.write("project-b completed\n");
  children[1].stderr.write("project-b warning\n");
  children[1].exitCode = 0;
  children[1].emit("close", 0, null);

  assert.deepEqual(await second, {
    status: "succeeded",
    exitCode: 0,
    signal: null,
  });
  assert.deepEqual(firstOutput, []);
  assert.deepEqual(secondOutput, [
    { stream: "stdout", text: "project-b completed\n" },
    { stream: "stderr", text: "project-b warning\n" },
  ]);
  assert.equal(children[1].killed, false);
});
