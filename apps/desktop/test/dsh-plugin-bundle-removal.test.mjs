import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  createDshPluginBundleRemover,
  runDshPluginRemove,
  validateDshBundlePackageName,
} from "../src/dsh-plugin-bundle-removal.mjs";

function fakeChild({ code = 0, stdout = "removed", stderr = "" } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  queueMicrotask(() => {
    if (stdout) child.stdout.write(stdout);
    if (stderr) child.stderr.write(stderr);
    child.emit("close", code, null);
  });
  return child;
}

test("DSH bundle target accepts exact scoped and unscoped package names only", () => {
  assert.equal(validateDshBundlePackageName("@scope/dsh-plugin"), true);
  assert.equal(validateDshBundlePackageName("dsh-plugin"), true);
  assert.equal(validateDshBundlePackageName("@Scope/Plugin"), false);
  for (const value of ["", " dsh-plugin", "dsh-plugin ", "dsh-plugin@1.2.3", "https://example.com/x", "../x", "@scope/", "@scope/a/b"]) {
    assert.equal(validateDshBundlePackageName(value), false, value);
  }
});

test("official DSH CLI removal uses fixed argv, managed Node, DSH_HOME and no shell", async () => {
  let invocation;
  const result = await runDshPluginRemove({
    nodeExecutable: "/managed/node",
    cliEntrypoint: "/app/node_modules/@deepseek-ai/dsh/lib/bin.js",
    target: "@scope/plugin",
    workspace: "/workspace",
    dshHome: "/profile-home",
    env: { PATH: "/managed/pnpm-bin" },
    spawnImpl: (executable, args, options) => {
      invocation = { executable, args, options };
      return fakeChild({ code: 0, stdout: "removed bundle" });
    },
  });
  assert.equal(invocation.executable, "/managed/node");
  assert.deepEqual(invocation.args, [
    "/app/node_modules/@deepseek-ai/dsh/lib/bin.js", "plugin", "--profile", "sdk", "remove", "@scope/plugin",
  ]);
  assert.equal(invocation.options.cwd, "/workspace");
  assert.equal(invocation.options.env.DSH_HOME, "/profile-home");
  assert.equal(invocation.options.env.PATH, "/managed/pnpm-bin");
  assert.equal(invocation.options.shell, false);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "removed bundle");
});

test("controlled removal closes the live SDK profile before CLI and restarts it afterwards", async () => {
  const events = [];
  let current = {
    getStatus: () => ({ state: "ready" }),
    close: async () => { events.push("close"); },
  };
  const config = { workspace: "/workspace", dshHome: "/dsh-home" };
  const remover = createDshPluginBundleRemover({
    getSupervisor: () => current,
    setSupervisor: value => { current = value; events.push(value ? "set-supervisor" : "clear-supervisor"); },
    getStartConfig: () => config,
    createSupervisor: () => ({
      getStatus: () => ({ state: "ready" }),
      start: async received => { assert.equal(received, config); events.push("start"); return { state: "ready" }; },
    }),
    runRemove: async target => { events.push("remove:" + target); return { exitCode: 0, stdout: "ok", stderr: "" }; },
  });
  const result = await remover.remove("@scope/plugin");
  assert.deepEqual(events, ["close", "clear-supervisor", "remove:@scope/plugin", "set-supervisor", "start"]);
  assert.equal(result.application, "removed-awaiting-verification");
  assert.equal(current.getStatus().state, "ready");
});

test("failed CLI removal still restarts the SDK profile and reports failure", async () => {
  let current = { getStatus: () => ({ state: "ready" }), close: async () => {} };
  let restarted = false;
  const remover = createDshPluginBundleRemover({
    getSupervisor: () => current,
    setSupervisor: value => { current = value; },
    getStartConfig: () => ({ workspace: "/workspace", dshHome: "/dsh-home" }),
    createSupervisor: () => ({ start: async () => { restarted = true; return { state: "ready" }; } }),
    runRemove: async () => ({ exitCode: 1, stdout: "", stderr: "pnpm failed" }),
  });
  const result = await remover.remove("plugin-name");
  assert.equal(restarted, true);
  assert.equal(result.application, "failed");
  assert.equal(result.command.exitCode, 1);
});

test("profile shutdown failure prevents CLI removal and preserves the active supervisor", async () => {
  const current = {
    getStatus: () => ({ state: "ready" }),
    close: async () => { throw new Error("profile shutdown failed"); }
  };
  let cliCalls = 0;
  let replacements = 0;
  const remover = createDshPluginBundleRemover({
    getSupervisor: () => current,
    setSupervisor: () => { replacements++; },
    getStartConfig: () => ({ workspace: "/workspace", dshHome: "/dsh-home" }),
    createSupervisor: () => { throw new Error("must not restart after failed close"); },
    runRemove: async () => { cliCalls++; return { exitCode: 0 }; }
  });
  await assert.rejects(remover.remove("plugin-name"), /profile shutdown failed/);
  assert.equal(cliCalls, 0);
  assert.equal(replacements, 0);
});

test("successful CLI removal is not reported as complete when SDK profile restart fails", async () => {
  let current = { getStatus: () => ({ state: "ready" }), close: async () => {} };
  const remover = createDshPluginBundleRemover({
    getSupervisor: () => current,
    setSupervisor: value => { current = value; },
    getStartConfig: () => ({ workspace: "/workspace", dshHome: "/dsh-home" }),
    createSupervisor: () => ({ start: async () => { throw new Error("profile restart failed"); } }),
    runRemove: async () => ({ exitCode: 0, stdout: "removed", stderr: "" })
  });
  const result = await remover.remove("plugin-name");
  assert.equal(result.application, "failed");
  assert.equal(result.command.exitCode, 0);
  assert.equal(result.restart.state, "error");
  assert.match(result.restart.message, /profile restart failed/);
  assert.equal(current, null);
});

test("invalid target and concurrent removals are rejected before running CLI", async () => {
  let running = false;
  let release;
  let calls = 0;
  const current = { getStatus: () => ({ state: "ready" }), close: async () => {} };
  const remover = createDshPluginBundleRemover({
    getSupervisor: () => current,
    setSupervisor: () => {},
    getStartConfig: () => ({ workspace: "/workspace", dshHome: "/dsh-home" }),
    createSupervisor: () => ({ start: async () => ({ state: "ready" }) }),
    runRemove: async () => {
      calls++;
      running = true;
      await new Promise(resolve => { release = resolve; });
      running = false;
      return { exitCode: 0 };
    },
  });
  await assert.rejects(remover.remove("plugin@latest"), /exact npm package name/);
  const first = remover.remove("plugin-name");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(running, true);
  await assert.rejects(remover.remove("other-plugin"), /already in progress/);
  release();
  await first;
  assert.equal(calls, 1);
});
