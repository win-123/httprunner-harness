import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
const root = new URL("../../../", import.meta.url);
const [html, workbenchModule, preload, ipc, main] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/preload.cjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/agent-ipc.mjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/main.mjs", root), "utf8"),
]);
const workbench = html + "\n" + workbenchModule;
test("Agent settings use the narrow preload bridge and never return API keys", () => {
  assert.match(workbench, /id="agentConfigSave"/);
  assert.match(workbench, /id="agentApiKey" type="password"/);
  assert.match(workbench, /httprunnerAgent\.saveConfig/);
  assert.match(workbench, /httprunnerAgent\.getConfig/);
  assert.match(preload, /getConfig: \(\) => ipcRenderer\.invoke/);
  assert.match(preload, /saveConfig: config => ipcRenderer\.invoke/);
  assert.match(ipc, /configStore\.getPublicConfig\(\)/);
  assert.match(main, /safeStorage/);
  assert.match(main, /DEEPSEEK_API_KEY: savedAgentConfig\.apiKey/);
});
