import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, server, lifecycle, routes] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/src/server.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/src/service-lifecycle.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/src/runtime-http-routes.mjs", root), "utf8"),
]);

test("workbench polls controller-backed runtime status and renders initialization errors", () => {
  assert.match(html, /fetch\("\/api\/runtime\/status"\)/);
  assert.match(html, /function renderRuntime\(state\)/);
  assert.match(html, /state\.message/);
  assert.match(html, /runtimeRetry/);
  assert.match(server, /handleRuntimeHttpRoute\(req\.method, url\.pathname\)/);
  assert.match(routes, /pathname === "\/api\/runtime\/status"[\s\S]{0,180}controller\.getSnapshot\(\)/);
});

test("runtime recovery UI submits service retry and renders the returned runtime snapshot", () => {
  assert.match(html, /fetch\("\/api\/services\/retry",\{method:"POST"\}\)/);
  assert.match(html, /renderRuntime\(result\.status\.runtime\|\|result\.status\)/);
  assert.match(routes, /pathname === "\/api\/services\/retry"[\s\S]{0,160}getApplicationServiceLifecycle\(\)\.retry\(\)/);
});

test("runtime retry endpoint preserves accepted and conflict response details", () => {
  assert.match(routes, /pathname === "\/api\/runtime\/retry"[\s\S]{0,240}result\.statusCode/);
  assert.match(routes, /result\.accepted/);
  assert.match(routes, /result\.error/);
});

test("application lifecycle waits for runtime initialization before starting MCP", () => {
  assert.match(lifecycle, /Promise\.resolve\(runtimePromise\)\.then\(async \(\) =>/);
  assert.match(lifecycle, /runtime\.phase !== "ready"/);
  assert.match(lifecycle, /runtimeController\.retry\(\)/);
  assert.match(lifecycle, /return mcpService\.start\(\)/);
});


test("first-run guide follows live workspace, testcase scan, runtime and execution history", () => {
  assert.match(html, /guideWorkspacePath=typeof data\.workspace/);
  assert.match(html, /guideScanState="scanning"/);
  assert.match(html, /guideScanState="ready";guideScanCount=scan\.files\.length/);
  assert.match(html, /guideScanState="error";guideScanCount=0/);
  assert.match(html, /guideRuntimePhase=data\.hrp\?\.phase/);
  assert.match(html, /guideLastRun=\(data\.runs\|\|\[\]\)\.find/);
  assert.match(html, /function updateWorkflowGuide\(\)/);
  assert.match(html, /没有检测到关联报告/);
});


test("workflow guide scopes run and report completion to the active project", () => {
  assert.match(html, /previousWorkspace=guideWorkspacePath/);
  assert.match(html, /guideLastRun=null;guideExecutionState="idle"/);
  assert.match(html, /isInsideWorkspace\(run\.testcase\?\.path\)/);
  assert.match(html, /some\(report=>isInsideWorkspace\(report\.path\)\)/);
  assert.match(html, /else \{guideExecutionState="idle";guideExecutionMessage="";\}/);
});
