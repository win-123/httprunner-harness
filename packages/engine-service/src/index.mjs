import { StringDecoder } from "node:string_decoder";
import path from "node:path";
export const HTTPRUNNER_COMMANDS = Object.freeze([
  { name: "adb", category: "mobile", execution: "oneshot", description: "Run HttpRunner Android device-management utilities." },
  { name: "build", category: "project", execution: "oneshot", description: "Build HttpRunner Python plugin assets." },
  { name: "boom", category: "performance", execution: "oneshot", description: "Run YAML/JSON API testcases as Boomer load tests." },
  { name: "completion", category: "cli", execution: "oneshot", description: "Generate shell command completion scripts." },
  { name: "convert", category: "conversion", execution: "oneshot", description: "Convert supported testcase formats." },
  { name: "help", category: "cli", execution: "oneshot", description: "Display HttpRunner command help." },
  { name: "ios", category: "mobile", execution: "oneshot", description: "Run HttpRunner iOS device-management utilities." },
  { name: "mcp-server", category: "mcp", execution: "managed-service", description: "Start the upstream UI automation MCP server." },
  { name: "mcphost", category: "mcp", execution: "managed-service", description: "Start an interactive MCP host session or export tools with --dump." },
  { name: "pytest", category: "testing", execution: "oneshot", description: "Run HttpRunner through the pytest integration." },
  { name: "report", category: "reporting", execution: "oneshot", description: "Generate a report from execution data." },
  { name: "run", category: "testing", execution: "oneshot", description: "Run API and supported automation testcases." },
  { name: "server", category: "service", execution: "managed-service", description: "Start the HttpRunner service." },
  { name: "startproject", category: "project", execution: "oneshot", description: "Generate HttpRunner project scaffolding." },
  { name: "wiki", category: "documentation", execution: "oneshot", description: "Use HttpRunner documentation commands." },
]);
const ONE_SHOT_COMMANDS = new Set(["adb", "boom", "build", "completion", "convert", "help", "ios", "pytest", "report", "run", "startproject", "wiki"]);
const HTTPRUNNER_COMMAND_ALIASES = Object.freeze({ scaffold: "startproject" });
export function listHttpRunnerCommands() { return HTTPRUNNER_COMMANDS.map(command => ({ ...command, available: ONE_SHOT_COMMANDS.has(command.name) })); }
export class HttpRunnerEngineService {
  constructor({ runtimeManager, pythonRuntimeManager, resolveProjectPythonEnvironment, acquireProjectPythonEnvironmentLease, requiresPythonRuntime, defaultTimeoutMs = 30 * 60 * 1000, terminationGraceMs = 3000 } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    if (!Number.isFinite(terminationGraceMs) || terminationGraceMs < 1) throw new RangeError("terminationGraceMs must be a positive finite number.");
    this.runtimeManager = runtimeManager;
    this.pythonRuntimeManager = pythonRuntimeManager || null;
    this.resolveProjectPythonEnvironment = typeof resolveProjectPythonEnvironment === "function" ? resolveProjectPythonEnvironment : null;
    this.acquireProjectPythonEnvironmentLease = typeof acquireProjectPythonEnvironmentLease === "function" ? acquireProjectPythonEnvironmentLease : null;
    this.requiresPythonRuntime = typeof requiresPythonRuntime === "function" ? requiresPythonRuntime : null;
    this.defaultTimeoutMs = defaultTimeoutMs; this.terminationGraceMs = terminationGraceMs;
  }
  async executeCommand(command, args = [], options = {}) {
    const resolvedCommand = HTTPRUNNER_COMMAND_ALIASES[command] ?? command;
    if (!Array.isArray(args) || args.length > 128 || args.some(value => typeof value !== "string" || value.includes("\0") || value.length > 8192)) throw new TypeError("HttpRunner command arguments must be an array of at most 128 safe strings.");
    // mcphost is normally interactive and therefore uses the managed-service
    // lifecycle. Its upstream --dump mode initializes MCP servers, exports the
    // discovered tools, and exits; route that finite invocation through the
    // normal managed runtime process executor instead of rejecting it as an
    // interactive service.
    const oneShotInvocation = ONE_SHOT_COMMANDS.has(resolvedCommand)
      || (resolvedCommand === "mcphost" && args.includes("--dump"));
    if (!oneShotInvocation) {
      const entry = HTTPRUNNER_COMMANDS.find(item => item.name === resolvedCommand);
      if (!entry) throw new Error(`Unknown HttpRunner command: "${command}".`);
      throw new Error(`HttpRunner command "${command}" requires managed-service execution.`);
    }
    if (options.signal?.aborted) return { status: "cancelled", exitCode: null, signal: null };
    // The Go runner handles ordinary YAML/JSON API cases without Python.
    // Only Python-oriented CLI commands, or run projects with debugtalk.py,
    // initialize the managed interpreter and project dependency environment.
    const pythonPluginCommands = new Set(["build", "pytest", "startproject"]);
    const usesPythonRuntime = pythonPluginCommands.has(resolvedCommand)
      || (resolvedCommand === "run" && this.requiresPythonRuntime
        ? await this.requiresPythonRuntime(options.cwd, args)
        : false);
    // A detected Python plugin must never silently fall back to Go-only execution.
    // Keep the legacy runtimeManager.pythonVenvPath path for existing embedders.
    if (resolvedCommand === "run" && usesPythonRuntime && !this.pythonRuntimeManager
      && !(typeof this.runtimeManager.pythonVenvPath === "string" && this.runtimeManager.pythonVenvPath)) {
      throw new Error("This testcase project contains debugtalk.py, but the managed Python runtime is unavailable.");
    }
    let executionOptions = options;
    let usageLease = null;
    let pythonVenvPath = this.runtimeManager.pythonVenvPath;
    let pythonExecution = null;
    if (usesPythonRuntime && this.pythonRuntimeManager) {
      const managedPython = await this.pythonRuntimeManager.initialize();
      if (!managedPython || [managedPython.executable, managedPython.binDir, managedPython.venvDir].some(value =>
        typeof value !== "string" || !value.trim() || value.includes("\\0"))) {
        throw new Error("Managed Python initialization returned invalid runtime paths.");
      }
      pythonVenvPath = managedPython.venvDir;
      pythonExecution = {
        source: "application-managed",
        executable: managedPython.executable,
        venvDir: managedPython.venvDir,
      };
      if (typeof options.cwd === "string" && this.acquireProjectPythonEnvironmentLease) {
        // Acquire the lease first: resolving a path and leasing it in separate
        // operations can select different dependency generations when a project
        // changes requirements while a command is starting.
        usageLease = await this.acquireProjectPythonEnvironmentLease(options.cwd);
        const projectVenvPath = usageLease?.venvDir ?? null;
        if (projectVenvPath !== null) {
          if (typeof projectVenvPath !== "string" || !path.isAbsolute(projectVenvPath) || projectVenvPath.includes("\0")
            || typeof usageLease.release !== "function") {
            await usageLease?.release?.();
            throw new Error("Project Python environment lease returned invalid runtime paths.");
          }
          pythonVenvPath = projectVenvPath;
          pythonExecution = {
            source: "project",
            executable: path.join(projectVenvPath, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python"),
            venvDir: projectVenvPath,
          };
        }
      } else if (this.resolveProjectPythonEnvironment && typeof options.cwd === "string") {
        const projectVenvPath = await this.resolveProjectPythonEnvironment(options.cwd);
        if (projectVenvPath !== null && projectVenvPath !== undefined) {
          if (typeof projectVenvPath !== "string" || !path.isAbsolute(projectVenvPath) || projectVenvPath.includes("\0")) {
            throw new Error("Project Python environment resolver returned an invalid virtual environment path.");
          }
          pythonVenvPath = projectVenvPath;
          pythonExecution = {
            source: "project",
            executable: path.join(projectVenvPath, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python"),
            venvDir: projectVenvPath,
          };
        }
      }
      const basePath = options.env?.PATH ?? process.env.PATH ?? "";
      const originalOnState = options.onState ?? (() => {});
      executionOptions = {
        ...options,
        env: {
          ...options.env,
          PATH: [managedPython.binDir, basePath].filter(Boolean).join(path.delimiter),
          HTTPRUNNER_MANAGED_PYTHON: managedPython.executable,
        },
        releaseProjectPythonEnvironmentLease: usageLease ? usageLease.release : undefined,
        onState: state => originalOnState({
          ...state,
          command: resolvedCommand,
          cwd: options.cwd ?? null,
          python: pythonExecution,
        }),
      };
    }
    if (options.signal?.aborted) {
      await usageLease?.release?.();
      return { status: "cancelled", exitCode: null, signal: null };
    }
    const commandArgs = usesPythonRuntime && typeof pythonVenvPath === "string" && pythonVenvPath
      ? ["--venv", pythonVenvPath, resolvedCommand, ...args]
      : [resolvedCommand, ...args];
    try { return await this.execute(commandArgs, executionOptions); }
    catch (error) { await usageLease?.release?.(); throw error; }
  }
  async execute(args, { cwd, env, signal, timeoutMs = this.defaultTimeoutMs, onOutput = () => {}, onState = () => {}, releaseProjectPythonEnvironmentLease } = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some(value => typeof value !== "string" || value.includes("\0"))) throw new TypeError("HttpRunner command arguments must be a non-empty string array.");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new RangeError("timeoutMs must be a positive finite number.");
    if (signal?.aborted) return { status: "cancelled", exitCode: null, signal: null };
    const child = await this.runtimeManager.spawnHrp(args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let settled = false, timedOut = false, processExited = false, abortListener, timer, terminationTimer, leaseReleased = false;
    const releaseLease = async () => {
      if (leaseReleased) return;
      leaseReleased = true;
      await releaseProjectPythonEnvironmentLease?.();
    };
    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (terminationTimer) clearTimeout(terminationTimer);
        if (signal && abortListener) signal.removeEventListener("abort", abortListener);
      };
      const finish = result => { if (settled) return; settled = true; cleanup(); Promise.resolve(releaseLease()).then(() => resolve(result), reject); };
      const fail = error => { if (settled) return; settled = true; cleanup(); Promise.resolve(releaseLease()).then(() => reject(error), releaseError => reject(new AggregateError([error, releaseError], "HttpRunner execution failed and its project Python lease could not be released."))); };
      const stop = () => {
        if (settled || processExited || child.exitCode !== null && child.exitCode !== undefined) return;
        const isBoomerCommand = args[0] === "boom";
        if (isBoomerCommand && child.stdin && !child.stdin.destroyed) {
          try { child.stdin.write("HTTPRUNNER_HARNESS_STOP\n"); }
          catch { try { child.kill("SIGTERM"); } catch {} }
        } else if (!child.killed) {
          try { child.kill("SIGTERM"); }
          catch { try { child.kill("SIGKILL"); } catch {} }
        }
        if (!terminationTimer) {
          terminationTimer = setTimeout(() => {
            if (settled || child.exitCode !== null && child.exitCode !== undefined) return;
            try { child.kill("SIGKILL"); } catch {}
          }, isBoomerCommand ? Math.max(this.terminationGraceMs, 7000) : this.terminationGraceMs);
        }
      };
      onState({ status: "running", pid: child.pid ?? null });
      for (const [stream, source] of [["stdout", child.stdout], ["stderr", child.stderr]]) {
        if (!source) continue;
        const decoder = new StringDecoder("utf8");
        source.on("data", chunk => {
          const text = decoder.write(chunk);
          if (text) onOutput({ stream, text });
        });
        source.once("end", () => {
          const text = decoder.end();
          if (text) onOutput({ stream, text });
        });
      }
      child.once("error", fail);
      // "exit" precedes "close": the latter waits for stdio to drain. Once the
      // process has exited, that drain period must not be reported as a timeout.
      child.once("exit", () => {
        processExited = true;
        if (timer) { clearTimeout(timer); timer = null; }
        if (terminationTimer) { clearTimeout(terminationTimer); terminationTimer = null; }
      });
      child.once("close", (code, childSignal) => { const status = timedOut ? "timed_out" : signal?.aborted ? "cancelled" : code === 0 ? "succeeded" : "failed"; finish({ status, exitCode: code, signal: childSignal }); });
      abortListener = stop; signal?.addEventListener("abort", abortListener, { once: true }); if (signal?.aborted) stop();
      timer = setTimeout(() => {
        if (settled || processExited || child.exitCode !== null && child.exitCode !== undefined) return;
        timedOut = true;
        stop();
      }, timeoutMs);
    });
  }
}


function normalizeLocalHealthUrl(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) throw new TypeError("Health URL must be a local HTTP URL.");
  let parsed;
  try { parsed = new URL(value); } catch { throw new TypeError("Health URL must be a valid local HTTP URL."); }
  if (parsed.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || parsed.username || parsed.password) {
    throw new TypeError("Health URL must be a localhost HTTP URL without credentials.");
  }
  return parsed.toString();
}

export class HttpRunnerManagedService {
  constructor({ runtimeManager, command, args = [], healthUrl = null, shutdownTimeoutMs = 3000, onOutput = () => {} } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    if (!["server", "mcphost"].includes(command)) throw new TypeError("Only HttpRunner server and mcphost can be managed by this service.");
    if (!Array.isArray(args) || args.some(value => typeof value !== "string" || value.includes("\0"))) throw new TypeError("Managed service arguments must be safe strings.");
    if (!Number.isFinite(shutdownTimeoutMs) || shutdownTimeoutMs < 1) throw new RangeError("shutdownTimeoutMs must be a positive finite number.");
    if (typeof onOutput !== "function") throw new TypeError("onOutput must be a function.");
    this.runtimeManager = runtimeManager;
    this.command = command;
    this.args = [...args];
    if (command !== "server" && healthUrl) throw new TypeError("Health checks are only supported for HttpRunner server.");
    this.healthUrl = normalizeLocalHealthUrl(healthUrl);
    this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.onOutput = onOutput;
    this.child = null;
    this.state = "stopped";
    this.error = null;
    this.exitCode = null;
    this.exitSignal = null;
    this.stopPromise = null;
    this.failureDuringStop = false;
  }
  getStatus() {
    return { command: this.command, state: this.state, running: Boolean(this.child), pid: this.child?.pid ?? null, exitCode: this.exitCode, signal: this.exitSignal, error: this.error };
  }
  async checkReadiness({ timeoutMs = 1200 } = {}) {
    if (this.command !== "server") return { configured: false, ready: false, statusCode: null, error: "Health checks are only supported for HttpRunner server." };
    if (!this.healthUrl) return { configured: false, ready: false, statusCode: null, error: "No local health URL configured." };
    if (!this.child || this.state !== "running") return { configured: true, ready: false, statusCode: null, error: "HttpRunner server process is not running." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(this.healthUrl, { method: "GET", signal: controller.signal, redirect: "error" });
      return { configured: true, ready: response.ok, statusCode: response.status, error: response.ok ? null : "Health endpoint returned HTTP " + response.status + "." };
    } catch (error) {
      return { configured: true, ready: false, statusCode: null, error: error.name === "AbortError" ? "Health check timed out." : error.message };
    } finally { clearTimeout(timer); }
  }
  sendInput(text) {
    if (this.command !== "mcphost") throw new Error("Interactive input is only supported for mcphost.");
    if (typeof text !== "string" || !text.trim() || text.length > 16384 || text.includes("\0")) throw new TypeError("mcphost input must be a non-empty safe string of at most 16384 characters.");
    if (!this.child || this.child.stdin?.writable !== true) throw new Error("mcphost is not accepting input.");
    this.child.stdin.write(text.endsWith("\n") ? text : text + "\n");
    return this.getStatus();
  }
  async start({ cwd, env } = {}) {
    if (this.child || this.state === "starting" || this.state === "stopping") throw new Error("HttpRunner " + this.command + " service is already active.");
    this.state = "starting";
    this.error = null;
    this.failureDuringStop = false;
    this.exitCode = null;
    this.exitSignal = null;
    const operation = (async () => {
      let child;
      try {
        child = await this.runtimeManager.spawnHrp([this.command, ...this.args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      } catch (error) {
        this.state = "failed";
        this.error = error.message;
        throw error;
      }
      this.child = child;
      this.state = "running";
      for (const [stream, source] of [["stdout", child.stdout], ["stderr", child.stderr]]) {
        if (!source) continue;
        const decoder = new StringDecoder("utf8");
        let diagnosticBuffer = "";
        source.once("error", error => {
          if (this.child !== child) return;
          this.error = stream + " stream failed: " + error.message;
          this.failureDuringStop = true;
          this.state = "failed";
          try { child.kill("SIGTERM"); } catch {
            try { child.kill("SIGKILL"); } catch {}
          }
        });
        source.on("data", chunk => {
          const text = decoder.write(chunk);
          if (!text) return;
          this.onOutput({ command: this.command, stream, text });
          if (this.command === "server" && stream === "stderr") {
            diagnosticBuffer = (diagnosticBuffer + text).slice(-8192);
            const fatalBind = diagnosticBuffer.match(/HTTP server failed to start|listen tcp.*(?:bind|address already in use)/i);
            if (fatalBind && this.child === child && this.state === "running") {
              this.error = fatalBind[0].trim();
              this.failureDuringStop = true;
              this.state = "failed";
              try { child.kill("SIGTERM"); } catch {
                try { child.kill("SIGKILL"); } catch {}
              }
            }
          }
        });
        source.once("end", () => {
          const text = decoder.end();
          if (text) this.onOutput({ command: this.command, stream, text });
        });
      }
      child.once("error", error => {
        if (this.child !== child) return;
        this.error = error.message;
        this.failureDuringStop = true;
        this.state = "failed";
      });
      child.once("close", (code, signal) => {
        if (this.child !== child) return;
        this.child = null;
        this.exitCode = code;
        this.exitSignal = signal;
        if (this.state === "failed") {
          // A shutdown timeout is provisional until the child is actually reaped.
          // Preserve genuine stream/process failures, but reconcile a late close.
          if (!this.failureDuringStop) this.state = "stopped";
        } else if (this.state !== "stopping") {
          this.state = code === 0 ? "stopped" : "failed";
          if (this.state === "failed") {
            this.failureDuringStop = true;
            if (!this.error) this.error = "HttpRunner " + this.command + " exited (code " + code + ", signal " + signal + ").";
          }
        } else this.state = "stopped";
      });
      return this.getStatus();
    })();
    this.startPromise = operation;
    try { return await operation; }
    finally { if (this.startPromise === operation) this.startPromise = null; }
  }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    const operation = (async () => {
      if (this.startPromise) {
        try { await this.startPromise; } catch {}
      }
      if (!this.child) {
        if (this.state !== "failed") this.state = "stopped";
        return this.getStatus();
      }
      const child = this.child;
      const hadFailure = this.state === "failed";
      this.state = "stopping";
      return await new Promise(resolve => {
        let timer;
        const finish = () => {
          if (timer) clearTimeout(timer);
          if (this.child === child) this.child = null;
          this.state = hadFailure || this.failureDuringStop ? "failed" : "stopped";
          resolve(this.getStatus());
        };
        child.once("close", finish);
        try { child.kill("SIGTERM"); }
        catch (error) { this.error = error.message; }
        timer = setTimeout(() => {
          if (this.child !== child) return finish();
          try { child.kill("SIGKILL"); }
          catch (error) { this.error = error.message; }
          this.error = this.error || "HttpRunner " + this.command + " did not exit after SIGKILL.";
          this.state = "failed";
          resolve(this.getStatus());
        }, this.shutdownTimeoutMs);
      });
    })();
    this.stopPromise = operation.finally(() => { this.stopPromise = null; });
    return this.stopPromise;
  }
}

export { HttpRunnerManagedService as HttpRunnerServerService };

const MCP_PROTOCOL_VERSION = "2024-11-05";
const MCP_MAX_LINE_BYTES = 1024 * 1024;


function isMcpRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function validateMcpInputSchema(schema, path = "inputSchema", depth = 0) {
  if (!isMcpRecord(schema)) throw new Error("MCP tool " + path + " must be a JSON schema object.");
  if (depth > 64) throw new Error("MCP tool " + path + " exceeds the maximum schema depth.");
  const allowedTypes = ["object", "array", "integer", "number", "string", "boolean", "null"];
  if (schema.type !== undefined && !(typeof schema.type === "string" && allowedTypes.includes(schema.type))
    && !(Array.isArray(schema.type) && schema.type.length > 0 && schema.type.every(type => typeof type === "string" && allowedTypes.includes(type)))) throw new Error("MCP tool " + path + ".type is invalid.");
  if (schema.properties !== undefined) {
    if (!isMcpRecord(schema.properties)) throw new Error("MCP tool " + path + ".properties must be an object.");
    for (const [name, child] of Object.entries(schema.properties)) validateMcpInputSchema(child, path + ".properties." + name, depth + 1);
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(name => typeof name !== "string" || !name.trim()) || new Set(schema.required).size !== schema.required.length)) throw new Error("MCP tool " + path + ".required must be an array of unique non-empty strings.");
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") validateMcpInputSchema(schema.additionalProperties, path + ".additionalProperties", depth + 1);
  if (schema.items !== undefined) validateMcpInputSchema(schema.items, path + ".items", depth + 1);
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) throw new Error("MCP tool " + path + ".enum must be an array.");
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") throw new Error("MCP tool " + path + ".pattern must be a string.");
    try { new RegExp(schema.pattern); } catch { throw new Error("MCP tool " + path + ".pattern is invalid."); }
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) throw new Error("MCP tool " + path + "." + key + " must be a non-negative integer.");
  for (const key of ["minimum", "maximum"]) if (schema[key] !== undefined && (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) throw new Error("MCP tool " + path + "." + key + " must be a finite number.");
  for (const [minimum, maximum] of [["minLength", "maxLength"], ["minItems", "maxItems"], ["minimum", "maximum"]]) if (schema[minimum] !== undefined && schema[maximum] !== undefined && schema[minimum] > schema[maximum]) throw new Error("MCP tool " + path + " has inconsistent " + minimum + " and " + maximum + " constraints.");
}
export function normalizeMcpToolList(listed) {
  if (!Array.isArray(listed?.tools)) throw new Error("MCP server returned an invalid tools/list response.");
  const names = new Set();
  return listed.tools.map((tool, index) => {
    if (!isMcpRecord(tool)) throw new Error("MCP tools/list entry " + index + " must be an object.");
    if (typeof tool.name !== "string" || !tool.name.trim()) throw new Error("MCP tools/list entry " + index + " has an invalid tool name.");
    if (names.has(tool.name)) throw new Error("MCP tools/list contains duplicate tool name: " + tool.name);
    names.add(tool.name);
    if (tool.description !== undefined && typeof tool.description !== "string") throw new Error("MCP tool " + tool.name + " description must be a string.");
    const inputSchema = tool.inputSchema === undefined ? { type: "object", properties: {} } : tool.inputSchema;
    validateMcpInputSchema(inputSchema, "tool " + tool.name + " inputSchema");
    return { name: tool.name, description: tool.description ?? "", inputSchema };
  });
}

export class HttpRunnerMcpService {
  constructor({ runtimeManager, requestTimeoutMs = 15000, toolCallTimeoutMs = 120000, shutdownTimeoutMs = 3000, spawnArgs = ["mcp-server"], autoRestart = true, maxRestartAttempts = 3, restartDelayMs = 500, restartBackoffFactor = 2, restartStableMs = 30000, onProcessExit = () => {} } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 1) throw new RangeError("requestTimeoutMs must be a positive finite number.");
    if (!Number.isFinite(shutdownTimeoutMs) || shutdownTimeoutMs < 1) throw new RangeError("shutdownTimeoutMs must be a positive finite number.");
    if (!Number.isFinite(toolCallTimeoutMs) || toolCallTimeoutMs < 1) throw new RangeError("toolCallTimeoutMs must be a positive finite number.");
    if (typeof autoRestart !== "boolean") throw new TypeError("autoRestart must be a boolean.");
    if (typeof onProcessExit !== "function") throw new TypeError("onProcessExit must be a function.");
    if (!Number.isInteger(maxRestartAttempts) || maxRestartAttempts < 0 || maxRestartAttempts > 10) throw new RangeError("maxRestartAttempts must be an integer from 0 to 10.");
    if (!Number.isFinite(restartDelayMs) || restartDelayMs < 1) throw new RangeError("restartDelayMs must be a positive finite number.");
    if (!Number.isFinite(restartBackoffFactor) || restartBackoffFactor < 1 || restartBackoffFactor > 10) throw new RangeError("restartBackoffFactor must be between 1 and 10.");
    if (!Number.isFinite(restartStableMs) || restartStableMs < 1) throw new RangeError("restartStableMs must be a positive finite number.");
    this.runtimeManager = runtimeManager;
    this.onProcessExit = onProcessExit;
    this.requestTimeoutMs = requestTimeoutMs;
    this.toolCallTimeoutMs = toolCallTimeoutMs;
    this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.spawnArgs = [...spawnArgs];
    this.autoRestart = autoRestart;
    this.maxRestartAttempts = maxRestartAttempts;
    this.restartDelayMs = restartDelayMs;
    this.restartBackoffFactor = restartBackoffFactor;
    this.restartStableMs = restartStableMs;
    this.restartAttempts = 0;
    this.processGeneration = 0;
    this.restartTimer = null;
    this.stabilityTimer = null;
    this.child = null;
    this.spawnPromise = null;
    this.exitReconciliationPromise = null;
    this.exitReconciliationError = null;
    this.stopPromise = null;
    this.stopRequested = false;
    this.buffer = "";
    this.stdoutDecoder = null;
    this.stderrDecoder = null;
    this.nextId = 1;
    this.pending = new Map();
    this.state = "stopped";
    this.serverInfo = null;
    this.tools = [];
    this.toolListRevision = 0;
    this.toolListStale = false;
    this.toolListError = null;
    this.toolRefreshPromise = null;
    this.toolRefreshRequested = false;
    this.stderrTail = "";
  }
  getStatus() { return { state: this.state, running: Boolean(this.child), processGeneration: this.processGeneration, serverInfo: this.serverInfo, toolCount: this.tools.length, toolListRevision: this.toolListRevision, toolListStale: this.toolListStale, toolListError: this.toolListError, error: this.error || null, restartAttempts: this.restartAttempts, maxRestartAttempts: this.maxRestartAttempts }; }
  async start() {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    if (this.stabilityTimer) { clearTimeout(this.stabilityTimer); this.stabilityTimer = null; }
    if (this.child && this.state === "ready") return { ...this.getStatus(), tools: this.tools };
    if (this.exitReconciliationPromise) throw new Error("HttpRunner MCP process-exit reconciliation is still in progress.");
    if (this.exitReconciliationError) throw new Error("HttpRunner MCP process-exit reconciliation previously failed; recreate the managed service before restarting. " + this.exitReconciliationError);
    if (this.child || this.state === "starting" || this.state === "stopping" || this.spawnPromise) throw new Error("HttpRunner MCP server is already starting or stopping.");
    this.stopRequested = false;
    this.toolRefreshPromise = null;
    this.toolRefreshRequested = false;
    this.toolListStale = false;
    this.toolListError = null;
    this.processGeneration += 1;
    this.nextId = 1;
    this.state = "starting"; this.error = null;
    let spawnPromise;
    try {
      spawnPromise = this.runtimeManager.spawnHrp(this.spawnArgs, { stdio: ["pipe", "pipe", "pipe"] });
      this.spawnPromise = spawnPromise;
      const child = await spawnPromise;
      if (this.spawnPromise === spawnPromise) this.spawnPromise = null;
      this.child = child;
      this.stdoutDecoder = new StringDecoder("utf8");
      this.stderrDecoder = new StringDecoder("utf8");
      const handleStreamError = error => {
        if (this.child !== child) return;
        this.#fail(error, child);
        try { child.kill(); } catch {}
      };
      child.stdout?.once("error", handleStreamError);
      child.stderr?.once("error", handleStreamError);
      child.stdout?.on("data", chunk => this.#consume(chunk, child));
      child.stderr?.on("data", chunk => {
        const text = this.stderrDecoder.write(chunk);
        if (text) this.stderrTail = (this.stderrTail + text).slice(-8192);
      });
      child.stderr?.once("end", () => {
        const text = this.stderrDecoder?.end() || "";
        if (text) this.stderrTail = (this.stderrTail + text).slice(-8192);
        this.stderrDecoder = null;
      });
      child.once("error", error => this.#fail(error, child));
      child.once("close", (code, signal) => this.#closed(code, signal, child));
      const initialized = await this.#request("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: { listChanged: true } }, clientInfo: { name: "httprunner-harness", version: "0.2.0" } });
      if (initialized?.protocolVersion !== MCP_PROTOCOL_VERSION) throw new Error("invalid initialize response: MCP server negotiated an unsupported protocol version: " + String(initialized?.protocolVersion ?? "missing") + ".");
      if (!isMcpRecord(initialized.serverInfo) || typeof initialized.serverInfo.name !== "string" || !initialized.serverInfo.name.trim() || typeof initialized.serverInfo.version !== "string" || !initialized.serverInfo.version.trim()) throw new Error("invalid initialize response: MCP server returned invalid serverInfo metadata.");
      this.serverInfo = initialized.serverInfo;
      this.#notify("notifications/initialized", {});
      let normalizedTools;
      do {
        this.toolRefreshRequested = false;
        const listed = await this.#request("tools/list", {});
        normalizedTools = normalizeMcpToolList(listed);
      } while (this.toolRefreshRequested && this.child === child && this.state === "starting");
      this.tools = normalizedTools;
      this.state = "ready";
      this.stabilityTimer = setTimeout(() => { this.restartAttempts = 0; this.stabilityTimer = null; }, this.restartStableMs);
      this.stabilityTimer.unref?.();
      return { ...this.getStatus(), tools: this.tools };
    } catch (error) {
      if (this.spawnPromise === spawnPromise) this.spawnPromise = null;
      this.error = error.message;
      if (this.state !== "stopping") this.state = "failed";
      const shouldRecover = !this.stopRequested;
      await this.#stop(shouldRecover);
      if (this.exitReconciliationPromise) {
        try { await this.exitReconciliationPromise; } catch {}
      }
      if (shouldRecover && !this.stopRequested && !this.exitReconciliationError) {
        // A concurrent explicit stop must take precedence over recovery after
        // this internal failed-start cleanup has reaped the child.
        this.state = "failed";
        this.#scheduleRestart();
      }
      throw error;
    }
  }
  async callTool(name, argumentsValue = {}, options = {}) {
    if (this.state !== "ready") throw new Error("HttpRunner MCP server is not ready.");
    if (this.toolRefreshPromise || this.toolListStale) {
      const error = new Error(this.toolRefreshPromise
        ? "UIXT tool definitions are being refreshed. Wait for the updated tool list before calling again."
        : "UIXT tool definitions could not be confirmed. Refresh the tool list before calling again.");
      error.statusCode = 409;
      throw error;
    }
    if (options.expectedToolListRevision !== undefined && options.expectedToolListRevision !== this.toolListRevision) {
      const error = new Error("UIXT tool definitions changed. Refresh the tool list and review the updated arguments before calling again.");
      error.statusCode = 409;
      throw error;
    }
    if (typeof name !== "string" || !this.tools.some(tool => tool.name === name)) throw new Error("Unknown HttpRunner UIXT MCP tool.");
    validateMcpToolArguments(this.tools.find(tool => tool.name === name), argumentsValue);
    try {
      return await this.#request("tools/call", { name, arguments: argumentsValue }, this.child, this.toolCallTimeoutMs);
    } catch (error) {
      if (error.message.includes("timed out: tools/call")) {
        error.statusCode = 504;
        await this.stop();
      } else if (this.state === "stopping" || this.stopPromise) {
        // Keep the device-operation queue occupied until the canceled MCP process
        // has actually exited; otherwise a following operation could overlap it.
        await this.stop();
      }
      throw error;
    }
  }
  async refreshTools() {
    if (this.state !== "ready" || !this.child) throw new Error("HttpRunner MCP server is not ready.");
    const child = this.child;
    this.toolListStale = true;
    this.toolListError = null;
    try { return await this.#refreshTools(child); }
    catch (error) {
      if (this.child === child && this.state === "ready") {
        this.toolListStale = true;
        this.toolListError = error.message;
        this.error = "Unable to refresh MCP tools: " + error.message;
      }
      throw error;
    }
  }
  stop() { return this.#stop(false); }
  async #stop(preserveRestartIntent = false) {
    if (!preserveRestartIntent) this.stopRequested = true;
    if (this.stopPromise) return this.stopPromise;
    const operation = (async () => {
      if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
      if (this.stabilityTimer) { clearTimeout(this.stabilityTimer); this.stabilityTimer = null; }
      if (!this.child && this.spawnPromise) {
        try { await this.spawnPromise; } catch {}
      }
      const child = this.child;
      if (!child) {
        this.toolListStale = false;
        this.toolListError = null;
        this.toolRefreshRequested = false;
        this.state = "stopped";
        return this.getStatus();
      }
      this.state = "stopping";
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("HttpRunner MCP server stopped.")); }
    this.pending.clear();
    try { child.stdin?.end(); } catch {}
    const closed = await new Promise(resolve => {
      let settled = false, killTimer, finalTimer;
      const finish = didClose => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(finalTimer);
        child.off("close", onClose);
        resolve(didClose);
      };
      const onClose = () => finish(true);
      child.once("close", onClose);
      if (child.exitCode !== null && child.exitCode !== undefined) finish(true);
      else {
        killTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch {}
          finalTimer = setTimeout(() => finish(false), this.shutdownTimeoutMs);
        }, this.shutdownTimeoutMs);
        try { child.kill("SIGTERM"); }
        catch {
          try { child.kill("SIGKILL"); } catch {}
          finalTimer = setTimeout(() => finish(false), this.shutdownTimeoutMs);
        }
      }
    });
    if (!closed) {
      this.error = "HttpRunner MCP server did not confirm process exit after SIGKILL.";
      this.state = "failed";
      return this.getStatus();
    }
    if (this.child === child) this.child = null;
    this.tools = []; this.serverInfo = null; this.buffer = "";
      this.toolListStale = false;
      this.toolListError = null;
      this.toolRefreshRequested = false;
      this.state = "stopped";
      return this.getStatus();
    })();
    this.stopPromise = operation;
    try { return await operation; }
    finally { if (this.stopPromise === operation) this.stopPromise = null; }
  }
  #consume(chunk, child = this.child) {
    if (!child || this.child !== child) return;
    this.buffer += this.stdoutDecoder ? this.stdoutDecoder.write(chunk) : chunk.toString("utf8");
    if (Buffer.byteLength(this.buffer, "utf8") > MCP_MAX_LINE_BYTES && !this.buffer.includes("\n")) {
      this.#fail(new Error("MCP stdio message exceeds the 1 MB limit."), child); child.kill(); return;
    }
    while (true) {
      const newline = this.buffer.indexOf("\n"); if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim(); this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, "utf8") > MCP_MAX_LINE_BYTES) { this.#fail(new Error("MCP stdio message exceeds the 1 MB limit."), child); child.kill(); return; }
      let message;
      try { message = JSON.parse(line); } catch { this.#fail(new Error("HttpRunner MCP server emitted invalid JSON-RPC on stdout."), child); child.kill(); return; }
      if (!isMcpRecord(message) || message.jsonrpc !== "2.0") {
        this.#fail(new Error("HttpRunner MCP server emitted an invalid JSON-RPC envelope."), child); child.kill(); return;
      }
      if (message.method !== undefined) {
        if (typeof message.method !== "string" || message.id !== undefined) {
          this.#fail(new Error("HttpRunner MCP server emitted an unsupported JSON-RPC request or notification."), child); child.kill(); return;
        }
      } else {
        const hasResult = Object.hasOwn(message, "result");
        const hasError = Object.hasOwn(message, "error");
        if (!Number.isSafeInteger(message.id) || hasResult === hasError
          || (hasError && (!isMcpRecord(message.error) || !Number.isInteger(message.error.code) || typeof message.error.message !== "string"))) {
          this.#fail(new Error("HttpRunner MCP server emitted an invalid JSON-RPC response."), child); child.kill(); return;
        }
      }
      if (message.method === "notifications/tools/list_changed" && message.id === undefined && this.state === "starting") {
        this.toolRefreshRequested = true;
        continue;
      }
      if (message.method === "notifications/tools/list_changed" && message.id === undefined && this.state === "ready") {
        this.toolListStale = true;
        this.toolListError = null;
        this.#refreshTools(child).catch(error => {
          if (this.child === child && this.state === "ready") {
            this.toolListStale = true;
            this.toolListError = error.message;
            this.error = "Unable to refresh MCP tools: " + error.message;
          }
        });
        continue;
      }
      const pending = this.pending.get(message.id);
      if (pending) {
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) { const error = new Error(message.error.message); error.code = message.error.code; pending.reject(error); }
        else pending.resolve(message.result);
      }
    }
    // A chunk may contain complete frames followed by an oversized partial frame.
    if (Buffer.byteLength(this.buffer, "utf8") > MCP_MAX_LINE_BYTES) {
      this.#fail(new Error("MCP stdio message exceeds the 1 MB limit."), child);
      child.kill();
    }
  }
  async #refreshTools(child) {
    if (!child || this.child !== child || this.state !== "ready") return this.tools;
    if (this.toolRefreshPromise) {
      this.toolRefreshRequested = true;
      return this.toolRefreshPromise;
    }
    const operation = (async () => {
      do {
        this.toolRefreshRequested = false;
        let listed;
        try {
          listed = await this.#request("tools/list", {}, child);
        } catch (error) {
          // A notification received during a failed refresh still represents a
          // newer tool-list state; consume it with another request instead of
          // clearing the pending refresh in finally.
          if (this.toolRefreshRequested && this.child === child && this.state === "ready") continue;
          throw error;
        }
        const normalizedTools = normalizeMcpToolList(listed);
        if (this.child !== child || this.state !== "ready") return this.tools;
        this.tools = normalizedTools;
        this.toolListRevision += 1;
        this.toolListStale = false;
        this.toolListError = null;
        this.error = null;
      } while (this.toolRefreshRequested && this.child === child && this.state === "ready");
      return this.tools;
    })();
    this.toolRefreshPromise = operation;
    try { return await operation; }
    finally {
      if (this.toolRefreshPromise === operation) {
        this.toolRefreshPromise = null;
        this.toolRefreshRequested = false;
      }
    }
  }
  #request(method, params, child = this.child, timeoutMs = this.requestTimeoutMs) {
    if (this.child !== child) return Promise.reject(new Error(this.error || "HttpRunner MCP server stdin is unavailable."));
    if (!child?.stdin?.writable) return Promise.reject(new Error(this.error || "HttpRunner MCP server stdin is unavailable."));
    if (!Number.isSafeInteger(this.nextId) || this.nextId < 1) {
      const error = new Error("HttpRunner MCP request ID space exhausted; restarting the managed process.");
      this.#fail(error, child);
      child.kill();
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("HttpRunner MCP request timed out: " + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", error => {
        if (error && this.pending.has(id)) {
          this.#fail(error, child);
          try { child.kill(); } catch {}
        }
      });
    });
  }
  #notify(method, params) {
    const child = this.child;
    if (!child?.stdin?.writable) return false;
    const failWrite = error => {
      if (!error || this.child !== child) return;
      this.#fail(error, child);
      try { child.kill(); } catch {}
    };
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n", failWrite);
      return true;
    } catch (error) {
      failWrite(error);
      return false;
    }
  }
  #fail(error, child = this.child) {
    if (child && this.child !== child) return;
    this.error = error.message;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
  #closed(code, signal, child = this.child) {
    if (!child || this.child !== child) return;
    const decoderTail = this.stdoutDecoder?.end() || "";
    const stderrTail = this.stderrDecoder?.end() || "";
    if (stderrTail) this.stderrTail = (this.stderrTail + stderrTail).slice(-8192);
    this.stdoutDecoder = null;
    this.stderrDecoder = null;
    if (this.state === "stopping" || this.state === "stopped") return;
    const startupInProgress = this.state === "starting";
    const trailingFrame = this.buffer + decoderTail;
    this.error = this.error || (trailingFrame.trim()
      ? "HttpRunner MCP server exited with an incomplete stdio frame."
      : "HttpRunner MCP server exited (code " + code + ", signal " + signal + ").");
    this.state = "failed"; this.child = null;
    if (this.stabilityTimer) { clearTimeout(this.stabilityTimer); this.stabilityTimer = null; }
    let exitResult;
    try {
      // Invoke synchronously for existing observers, but await async cleanup
      // before making a replacement process available.
      exitResult = this.onProcessExit({ processGeneration: this.processGeneration, code, signal, error: this.error });
    } catch (error) {
      exitResult = Promise.reject(error);
    }
    const exitHandling = Promise.resolve(exitResult);
    this.tools = [];
    this.serverInfo = null;
    this.buffer = "";
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(this.error)); }
    this.pending.clear();
    // Reconcile generation-scoped Workbench state before a replacement MCP
    // process can become ready and accept device discovery or operations.
    const handleExitReconciliationFailure = error => {
      // A replacement process must not become available while generation-scoped
      // Workbench cleanup is incomplete. Keep the service failed and diagnosable.
      this.exitReconciliationError = error?.message || String(error);
      if (!this.stopRequested && this.state === "failed" && !this.child && !this.stopPromise) {
        this.error = "MCP process-exit reconciliation failed: " + this.exitReconciliationError;
      }
    };
    this.exitReconciliationPromise = exitHandling;
    exitHandling.then(() => {
      if (this.exitReconciliationPromise === exitHandling) this.exitReconciliationPromise = null;
      if (!startupInProgress && !this.stopRequested && this.state === "failed" && !this.child && !this.stopPromise) this.#scheduleRestart();
    }, error => {
      if (this.exitReconciliationPromise === exitHandling) this.exitReconciliationPromise = null;
      handleExitReconciliationFailure(error);
    });
  }
  #scheduleRestart() {
    if (!this.autoRestart || this.stopRequested || this.restartTimer || this.state !== "failed" || this.child || this.stopPromise) return;
    if (this.restartAttempts >= this.maxRestartAttempts) return;
    const attempt = ++this.restartAttempts;
    const delay = Math.min(30000, this.restartDelayMs * this.restartBackoffFactor ** (attempt - 1));
    this.state = "restarting";
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.state !== "restarting" || this.child || this.stopPromise) return;
      this.start().catch(() => {
        if (this.state === "failed") this.#scheduleRestart();
      });
    }, delay);
    this.restartTimer.unref?.();
  }
}

export function validateMcpToolArguments(tool, value) {
  if (!tool || !tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) {
    throw new Error("MCP tool has no valid input schema.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("MCP tool arguments must be a JSON object.");
  }
  const seen = new Set();
  const validateJsonValue = (item, path, depth = 0) => {
    if (depth > 64) throw new TypeError(path + " exceeds the maximum JSON argument depth.");
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new TypeError(path + " must contain only finite JSON numbers.");
      return;
    }
    if (typeof item !== "object") throw new TypeError(path + " must contain only JSON-compatible values.");
    if (seen.has(item)) throw new TypeError(path + " must not contain circular references.");
    if (Array.isArray(item)) {
      if (Reflect.ownKeys(item).some(key => key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length))) {
        throw new TypeError(path + " must be a plain JSON array.");
      }
      for (let index = 0; index < item.length; index += 1) {
        if (!Object.hasOwn(item, index)) throw new TypeError(path + " must not contain sparse array entries.");
      }
    } else if (!isMcpRecord(item)) {
      throw new TypeError(path + " must contain only plain JSON objects.");
    }
    if (Object.getOwnPropertySymbols(item).length) throw new TypeError(path + " must not contain symbol properties.");
    seen.add(item);
    for (const key of Object.keys(item)) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError(path + "." + key + " must be a plain JSON data property.");
      }
      validateJsonValue(descriptor.value, path + (Array.isArray(item) ? "[" + key + "]" : "." + key), depth + 1);
    }
    seen.delete(item);
  };
  validateJsonValue(value, "MCP arguments");
  let serialized;
  try { serialized = JSON.stringify(value); }
  catch { throw new TypeError("MCP arguments must be JSON serializable."); }
  if (Buffer.byteLength(serialized, "utf8") > MCP_MAX_LINE_BYTES / 2) {
    throw new RangeError("MCP arguments exceed the maximum serialized size.");
  }
  const validateValue = (schema, item, path) => {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("MCP schema at " + path + " is invalid.");
    const fail = message => { throw new Error(path + " " + message); };
    const type = schema.type;
    const allowedTypes = ["object", "array", "integer", "number", "string", "boolean", "null"];
    if (type !== undefined && !(typeof type === "string" && allowedTypes.includes(type))
      && !(Array.isArray(type) && type.length > 0 && type.every(entry => typeof entry === "string" && allowedTypes.includes(entry)))) {
      throw new Error("MCP schema at " + path + " has an invalid type.");
    }
    const matchesSingleType = expectedType => expectedType === "object"
      ? item !== null && typeof item === "object" && !Array.isArray(item)
      : expectedType === "array" ? Array.isArray(item)
      : expectedType === "integer" ? Number.isInteger(item)
      : expectedType === "number" ? typeof item === "number" && Number.isFinite(item)
      : expectedType === "string" ? typeof item === "string"
      : expectedType === "boolean" ? typeof item === "boolean"
      : expectedType === "null" ? item === null : false;
    const matchesType = type === undefined || (Array.isArray(type) ? type.some(matchesSingleType) : matchesSingleType(type));
    if (!matchesType) {
      const expected = Array.isArray(type) ? type.join(" or ") : type === "number" ? "a finite number" : type === "integer" ? "an integer" : type;
      throw new TypeError(path + " must be " + expected + ".");
    }
    const equalJson = (left, right) => {
      if (Object.is(left, right)) return true;
      if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
      if (Array.isArray(left) !== Array.isArray(right)) return false;
      const leftKeys = Object.keys(left), rightKeys = Object.keys(right);
      return leftKeys.length === rightKeys.length
        && leftKeys.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
    };
    if (Array.isArray(schema.enum) && !schema.enum.some(candidate => equalJson(candidate, item))) fail("must match an allowed value.");
    if (typeof item === "string") {
      if (schema.minLength !== undefined && item.length < schema.minLength) fail("is too short.");
      if (schema.maxLength !== undefined && item.length > schema.maxLength) fail("is too long.");
      if (schema.pattern !== undefined) {
        let pattern;
        try { pattern = new RegExp(schema.pattern); }
        catch { throw new Error("MCP schema at " + path + " has an invalid string pattern."); }
        if (!pattern.test(item)) fail("does not match the required pattern.");
      }
    }
    if (typeof item === "number") {
      if (schema.minimum !== undefined && item < schema.minimum) fail("is below its minimum.");
      if (schema.maximum !== undefined && item > schema.maximum) fail("exceeds its maximum.");
    }
    if (Array.isArray(item)) {
      if (schema.minItems !== undefined && item.length < schema.minItems) fail("has too few items.");
      if (schema.maxItems !== undefined && item.length > schema.maxItems) fail("has too many items.");
      if (schema.items && typeof schema.items === "object") item.forEach((entry, index) => validateValue(schema.items, entry, path + "[" + index + "]"));
    }
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) if (!Object.hasOwn(item, key)) throw new Error("Missing required MCP argument: " + path + "." + key);
      for (const [key, entry] of Object.entries(item)) {
        const childSchema = properties[key];
        if (childSchema) validateValue(childSchema, entry, path + "." + key);
        else if (schema.additionalProperties === false) throw new Error("Unknown MCP argument: " + path + "." + key);
        else if (schema.additionalProperties && typeof schema.additionalProperties === "object") validateValue(schema.additionalProperties, entry, path + "." + key);
      }
    }
  };
  validateValue(tool.inputSchema, value, "MCP arguments");
  return value;
}

export { createHttpRunnerAgentToolExecutor, listHttpRunnerAgentTools } from "./agent-tools.mjs";

export { createHttpRunnerCordisPlugin } from "./cordis-agent-plugin.mjs";

export { createHarnessApprovalRequestHandler } from "./harness-approval-broker.mjs";
