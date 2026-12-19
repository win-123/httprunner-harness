import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, preload, ipc] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/desktop/src/preload.cjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/agent-ipc.mjs", root), "utf8"),
]);

test("desktop workbench exposes an Agent conversation UI only when the secure preload bridge exists", () => {
  assert.match(html, /id="agentWorkbench"[^>]*hidden/);
  assert.match(html, /window\.httprunnerAgent/);
  assert.match(html, /httprunnerAgent\.prompt\(input, agentSessionId\)/);
  assert.match(html, /textContent = typeof content === "string"/);
  assert.match(html, /maxlength="32768"/);
});

test("preload bridge exposes only status and prompt methods and main process validates sender", () => {
  assert.match(preload, /getStatus: \(\) => ipcRenderer\.invoke\("httprunner-agent:status"\)/);
  assert.match(preload, /prompt: \(input, sessionId\) => ipcRenderer\.invoke\("httprunner-agent:prompt"/);
  assert.doesNotMatch(preload, /send\(|require\("node:|readFile|writeFile/);
  assert.match(ipc, /isTrustedSender\(event\?\.sender, event\?\.senderFrame\)/);
  assert.match(ipc, /MAX_PROMPT_LENGTH = 32 \* 1024/);
});
