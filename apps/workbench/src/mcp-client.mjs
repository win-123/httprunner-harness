import { spawn as nodeSpawn } from "node:child_process";

const PROTOCOL_VERSION = "2024-11-05";
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOOL_ARGUMENT_BYTES = 1024 * 1024;

export function validateMcpToolCall(input, tools = []) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("MCP tool request must be an object.");
  const name = input.name;
  if (typeof name !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(name)) throw new Error("Invalid MCP tool name.");
  if (!tools.some(tool => tool?.name === name)) throw new Error("MCP tool is not in the discovered tool list.");
  const argumentsValue = input.arguments === undefined ? {} : input.arguments;
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)) throw new Error("MCP tool arguments must be a JSON object.");
  const encoded = JSON.stringify(argumentsValue);
  if (Buffer.byteLength(encoded, "utf8") > MAX_TOOL_ARGUMENT_BYTES) throw new Error("MCP tool arguments exceed 1 MiB.");
  return { name, arguments: argumentsValue };
}

export class McpStdioClient {
  constructor({ executable, cwd, env = process.env, spawnImpl = nodeSpawn, requestTimeoutMs = 15000, toolTimeoutMs = 120000, onStderr = () => {} }) {
    this.executable = executable;
    this.cwd = cwd;
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.requestTimeoutMs = requestTimeoutMs;
    this.toolTimeoutMs = toolTimeoutMs;
    this.onStderr = onStderr;
    this.child = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.serverInfo = null;
    this.closed = false;
    this.closePromise = null;
    this.stderrBytes = 0;
  }

  async start() {
    if (this.child) throw new Error("MCP client has already been started.");
    const child = this.spawnImpl(this.executable, ["mcp-server"], {
      cwd: this.cwd, env: this.env, shell: false, windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => this.#onData(chunk));
    child.stderr.on("data", chunk => {
      const remaining = Math.max(0, 32768 - this.stderrBytes);
      if (remaining) {
        const text = chunk.toString("utf8").slice(0, remaining);
        this.stderrBytes += Buffer.byteLength(text, "utf8");
        this.onStderr(text);
      }
    });
    child.on("error", error => this.#failAll(new Error("HttpRunner MCP process failed: " + error.message)));
    this.closePromise = new Promise(resolve => child.once("close", (code, signal) => {
      this.closed = true;
      this.#failAll(new Error(`HttpRunner MCP process exited (code=${code}, signal=${signal || "none"}).`));
      resolve({ code, signal });
    }));

    try {
      const initialized = await this.#request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "httprunner-harness", version: "0.1.0" }
      }, this.requestTimeoutMs);
      if (initialized?.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error("HttpRunner MCP server negotiated an unsupported protocol version.");
      }
      this.serverInfo = initialized.serverInfo || null;
      this.#notify("notifications/initialized", {});
      const discovered = [];
      const seenCursors = new Set();
      let cursor;
      let pageCount = 0;
      do {
        if (cursor) {
          if (seenCursors.has(cursor)) throw new Error("HttpRunner MCP server repeated a tools/list pagination cursor.");
          seenCursors.add(cursor);
        }
        pageCount += 1;
        if (pageCount > 1000) throw new Error("HttpRunner MCP server exceeded 1000 tools/list pages.");
        const page = await this.#request("tools/list", cursor ? { cursor } : {}, this.requestTimeoutMs);
        if (!Array.isArray(page?.tools)) throw new Error("HttpRunner MCP server returned an invalid tools/list response.");
        discovered.push(...page.tools);
        cursor = typeof page.nextCursor === "string" && page.nextCursor.length ? page.nextCursor : undefined;
        if (discovered.length > 1000) throw new Error("HttpRunner MCP server exposed more than 1000 tools.");
      } while (cursor);
      this.tools = discovered.map(tool => ({
        name: tool.name,
        description: typeof tool.description === "string" ? tool.description.slice(0, 4000) : "",
        inputSchema: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} }
      }));
      return { serverInfo: this.serverInfo, tools: this.tools };
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  #onData(chunk) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > MAX_MESSAGE_BYTES && !this.buffer.includes("\n")) {
      this.#failAll(new Error("MCP protocol message exceeded 4 MiB."));
      this.child?.kill();
      return;
    }
    let newline;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, "utf8") > MAX_MESSAGE_BYTES) {
        this.#failAll(new Error("MCP protocol message exceeded 4 MiB."));
        this.child?.kill();
        return;
      }
      let message;
      try { message = JSON.parse(line); } catch {
        this.#failAll(new Error("HttpRunner MCP server emitted invalid JSON-RPC data on stdout."));
        this.child?.kill();
        return;
      }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || "MCP request failed."));
        else pending.resolve(message.result);
      }
    }
  }

  #request(method, params, timeoutMs) {
    if (this.closed || !this.child || !this.child.stdin.writable) return Promise.reject(new Error("HttpRunner MCP process is not running."));
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(payload, "utf8") > MAX_MESSAGE_BYTES) return Promise.reject(new Error("MCP request exceeds 4 MiB."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (method === "tools/call" && !this.closed && this.child?.stdin.writable) {
          this.#notify("notifications/cancelled", { requestId: id, reason: "Workbench tool-call timeout" });
        }
        reject(new Error(`MCP request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(payload + "\n", error => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  #notify(method, params) {
    if (this.closed || !this.child?.stdin.writable) throw new Error("HttpRunner MCP process is not running.");
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async callTool(input) {
    const call = validateMcpToolCall(input, this.tools);
    const result = await this.#request("tools/call", call, this.toolTimeoutMs);
    if (!result || !Array.isArray(result.content)) throw new Error("HttpRunner MCP server returned an invalid tool result.");
    return result;
  }

  async stop() {
    const child = this.child;
    if (!child || this.closed) return;
    child.kill("SIGTERM");
    const closed = await Promise.race([
      this.closePromise,
      new Promise(resolve => setTimeout(() => resolve(null), 2000))
    ]);
    if (!closed && !this.closed) {
      child.kill("SIGKILL");
      await this.closePromise;
    }
  }

  #failAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  get status() {
    return { running: Boolean(this.child && !this.closed), serverInfo: this.serverInfo, toolCount: this.tools.length, stderrBytes: this.stderrBytes };
  }
}

export function bindMcpShutdown(server, stop) {
  let cleanupPromise;
  const cleanup = () => {
    if (!cleanupPromise) cleanupPromise = Promise.resolve().then(stop);
    return cleanupPromise;
  };
  server.once("close", () => { void cleanup().catch(() => {}); });
  return cleanup;
}
