import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../");
const read = relative => readFile(path.join(root, relative), "utf8");

test("workbench exposes Boomer load testing through the application-managed HttpRunner runtime", async () => {
  const html = await read("apps/workbench/web/index.html");
  const module = await read("apps/workbench/web/workbench.mjs");
  const server = await read("apps/workbench/src/server.mjs");
  const engine = await read("packages/engine-service/src/index.mjs");
  const performance = await read("packages/performance-engine/src/index.mjs");
  const boomerPatch = await read("scripts/runtime/patches/boom.go");
  const patcher = await read("scripts/runtime/apply-upstream-patches.mjs");
  for (const id of ["boomerPanel", "boomSpawnCount", "boomSpawnRate", "boomRunTime", "boomMaxRps", "boomLoopCount", "boomRequestIncreaseRate", "boomPrometheusGateway", "boomStart", "boomStatus"]) {
    assert.ok(html.includes('id="' + id + '"'), id + " must be present in the performance panel");
  }
  for (const item of ['fetch("/api/performance/runs"', 'watch(active,"boom")', 'window.confirm("即将对所选用例发起真实性能测试']) {
    assert.ok(module.includes(item), item + " must be wired to the UI");
  }
  for (const item of ['url.pathname === "/api/performance/runs"', "await workspaceFile(body.testcase)", "buildBoomerArgs(", 'startCommand({ command: "boom", args, timeoutMs: (body.runTime ?? 60) * 1000 + 60_000 })', 'body.command === "boom"']) {
    assert.ok(server.includes(item), item + " must be wired to the managed API");
  }
  assert.ok(engine.includes('{ name: "boom", category: "performance", execution: "oneshot"'));
  assert.ok(engine.includes('"adb", "boom", "build"'));
  assert.ok(performance.includes('args = [testcase, "--auto-start"'));
  assert.ok(performance.includes("export function parseBoomerOutput(output)"));
  assert.ok(boomerPatch.includes("boomer.NewStandaloneBoomer"));
  assert.ok(boomerPatch.includes("hrp.NewRunner(nil).SetClientTransport"));
  assert.ok(boomerPatch.includes("HTTPRUNNER_BOOMER_METRICS"));
  assert.ok(patcher.includes("applyHttpRunnerBoomerCommandPatch(root)"));
  assert.ok(patcher.includes("cmd.RootCmd.AddCommand(cmd.CmdBoom)"));
  assert.ok(server.includes("run.performanceSummary = parseBoomerOutput(run.output)"));
  assert.ok(module.includes("if(run.performanceSummary)"));
});

test("Boomer history is cancellable and does not expose API-test retry semantics", async () => {
  const module = await read("apps/workbench/web/workbench.mjs");
  assert.ok(module.includes('fetch(`/api/runs/${active}/cancel`'));
  assert.ok(module.includes('run.args?.[0]==="run"'));
  assert.ok(module.includes('if(mode==="boom") $("boomStatus").textContent='));
});
