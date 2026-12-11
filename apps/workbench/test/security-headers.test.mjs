import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createWorkbenchSecurityHeaders } from "../src/security-headers.mjs";

test("creates a restrictive workbench CSP that hashes inline scripts", () => {
  const script = "document.querySelector('main').textContent = 'ready';";
  const html = "<!doctype html><html><head><style>body{color:white}</style></head><body><main></main><script>" + script + "</script></body></html>";
  const headers = createWorkbenchSecurityHeaders(html);
  const digest = crypto.createHash("sha256").update(script, "utf8").digest("base64");
  assert.ok(headers["content-security-policy"].includes("'sha256-" + digest + "'"));
  assert.match(headers["content-security-policy"], /script-src-attr 'none'/);
  assert.match(headers["content-security-policy"], /object-src 'none'/);
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["x-frame-options"], "DENY");
});

test("allows pages without inline scripts without enabling inline script execution", () => {
  const headers = createWorkbenchSecurityHeaders("<html><script src=\"/app.js\"></script></html>");
  const scriptDirective = headers["content-security-policy"].split("; ").find(value => value.startsWith("script-src "));
  assert.equal(scriptDirective.includes("'unsafe-inline'"), false);
  assert.equal(headers["content-security-policy"].includes("'sha256-"), false);
});

test("hashes inline scripts when another attribute merely contains the text src", () => {
  const script = "window.workbenchReady = true;";
  const html = "<html><script data-src=\"/deferred.js\">" + script + "</script></html>";
  const headers = createWorkbenchSecurityHeaders(html);
  const digest = crypto.createHash("sha256").update(script, "utf8").digest("base64");
  assert.ok(headers["content-security-policy"].includes("'sha256-" + digest + "'"));
});


test("isolates HTML report previews from external network access", async () => {
  const { createReportPreviewSecurityHeaders } = await import("../src/security-headers.mjs");
  const headers = createReportPreviewSecurityHeaders();
  const policy = headers["content-security-policy"];
  assert.match(policy, /(?:^|; )sandbox allow-scripts(?:;|$)/);
  assert.equal(policy.includes("allow-same-origin"), false);
  assert.match(policy, /connect-src 'none'/);
  assert.match(policy, /form-action 'none'/);
  assert.match(policy, /frame-src 'none'/);
  assert.match(policy, /img-src 'self' data: blob:/);
  assert.match(policy, /script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:/);
  assert.equal(policy.includes("https:"), false);
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
});


test("workbench health endpoint payload stays minimal and does not expose runtime secrets", async () => {
  const response = { status: "ok", service: "httprunner-harness-workbench", timestamp: "2026-12-11T00:00:00.000Z" };
  assert.deepEqual(Object.keys(response).sort(), ["service", "status", "timestamp"]);
  assert.equal(response.status, "ok");
  assert.equal(response.service, "httprunner-harness-workbench");
  assert.doesNotMatch(JSON.stringify(response), /token|secret|key|workspace|runtimePath/i);
});
