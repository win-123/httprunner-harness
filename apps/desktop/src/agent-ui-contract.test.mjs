import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const [html, workbenchModule, preload, ipc] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/preload.cjs", root), "utf8"),
  readFile(new URL("apps/desktop/src/agent-ipc.mjs", root), "utf8"),
]);

const workbench = html + "\n" + workbenchModule;
test("desktop workbench exposes an Agent conversation UI only when the secure preload bridge exists", () => {
  assert.match(workbench, /id="agentWorkbench"[^>]*hidden/);
  assert.match(workbench, /window\.httprunnerAgent/);
  assert.match(workbench, /httprunnerAgent\.prompt\(input, agentSessionId\)/);
  assert.match(workbench, /textContent = typeof content === "string"/);
  assert.match(workbench, /maxlength="32768"/);
});

test("preload bridge exposes only status and prompt methods and main process validates sender", () => {
  assert.match(preload, /getStatus: \(\) => ipcRenderer\.invoke\("httprunner-agent:status"\)/);
  assert.match(preload, /prompt: \(input, sessionId\) => ipcRenderer\.invoke\("httprunner-agent:prompt"/);
  assert.doesNotMatch(preload, /send\(|require\("node:|readFile|writeFile/);
  assert.match(ipc, /isTrustedSender\(event\?\.sender, event\?\.senderFrame\)/);
  assert.match(ipc, /MAX_PROMPT_LENGTH = 32 \* 1024/);
});

test("approval UI is connected to a one-time decision-only preload and trusted IPC route", async () => {
  assert.match(workbench, /id="agentApprovalPanel"/);
  assert.match(workbench, /仅允许本次/);
  assert.match(workbench, /agentApprovalReject/);
  assert.match(preload, /respondToApproval: \(id, outcome\)/);
  assert.match(preload, /onApprovalRequest: callback/);
  assert.match(ipc, /httprunner-agent:approval:respond/);
  assert.match(ipc, /\["allowed-once", "rejected"\]/);
});
