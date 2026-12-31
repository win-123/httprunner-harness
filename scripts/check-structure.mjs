import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import assert from "node:assert/strict";

const requiredFiles = ["apps/workbench/src/toolchain-runtime.mjs","tests/toolchain-runtime.test.mjs","apps/desktop/main.mjs","apps/desktop/preload.cjs","scripts/smoke-desktop.mjs",".github/workflows/build-desktop.yml","README.md","NOTICE.md","runtime.lock.json",".github/workflows/build-httprunner-runtime.yml","docs/architecture.md","docs/product-ux.md","docs/httprunner-compatibility.md","docs/roadmap.md","docs/environment-profiles.md","packages/contracts/src/index.ts","plugins/httprunner/README.md","native/desktop-runtime/README.md"];
for (const file of requiredFiles) await access(new URL(`../${file}`, import.meta.url), constants.R_OK);
const pkg=JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8")); assert.equal(pkg.name,"httprunner-harness"); assert.ok(pkg.workspaces.includes("packages/*")); assert.equal(pkg.main,"apps/desktop/main.mjs"); assert.ok(pkg.scripts["desktop:dist"]); assert.equal(pkg.devDependencies.electron,"45.8.3");
const desktop=await readFile(new URL("../apps/desktop/main.mjs",import.meta.url),"utf8"); assert.match(desktop,/contextIsolation: true/); assert.match(desktop,/nodeIntegration: false/); assert.match(desktop,/sandbox: true/); assert.match(desktop,/import \{ configureWorkbench, listen as listenWorkbench, stopMcpService \} from "\.\.\/workbench\/src\/server\.mjs"/); assert.match(desktop,/configureWorkbench/); assert.match(desktop,/await stopMcpService\(\)/); assert.doesNotMatch(desktop,/ELECTRON_RUN_AS_NODE/);
const contracts=await readFile(new URL("../packages/contracts/src/index.ts",import.meta.url),"utf8"); assert.match(contracts,/interface DesktopRuntime/); assert.match(contracts,/interface PermissionDecision/);
const browserRuntime=await readFile(new URL("../apps/workbench/src/browser-runtime.mjs",import.meta.url),"utf8"); assert.match(browserRuntime,/127\.0\.0\.1/); assert.match(browserRuntime,/BROWSER_AGENT_PORT_OPEN/);
const server=await readFile(new URL("../apps/workbench/src/server.mjs",import.meta.url),"utf8"); assert.match(server,/\/api\/browser\/status/); assert.match(server,/resolveHrpExecutable/); assert.match(server,/bindMcpShutdown/); assert.match(server,/export async function stopMcpService/); assert.doesNotMatch(server,/process\.env\.httprunner-harness_/);
const lock=JSON.parse(await readFile(new URL("../runtime.lock.json",import.meta.url),"utf8")); assert.match(lock.source.commit,/^[a-f0-9]{40}$/); assert.equal(lock.source.repository,"httprunner/httprunner");
console.log("httprunner-harness structure: OK");
const envPatch=await readFile(new URL("../scripts/patch-httprunner-env-profile.mjs",import.meta.url),"utf8"); assert.match(envPatch,/HRP_ENV_FILE/); assert.match(envPatch,/\.env\./);
const workbenchUI=await readFile(new URL("../apps/workbench/web/index.html",import.meta.url),"utf8"); assert.match(workbenchUI,/id="environment"/); assert.match(workbenchUI,/environmentProfile:/);

const toolchainRuntime=await readFile(new URL("../apps/workbench/src/toolchain-runtime.mjs",import.meta.url),"utf8"); assert.match(toolchainRuntime,/resolveManagedTool/); assert.match(toolchainRuntime,/createManagedToolchainEnv/); assert.match(toolchainRuntime,/runManagedCommand/);
