import http from "node:http";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";
import { parseHarDocument, buildHarTestcase } from "./har.mjs";
import { McpStdioClient, bindMcpShutdown, validateMcpToolCall } from "./mcp-client.mjs";
import { listReportRuns, resolveReportArtifact } from "./reports.mjs";
import { inspectBrowserAgent } from "./browser-runtime.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, "../web");
let PORT = Number(process.env.HTTPRUNNER_HARNESS_PORT || 4317);
const HOST = "127.0.0.1";
let WORKSPACE = path.resolve(process.env.HTTPRUNNER_HARNESS_WORKSPACE || process.cwd());
// Packaged builds ship HttpRunner inside application resources. HRP_BIN is an
// explicit development override; do not silently depend on a global PATH install.
const RESOURCE_ROOT = process.resourcesPath || process.env.APP_RESOURCES_DIR || path.resolve(HERE, "../../../resources");
const RUNTIME_DIR = path.join(RESOURCE_ROOT, "runtime", `${process.platform}-${process.arch}`);
const HRP_NAME = process.platform === "win32" ? "hrp.exe" : "hrp";

export async function resolveHrpExecutable({
  env = process.env,
  resourcesPath = process.resourcesPath,
  platform = process.platform,
  arch = process.arch,
  here = HERE,
} = {}) {
  if (env.HRP_BIN?.trim()) return env.HRP_BIN.trim();
  const resourceRoot = resourcesPath || env.APP_RESOURCES_DIR || path.resolve(here, "../../../resources");
  const runtimeDir = path.join(resourceRoot, "runtime", `${platform}-${arch}`);
  const binaryName = platform === "win32" ? "hrp.exe" : "hrp";
  const bundled = path.join(runtimeDir, binaryName);
  try {
    await access(bundled, platform === "win32" ? undefined : constants.X_OK);
    const [manifestText, checksumText] = await Promise.all([
      readFile(path.join(runtimeDir, "runtime.json"), "utf8"),
      readFile(path.join(runtimeDir, "SHA256SUMS"), "utf8"),
    ]);
    const manifest = JSON.parse(manifestText);
    const checksums = new Map(checksumText.trim().split(/\r?\n/).map(line => {
      const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/);
      return match ? [match[2].trim(), match[1]] : ["", ""];
    }));
    const actualHash = crypto.createHash("sha256").update(await readFile(bundled)).digest("hex");
    const expectedHash = checksums.get(binaryName);
    if (manifest.engine !== "HttpRunner" ||
        manifest.module !== "github.com/httprunner/httprunner/v5" ||
        manifest.sourceCommit !== "47996ed22fb19dd911e382002cceb898a2897f06" ||
        manifest.goos !== (platform === "win32" ? "windows" : platform) || manifest.goarch !== (arch === "x64" ? "amd64" : arch) ||
        manifest.binary !== binaryName ||
        !/^[a-f0-9]{64}$/.test(expectedHash) || actualHash !== expectedHash) return null;
    if (manifest.timezoneData) {
      const zoneinfoPath = path.join(runtimeDir, manifest.timezoneData);
      const zoneinfoHash = checksums.get(manifest.timezoneData);
      const actualZoneinfoHash = crypto.createHash("sha256").update(await readFile(zoneinfoPath)).digest("hex");
      if (!/^[a-f0-9]{64}$/.test(zoneinfoHash || "") || actualZoneinfoHash !== zoneinfoHash) return null;
    }
    return bundled;
  } catch {
    return null;
  }
}
const runs = new Map();
let activeRunId = null;
let mcpClient = null;
let mcpStarting = null;
let mcpStderr = "";

function json(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function isLocalRequest(req) {
  const host = (req.headers.host || "").split(":")[0].toLowerCase();
  if (!["127.0.0.1", "localhost"].includes(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ["127.0.0.1", "localhost"].includes(parsed.hostname) && parsed.port === String(PORT);
  } catch {
    return false;
  }
}

async function readJson(req, limit = 32 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export function preserveNumericStatusCodeExpectations(yamlText) {
  const lines = String(yamlText).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const check = lines[i].match(/^(\s*)-\s+check:\s*status_code\s*$/);
    if (!check) continue;
    const itemIndent = check[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      const indent = line.match(/^\s*/)[0].length;
      if (line.trim() && indent <= itemIndent && /^\s*-\s+/.test(line)) break;
      const expect = line.match(/^(\s*expect:\s*)(["'])(-?\d+(?:\.\d+)?)(\2\s*)$/);
      if (expect) {
        lines[j] = expect[1] + expect[3];
        break;
      }
    }
  }
  return lines.join("\n");
}

export function buildConvertArgs({ sourceType, sourcePath, outputDir, format }) {
  const fromFlag = sourceType === "postman" ? "--from-postman" : sourceType === "curl" ? "--from-curl" : sourceType === "json" ? "--from-json" : sourceType === "yaml" ? "--from-yaml" : null;
  if (!fromFlag) throw new Error("Source type must be postman, curl, json, or yaml.");
  const toFlag = format === "yaml" ? "--to-yaml" : format === "json" ? "--to-json" : null;
  if (!toFlag) throw new Error("Output format must be yaml or json.");
  if (typeof sourcePath !== "string" || !sourcePath || typeof outputDir !== "string" || !outputDir) {
    throw new Error("Conversion input and output paths are required.");
  }
  return ["convert", fromFlag, toFlag, "--output-dir", outputDir, sourcePath];
}

async function convertSourceWithHrp(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid conversion request.");
  const { sourceType, format } = input;
  if (!["postman", "curl", "json", "yaml"].includes(sourceType)) throw new Error("Source type must be Postman, cURL, HttpRunner JSON, or HttpRunner YAML.");
  if (!["yaml", "json"].includes(format)) throw new Error("Output format must be yaml or json.");
  if (sourceType === "json" || sourceType === "yaml") {
    if (typeof input.testcase !== "string" || !input.testcase.trim()) throw new Error("Choose an existing HttpRunner testcase in the workspace.");
    const resolved = await workspaceFile(input.testcase);
    const extension = path.extname(resolved.safe).toLowerCase();
    if ((sourceType === "json" && extension !== ".json") || (sourceType === "yaml" && ![".yaml", ".yml"].includes(extension))) {
      throw new Error("The selected testcase extension does not match its source format.");
    }
    const stat = await import("node:fs/promises").then(fs => fs.stat(resolved.absolute));
    if (stat.size > 5 * 1024 * 1024) throw new Error("Source testcase exceeds the 5 MiB limit.");
    input = { ...input, content: await readFile(resolved.absolute, "utf8"), name: path.basename(resolved.safe, extension) };
  }
  if (typeof input.content !== "string" || !input.content.trim()) throw new Error("Provide source content to convert.");
  if (Buffer.byteLength(input.content, "utf8") > 5 * 1024 * 1024) throw new Error("Source content exceeds the 5 MiB limit.");
  if (sourceType === "postman") {
    let collection;
    try { collection = JSON.parse(input.content); } catch { throw new Error("Postman Collection must be valid JSON."); }
    if (!collection || typeof collection !== "object" || !Array.isArray(collection.item) || collection.item.length === 0) {
      throw new Error("Postman Collection must contain a non-empty item array.");
    }
  } else if (sourceType === "curl") {
    if (input.content.includes("\\\n") || input.content.includes("\\\r\n")) {
      throw new Error("Use one complete cURL command per line; shell continuation lines are not supported.");
    }
    const commands = input.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!commands.length || commands.some(line => !/^curl(?:\s|$)/i.test(line))) {
      throw new Error("Each non-empty line must be a complete cURL command beginning with curl.");
    }
  }

  const executable = await resolveHrpExecutable();
  if (!executable) throw new Error("应用内置 HttpRunner 运行时未就绪，无法转换。");
  const rawName = typeof input.name === "string" ? input.name : "";
  const name = rawName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64) || ({ postman: "postman_collection", curl: "curl_commands", json: "httprunner_json", yaml: "httprunner_yaml" }[sourceType]);
  const extension = sourceType === "postman" || sourceType === "json" ? ".json" : sourceType === "yaml" ? ".yaml" : ".curl";
  const directory = await mkdtemp(path.join(tmpdir(), "httprunner-convert-"));
  try {
    const outputDir = path.join(directory, "out");
    await mkdir(outputDir, { recursive: true });
    const sourcePath = path.join(directory, name + extension);
    await writeFile(sourcePath, input.content, { encoding: "utf8", flag: "wx" });
    const args = buildConvertArgs({ sourceType, sourcePath, outputDir, format });
    const childEnv = { ...process.env, NO_COLOR: "1" };
    const zoneinfoPath = path.join(path.dirname(executable), "zoneinfo.zip");
    try { await access(zoneinfoPath); childEnv.ZONEINFO = zoneinfoPath; } catch {}
    let stdout = "", stderr = "";
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, { cwd: directory, env: childEnv, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 30000);
      const append = (current, chunk) => (current + chunk.toString("utf8")).slice(-16000);
      child.stdout.on("data", chunk => { stdout = append(stdout, chunk); });
      child.stderr.on("data", chunk => { stderr = append(stderr, chunk); });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error("HttpRunner conversion timed out after 30 seconds."));
        if (code !== 0) return reject(new Error("HttpRunner conversion failed: " + (stderr || stdout || `exit code ${code}`)));
        resolve();
      });
    });
    const filename = name + "_test." + format;
    const outputPath = path.join(outputDir, filename);
    let result = await readFile(outputPath, "utf8");
    // HttpRunner v5.0.0-250818 emits quoted numeric status_code expectations
    // when converting JSON to YAML. Keep this field numeric so runtime assertions
    // compare an HTTP status number with a number (and avoid the upstream panic).
    if (sourceType === "json" && format === "yaml") result = preserveNumericStatusCodeExpectations(result);
    if (Buffer.byteLength(result, "utf8") > 5 * 1024 * 1024) throw new Error("Converted testcase exceeds the 5 MiB response limit.");
    return { sourceType, format, filename, content: result };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function validateTestcasePath(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("Choose a testcase file.");
  const portable = input.replace(/\\/g, "/");
  if (input.includes("\0") || path.isAbsolute(input) || path.win32.isAbsolute(input) || /^[a-zA-Z]:/.test(portable)) {
    throw new Error("Use a relative testcase path inside the workspace.");
  }
  const normalized = path.posix.normalize(portable);
  if (normalized === ".." || normalized.startsWith("../")) throw new Error("Path escapes the workspace.");
  if (![".yaml", ".yml", ".json"].includes(path.extname(normalized).toLowerCase())) {
    throw new Error("Only YAML and JSON HttpRunner testcase files can be run from this workspace.");
  }
  return normalized;
}

export function validateEnvironmentProfile(input) {
  if (input === undefined || input === null || input === "" || input === "default") return ".env";
  if (typeof input !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(input)) {
    throw new Error("Choose a valid environment profile name.");
  }
  return `.env.${input}`;
}

export async function listEnvironmentProfiles(workspace = WORKSPACE) {
  let entries = [];
  try { entries = await readdir(workspace, { withFileTypes: true }); } catch {}
  const profiles = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === ".env") profiles.push({ id: "default", label: "默认环境 (.env)" });
    else {
      const match = entry.name.match(/^\.env\.([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})$/);
      if (match) profiles.push({ id: match[1], label: match[1] });
    }
  }
  return profiles.sort((a, b) => a.id.localeCompare(b.id));
}

export function validateRunOptions(input = {}) {
  const options = {};
  if (input.caseTimeout !== undefined && input.caseTimeout !== null && input.caseTimeout !== "") {
    const timeout = Number(input.caseTimeout);
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 86400) {
      throw new Error("Case timeout must be a number greater than 0 and no more than 86400 seconds.");
    }
    options.caseTimeout = timeout;
  }
  if (input.proxyUrl !== undefined && input.proxyUrl !== null && input.proxyUrl !== "") {
    if (typeof input.proxyUrl !== "string" || input.proxyUrl.length > 2048) throw new Error("Proxy URL is invalid.");
    let parsed;
    try { parsed = new URL(input.proxyUrl); } catch { throw new Error("Proxy URL must be a valid http:// or https:// URL."); }
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
      throw new Error("Proxy URL must use http:// or https:// and must not embed credentials.");
    }
    options.proxyUrl = parsed.toString();
  }
  return options;
}

export function validateMcpConfigPath(input) {
  if (input === undefined || input === null || input === "") return "";
  if (typeof input !== "string" || input.length > 512 || input.includes("\0") || path.isAbsolute(input) || path.win32.isAbsolute(input) || /^[a-zA-Z]:/.test(input.split("\\").join("/"))) {
    throw new Error("MCP config must be a relative JSON file inside the workspace.");
  }
  const normalized = path.posix.normalize(input.split("\\").join("/"));
  if (normalized === ".." || normalized.startsWith("../") || path.posix.extname(normalized).toLowerCase() !== ".json") {
    throw new Error("MCP config must be a relative JSON file inside the workspace.");
  }
  return normalized;
}

export async function resolveMcpConfigPath(input, workspace = WORKSPACE) {
  const relative = validateMcpConfigPath(input);
  if (!relative) return "";
  const rootReal = await realpath(workspace);
  const candidate = path.resolve(rootReal, relative);
  const fileReal = await realpath(candidate);
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("MCP config resolves outside the workspace.");
  const fileStat = await import("node:fs/promises").then(fs => fs.stat(fileReal));
  if (!fileStat.isFile()) throw new Error("MCP config must be a regular JSON file.");
  if (fileStat.size > 1024 * 1024) throw new Error("MCP config JSON must not exceed 1 MiB.");
  let config;
  try {
    config = JSON.parse(await readFile(fileReal, "utf8"));
  } catch {
    throw new Error("MCP config must contain valid JSON.");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("MCP config JSON must be an object.");
  }
  return relative;
}

export function buildBoomArgs(_input) {
  throw new Error("当前内置 HttpRunner 5.0 源码版本未注册 hrp boom 命令，Workbench 暂不支持性能压测；请勿将此功能视为可用。");
}


export function validateScaffoldProjectName(input) {
  if (typeof input !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input)) {
    throw new Error("项目名称仅允许以字母或数字开头，且只包含字母、数字、下划线和连字符（最多 64 位）。");
  }
  return input;
}

export function buildScaffoldArgs(input) {
  const name = validateScaffoldProjectName(input?.name);
  return ["scaffold", "--empty", name];
}

async function createEmptyScaffold(input) {
  const args = buildScaffoldArgs(input);
  const name = args[2];
  const executable = await resolveHrpExecutable();
  if (!executable) throw new Error("应用内置 HttpRunner 运行时未就绪，无法创建项目。");
  const rootReal = await realpath(WORKSPACE);
  const destination = path.join(rootReal, name);
  try {
    await access(destination);
    throw new Error("目标项目目录已存在，请更换项目名称。");
  } catch (error) {
    if (error.message === "目标项目目录已存在，请更换项目名称。") throw error;
    if (error.code !== "ENOENT") throw error;
  }
  let stdout = "", stderr = "";
  const childEnv = { ...process.env, NO_COLOR: "1" };
  // Windows does not always ship a discoverable system tz database. The
  // bundled Go zoneinfo archive is checksum-verified with the runtime.
  const zoneinfoPath = path.join(path.dirname(executable), "zoneinfo.zip");
  try { await access(zoneinfoPath); childEnv.ZONEINFO = zoneinfoPath; } catch {}
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: rootReal, env: childEnv,
      shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 30000);
    const append = (current, chunk) => (current + chunk.toString("utf8")).slice(-16000);
    child.stdout.on("data", chunk => { stdout = append(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = append(stderr, chunk); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error("HttpRunner scaffold timed out after 30 seconds."));
      if (code !== 0) return reject(new Error("HttpRunner scaffold failed: " + (stderr || stdout || `exit code ${code}`)));
      resolve();
    });
  });
  const generatedReal = await realpath(destination);
  if (!generatedReal.startsWith(rootReal + path.sep)) throw new Error("Generated project resolves outside the workspace.");
  const entries = await readdir(generatedReal, { withFileTypes: true });
  if (!entries.length) throw new Error("HttpRunner scaffold completed but generated an empty directory.");
  return { name, path: name, files: entries.map(entry => entry.name).sort(), output: (stdout + stderr).slice(-16000) };
}

export function buildHrpArgs(input) {
  const testcase = validateTestcasePath(input.testcase);
  const options = validateRunOptions(input);
  const mcpConfig = validateMcpConfigPath(input.mcpConfig);
  const args = ["run", testcase, "--log-json"];
  if (input.genHtmlReport === true) args.push("--gen-html-report");
  if (input.saveTests === true) args.push("--save-tests");
  if (input.continueOnFailure === true) args.push("--continue-on-failure");
  if (input.httpStat === true) args.push("--http-stat");
  if (input.logRequestsOff === true) args.push("--log-requests-off");
  if (input.logPlugin === true) args.push("--log-plugin");
  if (input.enableAutoPopupHandler === true) args.push("--enable-auto-popup-handler");
  if (options.caseTimeout !== undefined) args.push("--case-timeout", String(options.caseTimeout));
  if (options.proxyUrl) args.push("--proxy-url", options.proxyUrl);
  if (mcpConfig) args.push("--mcp-config", mcpConfig);
  return args;
}

async function workspaceFile(relative) {
  const safe = validateTestcasePath(relative);
  const candidate = path.resolve(WORKSPACE, safe);
  const rootReal = await realpath(WORKSPACE);
  const fileReal = await realpath(candidate);
  if (!fileReal.startsWith(rootReal + path.sep)) throw new Error("Resolved testcase is outside the workspace.");
  await access(fileReal);
  return { safe, absolute: fileReal };
}

async function listTestcases(dir = WORKSPACE, depth = 0) {
  if (depth > 5) return [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const output = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || ["node_modules", ".git", "dist", "build", "venv"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) output.push(...await listTestcases(full, depth + 1));
    else if (entry.isFile() && [".yaml", ".yml", ".json"].includes(path.extname(entry.name).toLowerCase())) {
      output.push(path.relative(WORKSPACE, full).split(path.sep).join("/"));
    }
  }
  return output.sort();
}

function publish(run, type, payload = {}) {
  const event = { type, at: new Date().toISOString(), ...payload };
  run.events.push(event);
  if (run.events.length > 2000) run.events.shift();
  for (const client of run.clients) client.write(`data: ${JSON.stringify(event)}\n\n`);
}

function startRun(input) {
  if (activeRunId) throw new Error("A run is already active. Stop it before starting another.");
  const args = input.mode === "boom" ? buildBoomArgs(input) : buildHrpArgs(input);
  const envFile = validateEnvironmentProfile(input.environmentProfile);
  const id = crypto.randomUUID();
  const run = { id, status: "starting", args, events: [], clients: new Set(), startedAt: new Date().toISOString(), process: null };
  runs.set(id, run);
  activeRunId = id;
  publish(run, "status", { status: "starting", args });
  Promise.all([
    workspaceFile(input.testcase),
    resolveMcpConfigPath(input.mcpConfig),
    resolveHrpExecutable(),
    access(path.join(WORKSPACE, envFile)).then(() => envFile).catch(() => {
      if (input.environmentProfile && input.environmentProfile !== "default") {
        throw new Error(`Environment profile not found: ${envFile}`);
      }
      return "";
    })
  ]).then(async ([{ absolute }, mcpConfig, executable, selectedEnvFile]) => {
    if (run.finishedAt || run.status === "cancelled") return;
    if (!executable) throw new Error(`Bundled HttpRunner runtime is missing: ${path.join(RUNTIME_DIR, HRP_NAME)}. Repair or reinstall the application runtime.`);
    const relative = path.relative(WORKSPACE, absolute);
    const childEnv = { ...process.env, NO_COLOR: "1" };
    if (selectedEnvFile) childEnv.HRP_ENV_FILE = selectedEnvFile;
    else delete childEnv.HRP_ENV_FILE;
    const zoneinfoPath = path.join(path.dirname(executable), "zoneinfo.zip");
    try { await access(zoneinfoPath); childEnv.ZONEINFO = zoneinfoPath; } catch {}
    const child = spawn(executable, [...args.slice(0, 2), relative, ...args.slice(2)], {
      cwd: WORKSPACE,
      env: childEnv,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    run.process = child;
    run.status = "running";
    publish(run, "status", { status: "running", args });
    const stream = (source, chunk) => publish(run, "log", { stream: source, text: chunk.toString("utf8") });
    child.stdout.on("data", chunk => stream("stdout", chunk));
    child.stderr.on("data", chunk => stream("stderr", chunk));
    child.on("error", error => {
      run.status = "failed";
      publish(run, "error", { message: error.message, code: "HRP_START_FAILED" });
      finishRun(run, null, error.message);
    });
    child.on("close", (code, signal) => {
      if (run.status === "cancelled") return finishRun(run, code, signal);
      run.status = code === 0 ? "succeeded" : "failed";
      publish(run, "status", { status: run.status, exitCode: code, signal });
      finishRun(run, code, signal);
    });
  }).catch(error => {
    run.status = "failed";
    publish(run, "error", { message: error.message, code: error.message.includes("Bundled HttpRunner runtime is missing") ? "RUNTIME_NOT_READY" : "INVALID_TESTCASE" });
    finishRun(run, null, error.message);
  });
  return run;
}

function finishRun(run, code, signal) {
  if (run.finishedAt) return;
  run.finishedAt = new Date().toISOString();
  run.exitCode = code;
  run.signal = signal;
  if (activeRunId === run.id) activeRunId = null;
  publish(run, "complete", { status: run.status, exitCode: code, signal, finishedAt: run.finishedAt });
  for (const client of run.clients) client.end();
  run.clients.clear();
}

const MCP_CONFIRMATION_REQUIRED = new Set([
  "app_install",
  "app_uninstall",
  "app_clear",
  "app_terminate",
]);

export function requiresMcpConfirmation(toolName) {
  return MCP_CONFIRMATION_REQUIRED.has(toolName);
}

export function validateMcpConfirmation(toolName, confirmed) {
  if (requiresMcpConfirmation(toolName) && confirmed !== true) {
    throw new Error(`MCP tool "${toolName}" requires explicit user confirmation.`);
  }
  return true;
}

async function startMcpService() {
  if (mcpClient?.status.running) return { ...mcpClient.status, tools: mcpClient.tools };
  if (mcpStarting) return mcpStarting;
  mcpStarting = (async () => {
    const executable = await resolveHrpExecutable();
    if (!executable) throw new Error("应用内置 HttpRunner 运行时未就绪，无法启动 MCP 服务。");
    const childEnv = { ...process.env, NO_COLOR: "1" };
    const zoneinfoPath = path.join(path.dirname(executable), "zoneinfo.zip");
    try { await access(zoneinfoPath); childEnv.ZONEINFO = zoneinfoPath; } catch {}
    mcpStderr = "";
    const client = new McpStdioClient({
      executable, cwd: WORKSPACE, env: childEnv,
      onStderr: chunk => { mcpStderr = (mcpStderr + chunk).slice(-32768); }
    });
    mcpClient = client;
    try {
      const result = await client.start();
      return { ...client.status, serverInfo: result.serverInfo, tools: result.tools, stderr: mcpStderr };
    } catch (error) {
      mcpClient = null;
      throw new Error(error.message + (mcpStderr ? "\\n" + mcpStderr.slice(-2000) : ""));
    }
  })();
  try { return await mcpStarting; } finally { mcpStarting = null; }
}

let mcpStopping = null;
export async function stopMcpService() {
  if (mcpStopping) return mcpStopping;
  mcpStopping = (async () => {
    if (mcpStarting) await mcpStarting.catch(() => {});
    const client = mcpClient;
    mcpClient = null;
    if (client) await client.stop();
    return { running: false };
  })();
  try { return await mcpStopping; } finally { mcpStopping = null; }
}

async function getHrpStatus() {
  const executable = await resolveHrpExecutable();
  if (!executable) return {
    available: false, bundled: true,
    message: "应用内置 HttpRunner 运行时未就绪；请修复或重新安装应用。无需单独安装 Python 或全局 hrp。"
  };
  const childEnv = { ...process.env };
  const zoneinfoPath = path.join(path.dirname(executable), "zoneinfo.zip");
  try { await access(zoneinfoPath); childEnv.ZONEINFO = zoneinfoPath; } catch {}
  return await new Promise(resolve => {
    const child = spawn(executable, ["--version"], { cwd: WORKSPACE, env: childEnv, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => { child.kill(); resolve({ available: false, bundled: true, executable, message: "HttpRunner 版本检查超时" }); }, 4000);
    child.stdout.on("data", c => output += c.toString());
    child.stderr.on("data", c => output += c.toString());
    child.on("error", error => { clearTimeout(timer); resolve({ available: false, bundled: true, executable, message: error.message }); });
    child.on("close", code => { clearTimeout(timer); resolve({ available: code === 0, bundled: true, executable, version: output.trim(), message: code === 0 ? "" : output.trim() || `hrp exited with code ${code}` }); });
  });
}

const server = http.createServer(async (req, res) => {
  if (!isLocalRequest(req)) return json(res, 403, { error: "Localhost requests only." });
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/api/reports") {
      return json(res, 200, { runs: await listReportRuns(WORKSPACE) });
    }
    const reportArtifactMatch = url.pathname.match(/^\/api\/reports\/(\d{14})\/artifacts\/(.+)$/);
    if (req.method === "GET" && reportArtifactMatch) {
      const artifactPath = decodeURIComponent(reportArtifactMatch[2]);
      const artifact = await resolveReportArtifact(WORKSPACE, reportArtifactMatch[1], artifactPath);
      const data = await readFile(artifact.path);
      const headers = {
        "content-type": artifact.contentType,
        "content-length": String(data.length),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      };
      if (artifact.contentType.startsWith("text/html")) {
        headers["content-security-policy"] = "sandbox allow-scripts; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:";
      } else if (artifact.contentType === "application/octet-stream" || artifact.contentType === "application/zip" || artifact.contentType === "application/pdf") {
        headers["content-disposition"] = `attachment; filename="${artifact.name.replace(/[^a-zA-Z0-9._-]/g, "_")}"`;
      }
      res.writeHead(200, headers);
      return res.end(data);
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const [hrp, files, environmentProfiles] = await Promise.all([getHrpStatus(), listTestcases(), listEnvironmentProfiles()]);
      return json(res, 200, { app: "httprunner-harness Workbench", workspace: WORKSPACE, hrp, files, environmentProfiles, activeRunId });
    }
    if (req.method === "GET" && url.pathname === "/api/browser/status") {
      return json(res, 200, await inspectBrowserAgent());
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/status") {
      return json(res, 200, { ...(mcpClient?.status || { running: false, toolCount: 0 }), stderr: mcpStderr });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/start") {
      const result = await startMcpService();
      return json(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/stop") {
      return json(res, 200, await stopMcpService());
    }
    if (req.method === "GET" && url.pathname === "/api/mcp/tools") {
      if (!mcpClient?.status.running) return json(res, 409, { error: "MCP 服务尚未启动。" });
      return json(res, 200, { tools: mcpClient.tools, serverInfo: mcpClient.serverInfo });
    }
    if (req.method === "POST" && url.pathname === "/api/mcp/tools/call") {
      if (!mcpClient?.status.running) return json(res, 409, { error: "MCP 服务尚未启动。" });
      const body = await readJson(req, 1024 * 1024 + 4096);
      const call = validateMcpToolCall(body, mcpClient.tools);
      validateMcpConfirmation(call.name, body.confirmed);
      const result = await mcpClient.callTool(call);
      return json(res, 200, { result });
    }
    if (req.method === "POST" && url.pathname === "/api/har/preview") {
      const body = await readJson(req, 128 * 1024 * 1024);
      const entries = parseHarDocument(body.har);
      return json(res, 200, { entries, count: entries.length });
    }
    if (req.method === "POST" && url.pathname === "/api/har/convert") {
      const body = await readJson(req, 128 * 1024 * 1024);
      const result = buildHarTestcase(body.har, body.selectedIndices, { format: body.format, name: body.name || "HAR imported testcases", redactSensitiveHeaders: body.redactSensitiveHeaders !== false });
      return json(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/convert") {
      const body = await readJson(req, 12 * 1024 * 1024);
      return json(res, 200, await convertSourceWithHrp(body));
    }
    if (req.method === "POST" && url.pathname === "/api/scaffold/empty") {
      const body = await readJson(req, 4096);
      return json(res, 201, await createEmptyScaffold(body));
    }
    if (req.method === "POST" && url.pathname === "/api/runs") {
      const body = await readJson(req);
      const run = startRun(body);
      return json(res, 202, { id: run.id, status: run.status });
    }
    const eventMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/events$/i);
    if (req.method === "GET" && eventMatch) {
      const run = runs.get(eventMatch[1]);
      if (!run) return json(res, 404, { error: "Run not found." });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      for (const event of run.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (!run.finishedAt) {
        run.clients.add(res);
        req.on("close", () => run.clients.delete(res));
      } else res.end();
      return;
    }
    const cancelMatch = url.pathname.match(/^\/api\/runs\/([0-9a-f-]+)\/cancel$/i);
    if (req.method === "POST" && cancelMatch) {
      const run = runs.get(cancelMatch[1]);
      if (!run || run.finishedAt) return json(res, 404, { error: "Active run not found." });
      run.status = "cancelled";
      publish(run, "status", { status: "cancelled" });
      if (run.process) run.process.kill();
      else finishRun(run, null, "cancelled before process start");
      return json(res, 200, { id: run.id, status: run.status });
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(await (await import("node:fs/promises")).readFile(path.join(WEB_ROOT, "index.html")));
    }
    return json(res, 404, { error: "Not found." });
  } catch (error) {
    return json(res, 400, { error: error.message || "Request failed." });
  }
});

const stopMcpOnServerClose = bindMcpShutdown(server, stopMcpService);

export function configureWorkbench({ port, workspace } = {}) {
  if (server.listening) throw new Error("Stop the Workbench server before reconfiguring it.");
  if (port !== undefined) PORT = Number(port);
  if (workspace) WORKSPACE = path.resolve(workspace);
}

export function listen() {
  server.listen(PORT, HOST, () => {
    console.log(`httprunner-harness Workbench: http://${HOST}:${PORT}`);
    console.log(`Workspace: ${WORKSPACE}`);
    console.log("HttpRunner runtime: application-managed bundled runtime");
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  listen();
  const shutdown = async () => {
    await stopMcpOnServerClose();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => { void shutdown().finally(() => process.exit(0)); });
  }
}