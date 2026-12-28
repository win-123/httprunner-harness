import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { createHarnessApprovalRequestHandler } from "../../../packages/engine-service/src/harness-approval-broker.mjs";
import { createManagedToolPathEnvironment, prepareManagedPnpm } from "../../desktop/src/managed-pnpm.mjs";
import { runDshPluginRemove } from "../../desktop/src/dsh-plugin-bundle-removal.mjs";

function toolResultPayload(request) {
  const blocks = (request.messages ?? []).flatMap(message => message.content ?? []);
  const result = blocks.findLast(block => block.type === "tool_result");
  assert.ok(result, "model request must contain the native tool result");
  const text = Array.isArray(result.content)
    ? result.content.map(item => item.text ?? "").join("")
    : result.content;
  assert.equal(typeof text, "string");
  return JSON.parse(text);
}

function messagesResponse(content, stopReason) {
  const events = [
    { type: "message_start", message: { id: "plugin-manager-runtime-test", model: "deepseek-v4-pro", usage: { input_tokens: 3, output_tokens: 0 } } },
    {
      type: "content_block_start",
      index: 0,
      content_block: content.type === "text" ? { type: "text", text: "" } : content
    }
  ];
  if (content.type === "text") {
    events.push({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: content.text }
    });
  }
  events.push(
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } },
    { type: "message_stop" }
  );
  return events.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join("");
}

test("real DSH SDK profile exposes plugin_manager and executes separately approved read-only inventories", async t => {
  const root = await mkdtemp(join(tmpdir(), "httprunner-dsh-plugin-manager-"));
  const requests = [];
  const approvals = [];
  let fixtureError;
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      try {
        const current = JSON.parse(body);
        requests.push(current);
        const previousPluginPage = requests.length === 2 ? toolResultPayload(current) : undefined;
        const action = requests.length <= 2 ? "list_plugins"
          : requests.length === 3 ? "list_bundles" : undefined;
        const offset = requests.length === 2 ? previousPluginPage.nextOffset : 0;
        if (requests.length === 2) assert.equal(typeof offset, "number", "first plugin page must return nextOffset");
        const call = action === undefined
          ? { type: "text", text: "native-plugin-manager-list-complete" }
          : {
            type: "tool_use",
            id: "plugin-manager-" + action + "-" + requests.length,
            name: "plugin_manager",
            input: { action, offset, limit: 1 }
          };
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(messagesResponse(call, action === undefined ? "end_turn" : "tool_use"));
      } catch (error) {
        fixtureError = error;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: String(error) }));
      }
    });
  });
  t.after(async () => {
    await new Promise(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DSH_")));
  Object.assign(env, {
    DSH_PERMISSION_MODE: "workspace-write",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_AGENTS_HOME: join(root, "agents"),
    DSH_PRIMARY_RUNTIME: "",
    DEEPSEEK_API_KEY: "keyless-plugin-manager-test",
    DEEPSEEK_BASE_URL: "http://127.0.0.1:" + address.port,
    NODE_OPTIONS: "",
    NODE_PATH: ""
  });
  const harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome: join(root, "dsh-home"),
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });
  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return true;
      }
    }));
    await harness.start();
    const result = await harness.run("Read the native plugin and bundle inventories.");
    assert.ok(result && typeof result === "object", "DSH run must resolve with a result object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, 4);
    const advertised = requests[0].tools.map(tool => tool.name);
    assert.ok(advertised.includes("plugin_manager"), "SDK profile must advertise native plugin_manager");
    assert.equal(approvals.length, 3, "each native plugin_manager call must request its own approval");
    for (const approval of approvals) {
      assert.equal(approval.toolName, "plugin_manager");
      assert.equal(approval.risk, "control");
    }
    const firstPluginPage = toolResultPayload(requests[1]);
    const secondPluginPage = toolResultPayload(requests[2]);
    const firstBundlePage = toolResultPayload(requests[3]);
    assert.equal(firstPluginPage.entries.length, 1);
    assert.ok(firstPluginPage.total > 1);
    assert.equal(firstPluginPage.nextOffset, 1);
    assert.equal(secondPluginPage.entries.length, 1);
    assert.equal(secondPluginPage.nextOffset, secondPluginPage.total > 2 ? 2 : null);
    assert.ok(Array.isArray(firstBundlePage.entries));
    assert.equal(typeof firstBundlePage.total, "number");
    assert.equal(firstBundlePage.nextOffset, firstBundlePage.total > 1 ? 1 : null);
  } finally {
    await harness.close();
  }
});


test("real DSH SDK profile installs and toggles a local bundle, then requires profile stop before removal", async t => {
  const root = await mkdtemp(join(tmpdir(), "httprunner-dsh-plugin-lifecycle-"));
  const bundleName = "httprunner-harness-fixture-bundle";
  const bundleDirectory = join(root, "fixture-bundle");
  const dshHome = join(root, "dsh-home");
  const appDataDir = join(root, "app-data");
  const requests = [];
  const approvals = [];
  const toolResults = [];
  let actionIndex = 0;
  let fixtureError;
  let harness;

  await mkdir(bundleDirectory, { recursive: true });
  await writeFile(join(bundleDirectory, "package.json"), JSON.stringify({
    name: bundleName,
    version: "1.0.0",
    type: "module",
    dsh: { bundle: { patch: "./cordis.patch.yml" } }
  }, null, 2) + "\n");
  await writeFile(join(bundleDirectory, "cordis.patch.yml"), "[]\n");

  const managedPnpm = await prepareManagedPnpm({
    nodeExecutable: process.execPath,
    appDataDir,
    timeoutMs: 60_000
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DSH_")));
  Object.assign(env, createManagedToolPathEnvironment(env, [managedPnpm.binDirectory]));
  Object.assign(env, {
    DSH_PERMISSION_MODE: "workspace-write",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_AGENTS_HOME: join(root, "agents"),
    DSH_PRIMARY_RUNTIME: "",
    DEEPSEEK_API_KEY: "keyless-plugin-manager-lifecycle-test",
    NODE_OPTIONS: "",
    NODE_PATH: ""
  });

  const actions = [
    { action: "list_bundles", offset: 0, limit: 100 },
    { action: "install_bundle", target: bundleDirectory },
    { action: "list_bundles", offset: 0, limit: 100 },
    { action: "set_bundle", target: bundleName, enabled: true },
    { action: "list_bundles", offset: 0, limit: 100 },
    { action: "set_bundle", target: bundleName, enabled: false },
    { action: "list_bundles", offset: 0, limit: 100 }
  ];

  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      try {
        const current = JSON.parse(body);
        requests.push(current);
        if ((current.messages ?? []).some(message => (message.content ?? []).some(block => block.type === "tool_result"))) toolResults.push(toolResultPayload(current));
        const action = actions[actionIndex];
        if (action) actionIndex += 1;
        const call = action
          ? {
            type: "tool_use",
            id: "plugin-lifecycle-" + requests.length,
            name: "plugin_manager",
            input: action
          }
          : { type: "text", text: "native-plugin-manager-lifecycle-complete" };
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(messagesResponse(call, action ? "tool_use" : "end_turn"));
      } catch (error) {
        fixtureError = error;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: String(error) }));
      }
    });
  });

  t.after(async () => {
    if (harness) await harness.close().catch(() => {});
    await new Promise(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  env.DEEPSEEK_BASE_URL = "http://127.0.0.1:" + address.port;
  const findBundle = payload => {
    assert.ok(Array.isArray(payload.entries), "native bundle inventory must expose entries");
    assert.equal(payload.nextOffset, null, "fixture inventory must fit in one page");
    return payload.entries.find(entry => entry.name === bundleName);
  };

  harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome,
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });

  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return true;
      }
    }));
    await harness.start();
    const result = await harness.run("Install the isolated local test bundle, enable it, disable it, and verify each resulting inventory. Do not install any other package.");
    assert.ok(result && typeof result === "object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, 8, "the first SDK process must complete install and disable operations");
    assert.ok(requests[0].tools.some(tool => tool.name === "plugin_manager"));
    assert.equal(approvals.length, 7, "every first-process lifecycle operation must receive its own native approval");
    for (const approval of approvals) {
      assert.equal(approval.toolName, "plugin_manager");
      assert.equal(approval.risk, "control");
    }

    assert.equal(findBundle(toolResults[2])?.name, bundleName, "installed bundle must appear in the native inventory");
    assert.equal(findBundle(toolResults[2])?.installed, true);
    assert.equal(findBundle(toolResults[2])?.enabled, true, "newly installed bundles are enabled by default");
    assert.equal(findBundle(toolResults[4])?.enabled, true, "set_bundle enabled state must be visible in a fresh inventory");
    assert.equal(findBundle(toolResults[6])?.enabled, false, "set_bundle disabled state must be visible in a fresh inventory");

    for (const index of [1, 3, 5]) {
      const operation = toolResults[index];
      assert.ok(operation && typeof operation === "object");
      assert.ok(["applied", "restart-required"].includes(operation.application),
        "native operation must report an authoritative application state: " + JSON.stringify(operation));
    }
  } finally {
    await harness.close();
    harness = undefined;
  }

  // Restart the real SDK profile, verify disabled state, re-enable the bundle, and verify the new inventory.
  actions.push(
    { action: "list_bundles", offset: 0, limit: 100 },
    { action: "set_bundle", target: bundleName, enabled: true },
    { action: "list_bundles", offset: 0, limit: 100 }
  );
  harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome,
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });
  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return true;
      }
    }));
    await harness.start();
    const restartedResult = await harness.run("After restarting the SDK profile, verify the disabled bundle is still disabled, re-enable it, and verify the resulting inventory. Do not install any other package.");
    assert.ok(restartedResult && typeof restartedResult === "object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, actions.length + 2, "both SDK processes must complete their tool calls and final responses");
    assert.equal(approvals.length, actions.length, "every native plugin_manager call across both processes must receive its own approval");
    assert.equal(findBundle(toolResults[7])?.enabled, false, "disabled bundle state must survive an SDK profile restart");
    assert.ok(["applied", "restart-required"].includes(toolResults[8]?.application),
      "re-enabling a bundle must report an authoritative application state: " + JSON.stringify(toolResults[8]));
    assert.equal(toolResults[8]?.changed, true, "re-enabling the previously disabled bundle must change Profile state");
    assert.equal(findBundle(toolResults[9])?.enabled, true, "re-enabled bundle state must appear in the fresh native inventory");

    const enabledManifest = JSON.parse(await readFile(join(dshHome, "profiles", "sdk", "package.json"), "utf8"));
    assert.ok(enabledManifest.dsh?.profile?.bundles?.includes(bundleName),
      "re-enabled bundle must be restored to the persisted Profile bundle selection");
  } finally {
    await harness.close();
    harness = undefined;
  }

  // Restart again to prove the enabled selection persists, then remove the bundle.
  actions.push(
    { action: "list_bundles", offset: 0, limit: 100 },
    { action: "remove_bundle", target: bundleName },
    { action: "list_bundles", offset: 0, limit: 100 }
  );
  harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome,
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });
  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return true;
      }
    }));
    await harness.start();
    const removedResult = await harness.run("After restarting the SDK profile again, verify the re-enabled bundle is still enabled, remove it, and verify it is absent. Do not install any other package.");
    assert.ok(removedResult && typeof removedResult === "object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, actions.length + 3, "all three SDK processes must complete their tool calls and final responses");
    assert.equal(approvals.length, actions.length, "every native plugin_manager call across all three processes must receive its own approval");
    assert.equal(findBundle(toolResults[10])?.enabled, true, "re-enabled bundle state must survive a second SDK profile restart");
    assert.equal(toolResults[11]?.application, "failed",
      "a live SDK profile without HMR must refuse bundle removal: " + JSON.stringify(toolResults[11]));
    assert.equal(toolResults[11]?.error?.code, "stop-profile",
      "the native manager must explain that the profile must stop before bundle removal");
    assert.match(toolResults[11]?.nextStep ?? "", /stop DSH/i,
      "the native manager must provide the required stop-and-remove next step");
    assert.equal(findBundle(toolResults[12])?.installed, true,
      "a refused removal must leave the bundle installed");
    assert.ok(JSON.parse(await readFile(join(dshHome, "profiles", "sdk", "package.json"), "utf8")).dependencies?.[bundleName],
      "a refused removal must preserve the installed bundle dependency");
  } finally {
    await harness.close();
    harness = undefined;
  }

  const profileManifestPath = join(dshHome, "profiles", "sdk", "package.json");
  const profileManifest = JSON.parse(await readFile(profileManifestPath, "utf8"));
  assert.ok(profileManifest.dependencies?.[bundleName], "bundle dependency must remain until the required stopped-profile removal is performed");
  assert.ok(profileManifest.dsh?.profile?.bundles?.includes(bundleName), "bundle selection must remain unchanged after a refused live-profile removal");

  // With the SDK profile fully stopped, remove the same installed Bundle through the pinned official DSH CLI.
  const sidecarRequire = createRequire(new URL("../main.mjs", import.meta.url));
  const dshPackageJsonPath = sidecarRequire.resolve("@deepseek-ai/dsh/package.json");
  const dshPackageRoot = dirname(dshPackageJsonPath);
  const dshPackage = JSON.parse(await readFile(dshPackageJsonPath, "utf8"));
  assert.equal(dshPackage.version, "0.3.0-rc.4", "the CLI must match the pinned DSH SDK version");
  const dshBin = typeof dshPackage.bin === "string" ? dshPackage.bin : dshPackage.bin?.dsh;
  assert.equal(typeof dshBin, "string", "the pinned DSH package must declare its CLI entrypoint");
  const cliEntrypoint = resolve(dshPackageRoot, dshBin);
  const cliRelativePath = relative(dshPackageRoot, cliEntrypoint);
  assert.ok(cliRelativePath && !cliRelativePath.startsWith("..") && !isAbsolute(cliRelativePath),
    "the CLI entrypoint must remain inside the pinned DSH package");
  const removal = await runDshPluginRemove({
    nodeExecutable: process.execPath,
    cliEntrypoint,
    target: bundleName,
    workspace: root,
    dshHome,
    env
  });
  assert.equal(removal.exitCode, 0, "official DSH CLI must remove the Bundle after the SDK Profile has stopped: " + removal.stderr);
  const removedManifest = JSON.parse(await readFile(profileManifestPath, "utf8"));
  assert.equal(removedManifest.dependencies?.[bundleName], undefined, "official removal must delete the Profile dependency");
  assert.equal(removedManifest.dsh?.profile?.bundles?.includes(bundleName) ?? false, false,
    "official removal must remove the Bundle from Profile selection");

  // Restart the real SDK profile once more and verify the native inventory no longer contains the Bundle.
  actions.push({ action: "list_bundles", offset: 0, limit: 100 });
  harness = new DeepSeekHarness({
    profile: "sdk",
    cwd: root,
    processCwd: root,
    dshHome,
    provider: "deepseek-official",
    model: "deepseek-v4-pro",
    env,
    approvalRequests: true
  });
  try {
    harness.client.start();
    harness.client.onRequest(createHarnessApprovalRequestHandler({
      requestApproval: async approval => {
        approvals.push(approval);
        return true;
      }
    }));
    await harness.start();
    const finalInventory = await harness.run("Only inspect the native DSH Bundle inventory using plugin_manager list_bundles. Do not modify anything.");
    assert.ok(finalInventory && typeof finalInventory === "object");
    assert.equal(fixtureError, undefined);
    assert.equal(requests.length, actions.length + 4, "all four SDK profile sessions must complete their final responses");
    assert.equal(approvals.length, actions.length, "the final native inventory query must receive its own approval");
    assert.equal(findBundle(toolResults.at(-1)), undefined, "removed Bundle must be absent from the restarted SDK Profile's native inventory");
  } finally {
    await harness.close();
    harness = undefined;
  }
});


test("real DSH SDK profile toggles a native plugin entry and persists the change across restart", async t => {
  const root = await mkdtemp(join(tmpdir(), "httprunner-dsh-plugin-entry-"));
  const dshHome = join(root, "dsh-home");
  const requests = [];
  const approvals = [];
  let stage = "initial-list";
  let fixtureError;
  let initialInventory;
  let initialEntries = [];
  let initialPages = 0;
  let setResult;
  let restartedInventory;
  let restartedEntries = [];
  let restartedPages = 0;
  let restartedManagerAvailable = false;
  let enableResult;
  let enabledInventory;
  let enabledEntries = [];
  let enabledPages = 0;
  let enabledManagerAvailable = false;

  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      try {
        const current = JSON.parse(body);
        requests.push(current);
        let call;
        if (stage === "initial-list") {
          stage = "initial-set";
          call = {
            type: "tool_use",
            id: "plugin-entry-list-initial",
            name: "plugin_manager",
            input: { action: "list_plugins", offset: 0, limit: 100 }
          };
        } else if (stage === "initial-set") {
          const page = toolResultPayload(current);
          initialPages += 1;
          initialEntries.push(...page.entries);
          if (page.nextOffset !== null) {
            call = {
              type: "tool_use",
              id: "plugin-entry-list-initial-" + page.nextOffset,
              name: "plugin_manager",
              input: { action: "list_plugins", offset: page.nextOffset, limit: 100 }
            };
          } else {
            initialInventory = { ...page, entries: initialEntries };
            const target = initialInventory.entries.find(entry => entry.moduleName === "@deepseek-ai/dsh-tool-web");
            assert.ok(target, "default SDK profile must expose the native tool-web plugin entry");
            assert.equal(target.enabled, true, "tool-web starts enabled in the default SDK profile");
            stage = "initial-set-result";
            call = {
              type: "tool_use",
              id: "plugin-entry-disable",
              name: "plugin_manager",
              input: { action: "set_plugin", target: target.entryId, enabled: false }
            };
          }
        } else if (stage === "initial-set-result") {
          setResult = toolResultPayload(current);
          stage = "initial-done";
          call = { type: "text", text: "native-plugin-entry-disabled" };
        } else if (stage === "restart-list") {
          restartedManagerAvailable = current.tools.some(tool => tool.name === "plugin_manager");
          stage = "restart-list-result";
          call = {
            type: "tool_use",
            id: "plugin-entry-list-restarted",
            name: "plugin_manager",
            input: { action: "list_plugins", offset: 0, limit: 100 }
          };
        } else if (stage === "restart-list-result") {
          const page = toolResultPayload(current);
          restartedPages += 1;
          restartedEntries.push(...page.entries);
          if (page.nextOffset !== null) {
            call = {
              type: "tool_use",
              id: "plugin-entry-list-restarted-" + page.nextOffset,
              name: "plugin_manager",
              input: { action: "list_plugins", offset: page.nextOffset, limit: 100 }
            };
          } else {
            restartedInventory = { ...page, entries: restartedEntries };
            const target = restartedInventory.entries.find(entry => entry.moduleName === "@deepseek-ai/dsh-tool-web");
            assert.ok(target, "tool-web must remain in the native inventory after restart");
            assert.equal(target.enabled, false, "disabled plugin state must be visible before re-enabling");
            stage = "restart-enable-result";
            call = {
              type: "tool_use",
              id: "plugin-entry-enable",
              name: "plugin_manager",
              input: { action: "set_plugin", target: target.entryId, enabled: true }
            };
          }
        } else if (stage === "restart-enable-result") {
          enableResult = toolResultPayload(current);
          stage = "restart-enable-done";
          call = { type: "text", text: "native-plugin-entry-reenabled" };
        } else if (stage === "enabled-list") {
          enabledManagerAvailable = current.tools.some(tool => tool.name === "plugin_manager");
          stage = "enabled-list-result";
          call = {
            type: "tool_use",
            id: "plugin-entry-list-enabled",
            name: "plugin_manager",
            input: { action: "list_plugins", offset: 0, limit: 100 }
          };
        } else if (stage === "enabled-list-result") {
          const page = toolResultPayload(current);
          enabledPages += 1;
          enabledEntries.push(...page.entries);
          if (page.nextOffset !== null) {
            call = {
              type: "tool_use",
              id: "plugin-entry-list-enabled-" + page.nextOffset,
              name: "plugin_manager",
              input: { action: "list_plugins", offset: page.nextOffset, limit: 100 }
            };
          } else {
            enabledInventory = { ...page, entries: enabledEntries };
            stage = "enabled-done";
            call = { type: "text", text: "native-plugin-entry-reenable-persistence-verified" };
          }
        } else {
          throw new Error("unexpected model request after plugin entry verification");
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(messagesResponse(call, call.type === "tool_use" ? "tool_use" : "end_turn"));
      } catch (error) {
        fixtureError = error;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: String(error) }));
      }
    });
  });

  t.after(async () => {
    await new Promise(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DSH_")));
  Object.assign(env, {
    DSH_PERMISSION_MODE: "workspace-write",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_AGENTS_HOME: join(root, "agents"),
    DSH_PRIMARY_RUNTIME: "",
    DEEPSEEK_API_KEY: "keyless-plugin-entry-test",
    DEEPSEEK_BASE_URL: "http://127.0.0.1:" + address.port,
    NODE_OPTIONS: "",
    NODE_PATH: ""
  });

  async function run(stageToStart, prompt) {
    const harness = new DeepSeekHarness({
      profile: "sdk",
      cwd: root,
      processCwd: root,
      dshHome,
      provider: "deepseek-official",
      model: "deepseek-v4-pro",
      env,
      approvalRequests: true
    });
    try {
      harness.client.start();
      harness.client.onRequest(createHarnessApprovalRequestHandler({
        requestApproval: async approval => {
          approvals.push(approval);
          return true;
        }
      }));
      await harness.start();
      stage = stageToStart;
      const result = await harness.run(prompt);
      assert.ok(result && typeof result === "object", "DSH run must resolve with a result object");
    } finally {
      await harness.close();
    }
  }

  await run("initial-list", "Disable the default tool-web plugin using the native plugin manager, then report the actual operation result.");
  assert.equal(fixtureError, undefined);
  assert.equal(stage, "initial-done");
  assert.equal(requests.length, initialPages + 2, "all initial inventory pages, plugin toggle, and final response must complete");
  assert.ok(requests[0].tools.some(tool => tool.name === "plugin_manager"));
  assert.equal(approvals.length, initialPages + 1, "each list_plugins page and set_plugin require separate native approval");
  assert.ok([ "applied", "restart-required" ].includes(setResult?.application),
    "set_plugin must report an authoritative application state: " + JSON.stringify(setResult));
  assert.equal(setResult.changed, true);
  assert.equal(setResult.enabled, false);
  assert.equal(setResult.target, initialInventory.entries.find(entry => entry.moduleName === "@deepseek-ai/dsh-tool-web").entryId);
  const profilePatchPath = join(dshHome, "profiles", "sdk", "cordis.patch.yml");
  const savedPatch = await readFile(profilePatchPath, "utf8");
  assert.match(savedPatch, /disabled:\s*true/);

  await run("restart-list", "After restarting the SDK profile, verify tool-web remains disabled, then re-enable it with the native plugin manager.");
  assert.equal(fixtureError, undefined);
  assert.equal(stage, "restart-enable-done");
  assert.equal(requests.length, initialPages + restartedPages + 4, "both SDK restarts, all inventory pages, both plugin toggles, and final responses must complete");
  assert.equal(approvals.length, initialPages + restartedPages + 2, "every inventory page and plugin toggle requires its own native approval");
  const persisted = restartedInventory.entries.find(entry => entry.moduleName === "@deepseek-ai/dsh-tool-web");
  assert.ok(persisted, "disabled plugin remains present in the native inventory");
  assert.equal(persisted.enabled, false, "disabled set_plugin state must survive an SDK profile restart");
  assert.equal(restartedManagerAvailable, true,
    "the native plugin manager tool must remain available after disabling tool-web");
  assert.ok(["applied", "restart-required"].includes(enableResult?.application),
    "re-enabling set_plugin must report an authoritative application state: " + JSON.stringify(enableResult));
  assert.equal(enableResult.changed, true);
  assert.equal(enableResult.enabled, true);
  assert.equal(enableResult.target, persisted.entryId);

  await run("enabled-list", "After another SDK profile restart, verify the native tool-web plugin remains enabled.");
  assert.equal(fixtureError, undefined);
  assert.equal(stage, "enabled-done");
  assert.equal(requests.length, initialPages + restartedPages + enabledPages + 5,
    "the final SDK restart must complete every paginated inventory request and response");
  assert.equal(approvals.length, initialPages + restartedPages + enabledPages + 2,
    "every native plugin_manager call across all SDK processes must receive its own approval");
  const reenabled = enabledInventory.entries.find(entry => entry.moduleName === "@deepseek-ai/dsh-tool-web");
  assert.ok(reenabled, "re-enabled plugin must remain present in the native inventory");
  assert.equal(reenabled.enabled, true, "re-enabled plugin state must survive a second SDK profile restart");
  assert.equal(enabledManagerAvailable, true, "native plugin manager must remain available after re-enabling tool-web");
});
