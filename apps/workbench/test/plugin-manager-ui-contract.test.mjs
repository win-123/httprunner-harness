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
  assert.match(source, /const target=dshPluginTarget\.value;/);
  assert.doesNotMatch(source, /const target=dshPluginTarget\.value\.trim\(\)/);
  assert.match(source, /if\(needsTarget&&!target\.trim\(\)\)/);
  assert.match(source, /action=install_bundle/);
  assert.match(source, /action=set_bundle/);
  assert.match(source, /action=remove_bundle/);
  assert.match(source, /action=set_plugin/);
  assert.match(source, /DeepSeek Harness SDK Profile 原生 plugin_manager/);
  assert.match(source, /所有操作（包括只读清单查询）均遵循 DSH 原生逐次授权/);
  assert.doesNotMatch(source, /plugin_market/);
  assert.doesNotMatch(source, /dshPluginMarketSearch/);
  assert.doesNotMatch(source, /市场/);
  assert.match(source, /dshPluginRegistry/);
  assert.match(source, /registry=/);
  assert.match(source, /不要自动批准构建脚本/);
  assert.match(source, /精确 npm 包规格或 Git 安装规格/);
  assert.match(source, /application[、和]nextStep/);
  assert.match(source, /再次调用 list_plugins 和 list_bundles/);
  assert.match(source, /offset=0、limit=100[\s\S]*响应中的 nextOffset[\s\S]*nextOffset 为 null 时结束分页/);

  assert.match(source, /确认目标 Bundle 已从 Profile 清单消失/);
  assert.match(source, /操作后再次调用对应的 list_plugins 或 list_bundles/);
  assert.match(source, /enabled=false[\s\S]*操作后再次调用对应的 list_plugins 或 list_bundles/);
  assert.match(source, /不得声称安装成功/);
  assert.match(source, /不得声称成功/);
  assert.match(source, /Agent 已返回文本结果；这不代表插件操作成功/);
  assert.match(source, /error\.code=stop-profile[\s\S]*先停止 DSH Profile[\s\S]*不得重复调用 remove_bundle/);
  assert.match(source, /stop-profile 表示当前 Profile 必须先停止/);
  assert.match(source, /id="dshPluginRemoveStopped"/);
  assert.match(source, /window\\.httprunnerAgent\\.removeBundle\\(target\\)/);
  assert.match(source, /当前 Agent 会话将中断/);
  assert.match(source, /DSH CLI 返回成功，Profile 清单核验通过且 Agent 已重启/);
  assert.match(source, /只调用 DeepSeek Harness 原生 plugin_manager action=list_bundles/);
  assert.match(source, /确认目标是否缺席/);
  assert.match(source, /未完整分页或目标仍存在都不算最终完成/);
  assert.match(source, /先调用 DSH 原生 plugin_manager action=list_plugins 并按 offset\/limit 完整分页[\s\S]*才调用 action=set_plugin/);
  assert.match(source, /先调用 DSH 原生 plugin_manager action=list_bundles 并按 offset\/limit 完整分页[\s\S]*才调用 action=set_bundle/);
  assert.match(source, /先调用 DSH 原生 plugin_manager action=list_bundles 并按 offset\/limit 完整分页[\s\S]*才调用 action=remove_bundle/);
  assert.match(source, /匹配不唯一，停止操作并报告/);
});

test("third-party DSH bundle installation requires an explicit trust warning and confirmation", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  assert.match(source, /第三方 Bundle 的 Host 代码会在 DSH 宿主进程内运行/);
  assert.match(source, /action==="install"&&!window\.confirm\(/);
  assert.match(source, /请确认你信任此插件的发布者和来源/);
  assert.match(source, /action==="enable"&&!window\.confirm\(/);
  assert.match(source, /action==="remove"&&kind!=="bundle"/);
  assert.match(source, /请确认你信任此插件。是否继续启用/);
  assert.match(source, /安装脚本授权与插件本身的信任判断是两回事/);
});
