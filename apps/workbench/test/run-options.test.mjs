import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildHrpArgs, buildRetryRunInput } from "../src/server.mjs";

test("Workbench forwards every exposed upstream hrp run option", () => {
  assert.deepEqual(buildHrpArgs({
    testcase: "tests/api.yaml",
    logLevel: "WARNING",
    genHtmlReport: true,
    saveTests: true,
    continueOnFailure: true,
    httpStat: true,
    logRequestsOff: true,
    logPlugin: true,
    enableAutoPopupHandler: true,
    proxyUrl: "http://127.0.0.1:8080",
    caseTimeout: "12.5",
    mcpConfig: "config/mcp.json",
  }), [
    "run", "tests/api.yaml", "--log-json", "--log-level", "WARNING",
    "--gen-html-report", "--save-tests", "--continue-on-failure", "--http-stat",
    "--log-requests-off", "--log-plugin", "--enable-auto-popup-handler",
    "--proxy-url", "http://127.0.0.1:8080",
    "--case-timeout", "12.5",
    "--mcp-config", "config/mcp.json",
  ]);
});

test("Workbench rejects unsafe MCP paths, invalid proxy URLs and invalid timeouts", () => {
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", mcpConfig: "../outside.json" }), /项目目录内/);
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", mcpConfig: "config/mcp.yaml" }), /JSON 文件/);
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", proxyUrl: "file:///tmp/proxy" }), /HTTP\/HTTPS/);
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", caseTimeout: "0" }), /用例超时/);
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", caseTimeout: "86401" }), /用例超时/);
  assert.throws(() => buildHrpArgs({ testcase: "tests/api.yaml", logLevel: "VERBOSE" }), /日志级别/);
});

test("failed-run retry reconstructs all enabled flags and valued options", () => {
  const input = buildRetryRunInput({
    finishedAt: "2026-12-28T00:00:00.000Z",
    status: "failed",
    retryAttempt: 0,
    args: [
      "run", "tests/api.yaml", "--log-json", "--log-level", "ERROR", "--gen-html-report", "--save-tests",
      "--continue-on-failure", "--http-stat", "--log-requests-off", "--log-plugin",
      "--enable-auto-popup-handler", "--proxy-url", "http://127.0.0.1:8080",
      "--case-timeout", "12.5", "--mcp-config", "config/mcp.json",
    ],
  });
  assert.deepEqual(input, {
    testcase: "tests/api.yaml",
    logLevel: "ERROR",
    genHtmlReport: true, saveTests: true, continueOnFailure: true, httpStat: true,
    logRequestsOff: true, logPlugin: true, enableAutoPopupHandler: true,
    proxyUrl: "http://127.0.0.1:8080", caseTimeout: "12.5", mcpConfig: "config/mcp.json",
  });
  assert.deepEqual(buildHrpArgs(input), [
    "run", "tests/api.yaml", "--log-json", "--log-level", "ERROR",
    "--gen-html-report", "--save-tests", "--continue-on-failure", "--http-stat",
    "--log-requests-off", "--log-plugin", "--enable-auto-popup-handler",
    "--proxy-url", "http://127.0.0.1:8080",
    "--case-timeout", "12.5", "--mcp-config", "config/mcp.json",
  ]);
});

test("Workbench exposes the log-level selector and submits its selected value", async () => {
  const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../web/workbench.mjs", import.meta.url), "utf8");
  assert.ok(html.includes('<select id="logLevel">') && html.includes('<option value="ERROR">'));
  assert.ok(script.includes('logLevel:$("logLevel").value'));
});
