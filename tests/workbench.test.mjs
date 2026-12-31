import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, chmod, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { buildHrpArgs, buildBoomArgs, buildConvertArgs, validateRunOptions, validateTestcasePath, validateEnvironmentProfile, listEnvironmentProfiles, resolveHrpExecutable, validateMcpConfigPath, resolveMcpConfigPath, validateScaffoldProjectName, buildScaffoldArgs } from "../apps/workbench/src/server.mjs";
import { inspectBrowserAgent } from "../apps/workbench/src/browser-runtime.mjs";

async function writeRuntimeMetadata(dir, binaryPath, goos, goarch, binaryName) {
  const digest=createHash("sha256").update(await (await import("node:fs/promises")).readFile(binaryPath)).digest("hex");
  await writeFile(path.join(dir,"runtime.json"),JSON.stringify({
    engine:"HttpRunner",
    module:"github.com/httprunner/httprunner/v5",
    sourceCommit:"47996ed22fb19dd911e382002cceb898a2897f06",
    goos,goarch,binary:binaryName
  }));
  await writeFile(path.join(dir,"SHA256SUMS"),digest+"  "+binaryName+"\n");
}


test("rejects load testing because pinned HttpRunner 5.0 CLI does not register boom", () => {
  assert.throws(() => buildBoomArgs({testcase:"case.yaml",runTime:"60"}), /未注册 hrp boom/);
});

test("validates safe empty-scaffold project names and exact native argv", () => {
  assert.equal(validateScaffoldProjectName("api-tests_01"), "api-tests_01");
  assert.deepEqual(buildScaffoldArgs({name:"api-tests_01"}), ["scaffold", "--empty", "api-tests_01"]);
  for (const name of ["", ".", "..", "../escape", "a/b", "a\\\\b", "-bad", "has space", "项目", "x".repeat(65)]) {
    assert.throws(() => buildScaffoldArgs({name}), /项目名称/);
  }
});

test("builds native HttpRunner Postman, cURL, JSON, and YAML conversion argv", () => {
  assert.deepEqual(buildConvertArgs({sourceType:"postman",sourcePath:"/tmp/collection.json",outputDir:"/tmp/out",format:"yaml"}), ["convert","--from-postman","--to-yaml","--output-dir","/tmp/out","/tmp/collection.json"]);
  assert.deepEqual(buildConvertArgs({sourceType:"curl",sourcePath:"/tmp/requests.curl",outputDir:"/tmp/out",format:"json"}), ["convert","--from-curl","--to-json","--output-dir","/tmp/out","/tmp/requests.curl"]);
  assert.deepEqual(buildConvertArgs({sourceType:"json",sourcePath:"/tmp/case.json",outputDir:"/tmp/out",format:"yaml"}), ["convert","--from-json","--to-yaml","--output-dir","/tmp/out","/tmp/case.json"]);
  assert.deepEqual(buildConvertArgs({sourceType:"yaml",sourcePath:"/tmp/case.yaml",outputDir:"/tmp/out",format:"json"}), ["convert","--from-yaml","--to-json","--output-dir","/tmp/out","/tmp/case.yaml"]);
});
test("rejects unsupported native conversion source and output formats", () => {
  assert.throws(() => buildConvertArgs({sourceType:"swagger",sourcePath:"in.json",outputDir:"out",format:"yaml"}), /Source type/);
  assert.throws(() => buildConvertArgs({sourceType:"curl",sourcePath:"in.curl",outputDir:"out",format:"pytest"}), /Output format/);
  assert.throws(() => buildConvertArgs({sourceType:"curl",sourcePath:"",outputDir:"out",format:"yaml"}), /paths are required/);
});

test("accepts supported testcase extensions", () => { assert.equal(validateTestcasePath("tests/smoke.yaml"), "tests/smoke.yaml"); assert.equal(validateTestcasePath("case.JSON"), "case.JSON"); });
test("rejects absolute paths and traversal on every platform", () => { assert.throws(() => validateTestcasePath("../secret.yaml"), /escapes/); assert.throws(() => validateTestcasePath("..\\secret.yaml"), /escapes/); assert.throws(() => validateTestcasePath("/tmp/case.yaml"), /relative/); assert.throws(() => validateTestcasePath("C:\\temp\\case.yaml"), /relative/); });
test("rejects unsupported file extensions", () => { assert.throws(() => validateTestcasePath("script.sh"), /Only YAML and JSON/); });
test("builds an argv array without shell interpolation", () => { assert.deepEqual(buildHrpArgs({ testcase:"cases/login.yaml", genHtmlReport:true, saveTests:true, continueOnFailure:false, httpStat:true }), ["run","cases/login.yaml","--log-json","--gen-html-report","--save-tests","--http-stat"]); });
test("normalizes Windows testcase separators to portable CLI paths", () => { assert.equal(validateTestcasePath(String.raw`cases\login.yaml`), "cases/login.yaml"); });
test("maps supported HttpRunner runtime options to exact CLI flags", () => {
  assert.deepEqual(buildHrpArgs({testcase:"case.yaml",logRequestsOff:true,logPlugin:true,enableAutoPopupHandler:true,caseTimeout:90,proxyUrl:"http://127.0.0.1:8080"}), ["run","case.yaml","--log-json","--log-requests-off","--log-plugin","--enable-auto-popup-handler","--case-timeout","90","--proxy-url","http://127.0.0.1:8080/"]);
});
test("validates case timeout bounds and numeric values", () => {
  assert.equal(validateRunOptions({caseTimeout:"12.5"}).caseTimeout,12.5);
  for (const value of [0,-1,86401,"abc",Infinity]) assert.throws(() => validateRunOptions({caseTimeout:value}),/Case timeout/);
});
test("accepts only credential-free HTTP proxy URLs", () => {
  assert.equal(validateRunOptions({proxyUrl:"https://proxy.example:8443"}).proxyUrl,"https://proxy.example:8443/");
  for (const value of ["file:///tmp/proxy","socks5://127.0.0.1:1080","http://user:pass@proxy.example","not-a-url"]) assert.throws(() => validateRunOptions({proxyUrl:value}),/Proxy URL/);
});
test("does not allow untrusted values to inject extra CLI flags", () => {
  assert.throws(() => buildHrpArgs({testcase:"case.yaml",caseTimeout:"1 --log-json"}),/Case timeout/);
  assert.throws(() => buildHrpArgs({testcase:"case.yaml",proxyUrl:"http://proxy.example --log-plugin"}),/Proxy URL/);
});
test("ignores unrecognized input flags", () => { assert.deepEqual(buildHrpArgs({ testcase:"case.json", arbitraryShell:"touch /tmp/pwned" }), ["run","case.json","--log-json"]); });
test("resolves bundled macOS ARM64 runtime", async () => { const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-")); try { const dir=path.join(root,"runtime","darwin-arm64"); await mkdir(dir,{recursive:true}); const binary=path.join(dir,"hrp"); await writeFile(binary,"test"); await chmod(binary,0o755); await writeRuntimeMetadata(dir,binary,"darwin","arm64","hrp"); assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"darwin",arch:"arm64"}),binary); } finally { await rm(root,{recursive:true,force:true}); } });
test("resolves bundled Windows executable name", async () => { const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-")); try { const dir=path.join(root,"runtime","win32-x64"); await mkdir(dir,{recursive:true}); const binary=path.join(dir,"hrp.exe"); await writeFile(binary,"test"); await writeRuntimeMetadata(dir,binary,"windows","amd64","hrp.exe"); assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"win32",arch:"x64"}),binary); } finally { await rm(root,{recursive:true,force:true}); } });
test("rejects bundled runtime with a missing or invalid integrity manifest", async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-"));
  try {
    const dir=path.join(root,"runtime","darwin-arm64");
    await mkdir(dir,{recursive:true});
    const binary=path.join(dir,"hrp");
    await writeFile(binary,"test");
    await chmod(binary,0o755);
    assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"darwin",arch:"arm64"}),null);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("rejects a checksum manifest naming a different binary", async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-"));
  try {
    const dir=path.join(root,"runtime","darwin-arm64");
    await mkdir(dir,{recursive:true});
    const binary=path.join(dir,"hrp");
    await writeFile(binary,"test");
    await chmod(binary,0o755);
    await writeRuntimeMetadata(dir,binary,"darwin","arm64","hrp");
    const checksumPath=path.join(dir,"SHA256SUMS");
    const checksum=(await (await import("node:fs/promises")).readFile(checksumPath,"utf8")).replace("  hrp\n","  another-binary\n");
    await writeFile(checksumPath,checksum);
    assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"darwin",arch:"arm64"}),null);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("does not fall back to global hrp", async () => { const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-")); try { assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"darwin",arch:"arm64"}),null); } finally { await rm(root,{recursive:true,force:true}); } });
test("allows an explicit development override", async () => { assert.equal(await resolveHrpExecutable({env:{HRP_BIN:"/custom/dev/hrp"},resourcesPath:"/missing",platform:"linux",arch:"x64"}),"/custom/dev/hrp"); });

test("verifies bundled Windows timezone database integrity", async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),"hrp-runtime-"));
  try {
    const dir=path.join(root,"runtime","win32-x64");
    await mkdir(dir,{recursive:true});
    const binary=path.join(dir,"hrp.exe");
    const zoneinfo=path.join(dir,"zoneinfo.zip");
    await writeFile(binary,"test-binary");
    await writeFile(zoneinfo,"test-zoneinfo");
    const binaryHash=createHash("sha256").update("test-binary").digest("hex");
    const zoneHash=createHash("sha256").update("test-zoneinfo").digest("hex");
    await writeFile(path.join(dir,"runtime.json"),JSON.stringify({
      engine:"HttpRunner",module:"github.com/httprunner/httprunner/v5",
      sourceCommit:"47996ed22fb19dd911e382002cceb898a2897f06",
      goos:"windows",goarch:"amd64",binary:"hrp.exe",timezoneData:"zoneinfo.zip"
    }));
    await writeFile(path.join(dir,"SHA256SUMS"),binaryHash+"  hrp.exe\n"+zoneHash+"  zoneinfo.zip\n");
    assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"win32",arch:"x64"}),binary);
    await writeFile(zoneinfo,"tampered-zoneinfo");
    assert.equal(await resolveHrpExecutable({env:{},resourcesPath:root,platform:"win32",arch:"x64"}),null);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("maps default and named environment profiles to project-local env files", () => {
  assert.equal(validateEnvironmentProfile(undefined), ".env");
  assert.equal(validateEnvironmentProfile("default"), ".env");
  assert.equal(validateEnvironmentProfile("test"), ".env.test");
  assert.equal(validateEnvironmentProfile("qa_stage-2"), ".env.qa_stage-2");
});
test("rejects unsafe environment profile names", () => {
  for (const value of ["../secret", ".env", "a/b", "a\\\\b", "profile name", "-bad"]) {
    assert.throws(() => validateEnvironmentProfile(value), /valid environment profile/);
  }
});

test("discovers only valid workspace-root environment profiles", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hrp-env-profiles-"));
  try {
    for (const name of [".env", ".env.dev", ".env.test", ".env.qa_stage-2", ".env.bad name", ".env."]) {
      await writeFile(path.join(root, name), "");
    }
    await mkdir(path.join(root, "nested"));
    await writeFile(path.join(root, "nested", ".env.nested"), "");
    assert.deepEqual(await listEnvironmentProfiles(root), [
      { id: "default", label: "默认环境 (.env)" },
      { id: "dev", label: "dev" },
      { id: "qa_stage-2", label: "qa_stage-2" },
      { id: "test", label: "test" }
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("maps MCP config to the pinned HttpRunner CLI flag without shell interpolation", () => {
  assert.deepEqual(buildHrpArgs({testcase:"case.yaml",mcpConfig:"config/mcp.json"}), ["run","case.yaml","--log-json","--mcp-config","config/mcp.json" ]);
});
test("validates MCP config as a workspace-relative JSON path", () => {
  assert.equal(validateMcpConfigPath("config/mcp.json"), "config/mcp.json");
  assert.equal(validateMcpConfigPath(""), "");
  for (const value of ["../secret.json", "/tmp/mcp.json", "C:\\\\temp\\\\mcp.json", "config/mcp.yaml"]) {
    assert.throws(() => validateMcpConfigPath(value), /MCP config/);
  }
});
test("rejects MCP config symlinks that escape the workspace", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hrp-mcp-config-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "hrp-mcp-outside-"));
  try {
    await mkdir(path.join(root, "config"));
    await writeFile(path.join(outside, "mcp.json"), "{}");
    await (await import("node:fs/promises")).symlink(path.join(outside, "mcp.json"), path.join(root, "config", "mcp.json"));
    await assert.rejects(() => resolveMcpConfigPath("config/mcp.json", root), /outside the workspace/);
    await writeFile(path.join(root, "config", "local.json"), "{}");
    assert.equal(await resolveMcpConfigPath("config/local.json", root), "config/local.json");
    await writeFile(path.join(root, "config", "invalid.json"), "{not-json");
    await assert.rejects(() => resolveMcpConfigPath("config/invalid.json", root), /valid JSON/);
    await writeFile(path.join(root, "config", "array.json"), "[]");
    await assert.rejects(() => resolveMcpConfigPath("config/array.json", root), /must be an object/);
  } finally {
    await rm(root, {recursive:true,force:true});
    await rm(outside, {recursive:true,force:true});
  }
});


test("detects a listening local HttpRunner browser agent port without creating a browser session", async () => {
  const listener = net.createServer(socket => socket.end());
  await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
  const port = listener.address().port;
  try {
    const result = await inspectBrowserAgent({ port, timeoutMs: 500 });
    assert.equal(result.available, true);
    assert.equal(result.host, "127.0.0.1");
    assert.equal(result.code, "BROWSER_AGENT_PORT_OPEN");
  } finally {
    await new Promise(resolve => listener.close(resolve));
  }
});

test("reports a missing local browser agent without falling back to external hosts", async () => {
  const reservation = net.createServer();
  await new Promise((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve); });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const result = await inspectBrowserAgent({ port, timeoutMs: 500 });
  assert.equal(result.available, false);
  assert.equal(result.host, "127.0.0.1");
  assert.match(result.message, /未检测到本机浏览器服务/);
});

test("rejects invalid browser agent probe settings", async () => {
  await assert.rejects(() => inspectBrowserAgent({ port: 70000 }), /port must be/);
  await assert.rejects(() => inspectBrowserAgent({ timeoutMs: 0 }), /timeout must be/);
});
