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

test("DeepSeek Harness bundle actions delegate to the native manager and never auto-approve build scripts", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  assert.match(source, /window\.httprunnerAgent\.prompt\(instructions\[action\]\)/);
  assert.match(source, /action=install_bundle/);
  assert.match(source, /action=set_bundle/);
  assert.match(source, /action=remove_bundle/);
  assert.match(source, /action=set_plugin/);
  assert.match(source, /plugin_market/);
  assert.match(source, /action=list_indexes/);
  assert.match(source, /action=list_versions/);
  assert.match(source, /dshPluginMarketEnable/);
  assert.match(source, /dshPluginMarketDisable/);
  assert.match(source, /@deepseek-ai\/dsh-experimental-plugin-market-bundle/);
  assert.match(source, /plugin_market 是只读工具/);
  assert.match(source, /target:<该索引 URL>/);
  assert.match(source, /name:<该 Bundle 的精确 name>/);
  assert.match(source, /dshPluginRegistry/);
  assert.match(source, /registry=/);
  assert.match(source, /不要自动批准构建脚本/);
  assert.match(source, /install.target/);
  assert.match(source, /application 和 nextStep/);
});
