import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("workbench exposes a plugin management tab backed by the local plugin API", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  assert.match(source, /id:"plugins",label:"插件管理"/);
  assert.match(source, /fetch\("\/api\/plugins"/);
  assert.match(source, /\/api\/plugins\/"\+encodeURIComponent\(plugin\.id\)\+"\/"\+action/);
  assert.match(source, /启停状态已接入本机持久化存储/);
});

test("required built-in capabilities are presented as non-toggleable", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  assert.match(source, /if\(!plugin\.required\)/);
  assert.match(source, /核心内置/);
});
