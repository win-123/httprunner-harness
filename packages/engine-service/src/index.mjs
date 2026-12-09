export const HTTPRUNNER_COMMANDS = Object.freeze([
  { name: "build", category: "project", execution: "oneshot", description: "Build HttpRunner project assets." },
  { name: "convert", category: "conversion", execution: "oneshot", description: "Convert supported testcase formats." },
  { name: "pytest", category: "testing", execution: "oneshot", description: "Run HttpRunner through the pytest integration." },
  { name: "report", category: "reporting", execution: "oneshot", description: "Generate a report from execution data." },
  { name: "run", category: "testing", execution: "oneshot", description: "Run API and supported automation testcases." },
  { name: "scaffold", category: "project", execution: "oneshot", description: "Generate HttpRunner project scaffolding." },
  { name: "wiki", category: "documentation", execution: "oneshot", description: "Use HttpRunner documentation commands." },
  { name: "server", category: "service", execution: "managed-service", description: "Requires managed service lifecycle support." },
  { name: "mcp-host", category: "mcp", execution: "managed-service", description: "Requires validated transport and lifecycle integration." },
  { name: "mcp-server", category: "mcp", execution: "managed-service", description: "Requires validated transport and lifecycle integration." },
  { name: "ios", category: "mobile", execution: "platform-pending", description: "Native prerequisites and permissions are not yet integrated." },
  { name: "android", category: "mobile", execution: "platform-pending", description: "Native prerequisites and permissions are not yet integrated." },
]);
const ONE_SHOT_COMMANDS = new Set(["build", "convert", "pytest", "report", "run", "scaffold", "wiki"]);
export function listHttpRunnerCommands() { return HTTPRUNNER_COMMANDS.map(command => ({ ...command, available: ONE_SHOT_COMMANDS.has(command.name) })); }
export class HttpRunnerEngineService {
  constructor({ runtimeManager, defaultTimeoutMs = 30 * 60 * 1000, terminationGraceMs = 3000 } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    if (!Number.isFinite(terminationGraceMs) || terminationGraceMs < 1) throw new RangeError("terminationGraceMs must be a positive finite number.");
    this.runtimeManager = runtimeManager;
    this.defaultTimeoutMs = defaultTimeoutMs; this.terminationGraceMs = terminationGraceMs;
  }
  async executeCommand(command, args = [], options = {}) {
    if (!ONE_SHOT_COMMANDS.has(command)) {
      const entry = HTTPRUNNER_COMMANDS.find(item => item.name === command);
      if (!entry) throw new Error("Unknown HttpRunner command: " + command);
      throw new Error("HttpRunner command \"" + command + "\" is not available through one-shot execution (" + entry.execution + ").");
    }
    if (!Array.isArray(args) || args.length > 128 || args.some(value => typeof value !== "string" || value.includes("\0") || value.length > 8192)) throw new TypeError("HttpRunner command arguments must be an array of at most 128 safe strings.");
    return this.execute([command, ...args], options);
  }
  async execute(args, { cwd, signal, timeoutMs = this.defaultTimeoutMs, onOutput = () => {}, onState = () => {} } = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some(value => typeof value !== "string" || value.includes("\0"))) throw new TypeError("HttpRunner command arguments must be a non-empty string array.");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new RangeError("timeoutMs must be a positive finite number.");
    if (signal?.aborted) return { status: "cancelled", exitCode: null, signal: null };
    const child = await this.runtimeManager.spawnHrp(args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let settled = false, timedOut = false, abortListener, timer, terminationTimer;
    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (terminationTimer) clearTimeout(terminationTimer);
        if (signal && abortListener) signal.removeEventListener("abort", abortListener);
      };
      const finish = result => { if (settled) return; settled = true; cleanup(); resolve(result); };
      const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
      const stop = () => {
        if (settled || child.exitCode !== null && child.exitCode !== undefined) return;
        if (!child.killed) {
          try { child.kill("SIGTERM"); }
          catch { try { child.kill("SIGKILL"); } catch {} }
        }
        if (!terminationTimer) {
          terminationTimer = setTimeout(() => {
            if (settled || child.exitCode !== null && child.exitCode !== undefined) return;
            try { child.kill("SIGKILL"); } catch {}
          }, this.terminationGraceMs);
        }
      };
      onState({ status: "running", pid: child.pid ?? null });
      for (const [stream, source] of [["stdout", child.stdout], ["stderr", child.stderr]]) source?.on("data", chunk => onOutput({ stream, text: chunk.toString("utf8") }));
      child.once("error", fail);
      child.once("close", (code, childSignal) => { const status = timedOut ? "timed_out" : signal?.aborted ? "cancelled" : code === 0 ? "succeeded" : "failed"; finish({ status, exitCode: code, signal: childSignal }); });
      abortListener = stop; signal?.addEventListener("abort", abortListener, { once: true }); if (signal?.aborted) stop();
      timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    });
  }
}


const MCP_PROTOCOL_VERSION = "2024-11-05";
const MCP_MAX_LINE_BYTES = 1024 * 1024;

export class HttpRunnerMcpService {
  constructor({ runtimeManager, requestTimeoutMs = 15000, toolCallTimeoutMs = 120000, shutdownTimeoutMs = 3000, spawnArgs = ["mcp-server"], autoRestart = true, maxRestartAttempts = 3, restartDelayMs = 500, restartBackoffFactor = 2, restartStableMs = 30000, onProcessExit = () => {} } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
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
    this.stopPromise = null;
    this.stopRequested = false;
    this.buffer = "";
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
    if (this.child || this.state === "starting" || this.state === "stopping" || this.spawnPromise) throw new Error("HttpRunner MCP server is already starting or stopping.");
    this.stopRequested = false;
    this.toolRefreshPromise = null;
    this.toolRefreshRequested = false;
    this.toolListStale = false;
    this.toolListError = null;
    this.processGeneration += 1;
    this.state = "starting"; this.error = null;
    const spawnPromise = this.runtimeManager.spawnHrp(this.spawnArgs, { stdio: ["pipe", "pipe", "pipe"] });
    this.spawnPromise = spawnPromise;
    try {
      const child = await spawnPromise;
      if (this.spawnPromise === spawnPromise) this.spawnPromise = null;
      this.child = child;
      child.stdout?.on("data", chunk => this.#consume(chunk, child));
      child.stderr?.on("data", chunk => { this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-8192); });
      child.once("error", error => this.#fail(error, child));
      child.once("close", (code, signal) => this.#closed(code, signal, child));
      const initialized = await this.#request("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: { listChanged: true } }, clientInfo: { name: "httprunner-harness", version: "0.2.0" } });
      if (!initialized?.protocolVersion || !initialized?.serverInfo) throw new Error("MCP server returned an invalid initialize response.");
      this.serverInfo = initialized.serverInfo;
      this.#notify("notifications/initialized", {});
      const listed = await this.#request("tools/list", {});
      if (!Array.isArray(listed?.tools)) throw new Error("MCP server returned an invalid tools/list response.");
      this.tools = listed.tools.map(tool => ({ name: tool.name, description: tool.description || "", inputSchema: tool.inputSchema || { type: "object", properties: {} } }));
      this.state = "ready";
      this.stabilityTimer = setTimeout(() => { this.restartAttempts = 0; this.stabilityTimer = null; }, this.restartStableMs);
      this.stabilityTimer.unref?.();
      return { ...this.getStatus(), tools: this.tools };
    } catch (error) {
      if (this.spawnPromise === spawnPromise) this.spawnPromise = null;
      this.error = error.message;
      if (this.state !== "stopping") this.state = "failed";
      const shouldRecover = !this.stopRequested;
      await this.stop();
      if (shouldRecover) {
        // stop() is also used to reap a child after a failed handshake. Restore
        // the recovery intent so this internal cleanup does not suppress the
        // bounded automatic restart path.
        this.stopRequested = false;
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
  async stop() {
    this.stopRequested = true;
    if (this.stopPromise) return this.stopPromise;
    const operation = (async () => {
      if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
      if (this.stabilityTimer) { clearTimeout(this.stabilityTimer); this.stabilityTimer = null; }
      if (!this.child && this.spawnPromise) {
        try { await this.spawnPromise; } catch {}
      }
      const child = this.child;
      if (!child) {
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
      this.state = "stopped";
      return this.getStatus();
    })();
    this.stopPromise = operation;
    try { return await operation; }
    finally { if (this.stopPromise === operation) this.stopPromise = null; }
  }
  #consume(chunk, child = this.child) {
    if (!child || this.child !== child) return;
    this.buffer += chunk.toString("utf8");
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
        if (message.error) pending.reject(new Error(message.error.message || "MCP request failed."));
        else pending.resolve(message.result);
      }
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
        if (!Array.isArray(listed?.tools)) throw new Error("MCP server returned an invalid tools/list response.");
        if (this.child !== child || this.state !== "ready") return this.tools;
        this.tools = listed.tools.map(tool => ({ name: tool.name, description: tool.description || "", inputSchema: tool.inputSchema || { type: "object", properties: {} } }));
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
    if (!child?.stdin?.writable || this.child !== child) return Promise.reject(new Error("HttpRunner MCP server stdin is unavailable."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("HttpRunner MCP request timed out: " + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", error => {
        if (error) { const pending = this.pending.get(id); if (pending) { this.pending.delete(id); clearTimeout(timer); reject(error); } }
      });
    });
  }
  #notify(method, params) { if (this.child?.stdin?.writable) this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); }
  #fail(error, child = this.child) {
    if (child && this.child !== child) return;
    this.error = error.message;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
  #closed(code, signal, child = this.child) {
    if (!child || this.child !== child || this.state === "stopping" || this.state === "stopped") return;
    const startupInProgress = this.state === "starting";
    this.error = this.error || ("HttpRunner MCP server exited (code " + code + ", signal " + signal + ").");
    this.state = "failed"; this.child = null;
    let exitResult;
    try {
      // Invoke synchronously for existing observers, but await async cleanup
      // before making a replacement process available.
      exitResult = this.onProcessExit({ processGeneration: this.processGeneration, code, signal, error: this.error });
    } catch {}
    const exitHandling = Promise.resolve(exitResult).catch(() => {});
    this.tools = [];
    this.serverInfo = null;
    this.buffer = "";
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(this.error)); }
    this.pending.clear();
    // Reconcile generation-scoped Workbench state before a replacement MCP
    // process can become ready and accept device discovery or operations.
    if (!startupInProgress) {
      exitHandling.finally(() => {
        if (!this.stopRequested && this.state === "failed" && !this.child && !this.stopPromise) this.#scheduleRestart();
      });
    }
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
  if (!tool || !tool.inputSchema || typeof tool.inputSchema !== "object") throw new Error("MCP tool has no valid input schema.");
  const schema = tool.inputSchema;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("MCP tool arguments must be a JSON object.");
  if (schema.type && schema.type !== "object") throw new Error("Only object-shaped MCP tool arguments are supported.");
  const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error("Missing required MCP argument: " + key);
  if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key)) throw new Error("Unknown MCP argument: " + key);
  for (const [key, item] of Object.entries(value)) {
    const rule = properties[key]; if (!rule) continue;
    if (rule.type === "string" && typeof item !== "string") throw new TypeError("MCP argument " + key + " must be a string.");
    if (rule.type === "number" && (typeof item !== "number" || !Number.isFinite(item))) throw new TypeError("MCP argument " + key + " must be a finite number.");
    if (rule.type === "integer" && !Number.isInteger(item)) throw new TypeError("MCP argument " + key + " must be an integer.");
    if (rule.type === "boolean" && typeof item !== "boolean") throw new TypeError("MCP argument " + key + " must be a boolean.");
    if (rule.type === "array" && !Array.isArray(item)) throw new TypeError("MCP argument " + key + " must be an array.");
    if (rule.type === "object" && (!item || typeof item !== "object" || Array.isArray(item))) throw new TypeError("MCP argument " + key + " must be an object.");
    if (Array.isArray(rule.enum) && !rule.enum.some(candidate => Object.is(candidate, item))) throw new Error("MCP argument " + key + " must match an allowed value.");
    if (typeof item === "string" && rule.minLength !== undefined && item.length < rule.minLength) throw new Error("MCP argument " + key + " is too short.");
    if (typeof item === "string" && rule.maxLength !== undefined && item.length > rule.maxLength) throw new Error("MCP argument " + key + " is too long.");
    if (typeof item === "number" && rule.minimum !== undefined && item < rule.minimum) throw new Error("MCP argument " + key + " is below its minimum.");
    if (typeof item === "number" && rule.maximum !== undefined && item > rule.maximum) throw new Error("MCP argument " + key + " exceeds its maximum.");
  }
  return value;
}
