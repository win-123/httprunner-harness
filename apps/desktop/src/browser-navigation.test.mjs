import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { normalizeBrowserAddress } = require("./browser-navigation.cjs");

test("bare hostnames default to HTTPS", () => {
  assert.equal(normalizeBrowserAddress("example.com"), "https://example.com/");
});

test("bare localhost addresses use HTTP for local development servers", () => {
  assert.equal(normalizeBrowserAddress("localhost:3000"), "http://localhost:3000/");
  assert.equal(normalizeBrowserAddress("127.0.0.1:8080/health"), "http://127.0.0.1:8080/health");
  assert.equal(normalizeBrowserAddress("example.com:8443/api"), "https://example.com:8443/api");
});

test("preserves explicit HTTP and HTTPS URLs", () => {
  assert.equal(normalizeBrowserAddress("http://127.0.0.1:8080/health"), "http://127.0.0.1:8080/health");
  assert.equal(normalizeBrowserAddress("https://example.com/path?q=1"), "https://example.com/path?q=1");
});

test("trims whitespace around addresses", () => {
  assert.equal(normalizeBrowserAddress("  example.com/docs  "), "https://example.com/docs");
});

test("rejects non-web protocols", () => {
  for (const value of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hello", "ftp://example.com"]) {
    assert.throws(() => normalizeBrowserAddress(value), /仅允许访问 HTTP\/HTTPS/);
  }
});

test("rejects empty and malformed addresses", () => {
  assert.throws(() => normalizeBrowserAddress(""), /请输入网址/);
  assert.throws(() => normalizeBrowserAddress("https://"), /有效的网址/);
  assert.throws(() => normalizeBrowserAddress(null), /必须是文本/);
});
