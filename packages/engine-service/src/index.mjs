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
  constructor({ runtimeManager, defaultTimeoutMs = 30 * 60 * 1000 } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    this.runtimeManager = runtimeManager; this.defaultTimeoutMs = defaultTimeoutMs;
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
    let settled = false, timedOut = false, abortListener, timer;
    return await new Promise((resolve, reject) => {
      const cleanup = () => { if (timer) clearTimeout(timer); if (signal && abortListener) signal.removeEventListener("abort", abortListener); };
      const finish = result => { if (settled) return; settled = true; cleanup(); resolve(result); };
      const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
      const stop = () => { if (!child.killed) child.kill(); };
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
  constructor({ runtimeManager, requestTimeoutMs = 15000, maxPendingRequests = 64, spawnArgs = ["mcp-server"] } = {}) {
    if (!runtimeManager || typeof runtimeManager.spawnHrp !== "function") throw new TypeError("A managed HttpRunner runtime manager is required.");
    this.runtimeManager = runtimeManager;
    if (!Number.isInteger(maxPendingRequests) || maxPendingRequests < 1) throw new TypeError("maxPendingRequests must be a positive integer.");
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 1) throw new TypeError("requestTimeoutMs must be a positive number.");
    this.requestTimeoutMs = requestTimeoutMs;
    this.maxPendingRequests = maxPendingRequests;
    this.spawnArgs = [...spawnArgs];
    this.child = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.state = "stopped";
    this.serverInfo = null;
    this.tools = [];
    this.stderrTail = "";
    this.healthTimer = null;
    this.lastHealthCheckAt = null;
    this.listeners = new Set();
  }
  getStatus() { return { state: this.state, running: Boolean(this.child), serverInfo: this.serverInfo, toolCount: this.tools.length, error: this.error || null, lastHealthCheckAt: this.lastHealthCheckAt }; }
  onStatusChange(listener) {
    if (typeof listener !== "function") throw new TypeError("A status listener function is required.");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  #emitStatus() {
    const status = this.getStatus();
    for (const listener of this.listeners) { try { listener(status); } catch {} }
  }
  async healthCheck() {
    const checkedAt = new Date().toISOString();
    if (!this.child || this.state !== "ready") {
      this.lastHealthCheckAt = checkedAt;
      this.#emitStatus();
      return { healthy: false, status: this.getStatus() };
    }
    try {
      const result = await this.#request("ping", {});
      this.lastHealthCheckAt = checkedAt;
      this.#emitStatus();
      return { healthy: true, result, status: this.getStatus() };
    } catch (error) {
      this.#fail(error);
      this.lastHealthCheckAt = checkedAt;
      this.#emitStatus();
      return { healthy: false, error: error.message, status: this.getStatus() };
    }
  }
  async start() {
    if (this.child && this.state === "ready") return { ...this.getStatus(), tools: this.tools };
    if (this.child) throw new Error("HttpRunner MCP server is already starting or stopping.");
    this.state = "starting"; this.error = null;
    this.#emitStatus();
    try {
      const child = await this.runtimeManager.spawnHrp(this.spawnArgs, { stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      child.stdout?.on("data", chunk => this.#consume(chunk));
      child.stderr?.on("data", chunk => { this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-8192); });
      child.once("error", error => this.#fail(error));
      child.once("close", (code, signal) => this.#closed(code, signal));
      const initialized = await this.#request("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "httprunner-harness", version: "0.2.0" } });
      if (!initialized?.protocolVersion || !initialized?.serverInfo) throw new Error("MCP server returned an invalid initialize response.");
      this.serverInfo = initialized.serverInfo;
      this.#notify("notifications/initialized", {});
      const listed = await this.#request("tools/list", {});
      if (!Array.isArray(listed?.tools)) throw new Error("MCP server returned an invalid tools/list response.");
      this.tools = listed.tools.map(tool => ({ name: tool.name, description: tool.description || "", inputSchema: tool.inputSchema || { type: "object", properties: {} } }));
      this.state = "ready";
      this.#emitStatus();
      return { ...this.getStatus(), tools: this.tools };
    } catch (error) {
      this.error = error.message; this.state = "failed";
      await this.stop(); this.state = "failed";
      throw error;
    }
  }
  async callTool(name, argumentsValue = {}) {
    if (this.state !== "ready") throw new Error("HttpRunner MCP server is not ready.");
    if (typeof name !== "string" || !this.tools.some(tool => tool.name === name)) throw new Error("Unknown HttpRunner UIXT MCP tool.");
    validateMcpToolArguments(this.tools.find(tool => tool.name === name), argumentsValue);
    return this.#request("tools/call", { name, arguments: argumentsValue });
  }
  async stop() {
    const child = this.child;
    if (!child) { if (this.state !== "failed") this.state = "stopped"; return this.getStatus(); }
    this.state = "stopping";
    this.#emitStatus();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("HttpRunner MCP server stopped.")); }
    this.pending.clear();
    try { child.stdin?.end(); } catch {}
    let exited = child.exitCode != null || child.signalCode != null;
    if (!exited) {
      exited = await new Promise(resolve => {
        let settled = false;
        const finish = value => { if (settled) return; settled = true; clearTimeout(timer); child.removeListener?.("close", onClose); resolve(value); };
        const onClose = () => finish(true);
        const timer = setTimeout(() => {
          try { if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL"); } catch {}
          const forceTimer = setTimeout(() => finish(child.exitCode != null || child.signalCode != null), 1000);
          child.once("close", () => { clearTimeout(forceTimer); finish(true); });
        }, 2000);
        child.once("close", onClose);
        if (!child.killed) { try { child.kill("SIGTERM"); } catch { finish(child.exitCode != null || child.signalCode != null); } }
        if (child.exitCode != null || child.signalCode != null) finish(true);
      });
    }
    if (this.child === child) this.child = null;
    this.tools = []; this.serverInfo = null;
    if (this.healthTimer) { clearInterval(this.healthTimer); this.healthTimer = null; }
    if (!exited) { this.error = "HttpRunner MCP server did not exit after termination was requested."; this.state = "failed"; }
    else this.state = "stopped";
    this.#emitStatus();
    return this.getStatus();
  }
  #consume(chunk) {
    this.buffer += chunk.toString("utf8");
    if (Buffer.byteLength(this.buffer, "utf8") > MCP_MAX_LINE_BYTES && !this.buffer.includes("\n")) {
      this.#fail(new Error("MCP stdio message exceeds the 1 MB limit.")); this.child?.kill(); return;
    }
    while (true) {
      const newline = this.buffer.indexOf("\n"); if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim(); this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, "utf8") > MCP_MAX_LINE_BYTES) { this.#fail(new Error("MCP stdio message exceeds the 1 MB limit.")); this.child?.kill(); return; }
      let message;
      try { message = JSON.parse(line); } catch { this.#fail(new Error("HttpRunner MCP server emitted invalid JSON-RPC on stdout.")); this.child?.kill(); return; }
      const pending = this.pending.get(message.id);
      if (pending) {
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message || "MCP request failed."));
        else pending.resolve(message.result);
      }
    }
  }
  #request(method, params) {
    if (!this.child?.stdin?.writable) return Promise.reject(new Error("HttpRunner MCP server stdin is unavailable."));
    if (this.pending.size >= this.maxPendingRequests) return Promise.reject(new Error("HttpRunner MCP request capacity exceeded."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("HttpRunner MCP request timed out: " + method)); }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", error => {
        if (error) { const pending = this.pending.get(id); if (pending) { this.pending.delete(id); clearTimeout(timer); reject(error); } }
      });
    });
  }
  #notify(method, params) { if (this.child?.stdin?.writable) this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); }
  #rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
  #fail(error) {
    this.error = error.message;
    this.state = "failed";
    this.#emitStatus();
    this.#rejectPending(error);
    const child = this.child;
    if (child && !child.killed) { try { child.kill("SIGTERM"); } catch {} }
  }
  #closed(code, signal) {
    if (this.state === "stopping" || this.state === "stopped") return;
    this.error = this.error || ("HttpRunner MCP server exited (code " + code + ", signal " + signal + ").");
    this.state = "failed"; this.child = null;
    this.#rejectPending(new Error(this.error));
    this.#emitStatus();
  }
}

export class HttpRunnerMcpLifecycle {
  constructor({ service } = {}) {
    if (!service || typeof service.start !== "function" || typeof service.stop !== "function" || typeof service.callTool !== "function") throw new TypeError("A compatible HttpRunner MCP service is required.");
    this.service = service; this.starting = null; this.stopping = null;
  }
  getStatus() { return this.service.getStatus(); }
  async start() {
    if (this.stopping) await this.stopping;
    if (this.service.getStatus().state === "ready") return { ...this.service.getStatus(), tools: this.service.tools };
    if (this.starting) return this.starting;
    this.starting = this.service.start().finally(() => { this.starting = null; });
    return this.starting;
  }
  async ensureReady() {
    const state = this.service.getStatus().state;
    if (state === "ready") return this.service.getStatus();
    if (state === "starting" && this.starting) return this.starting;
    return this.start();
  }
  async callTool(name, args = {}) {
    await this.ensureReady();
    // Do not retry tool calls after transport failure: a device action may already have happened.
    return this.service.callTool(name, args);
  }
  async stop() {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      if (this.starting) { try { await this.starting; } catch {} }
      return this.service.stop();
    })().finally(() => { this.stopping = null; });
    return this.stopping;
  }
  async restart() {
    await this.stop();
    return this.start();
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
