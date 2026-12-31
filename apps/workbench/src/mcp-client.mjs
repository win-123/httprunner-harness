import { spawn as nodeSpawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

const PROTOCOL_VERSION = "2024-11-05";
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOOL_ARGUMENT_BYTES = 1024 * 1024;
const MAX_SCHEMA_DEPTH = 32;

const SCHEMA_ANNOTATIONS = new Set(["$schema", "$id", "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly"]);
const SCHEMA_KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "enum", "const",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "minItems", "maxItems", "items",
  "minProperties", "maxProperties"
]);

function schemaError(path, message) {
  throw new Error(`MCP tool arguments do not match inputSchema at ${path}: ${message}`);
}

function validateSchemaDefinition(schema, path = "$", depth = 0) {
  if (depth > MAX_SCHEMA_DEPTH) throw new Error(`MCP server supplied an inputSchema deeper than 32 levels at ${path}.`);
  if (schema === true || schema === false) return;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error(`MCP server supplied an invalid inputSchema definition at ${path}.`);
  }

  for (const key of Object.keys(schema)) {
    if (!SCHEMA_ANNOTATIONS.has(key) && !SCHEMA_KEYWORDS.has(key)) {
      throw new Error(`MCP server supplied an unsupported inputSchema keyword: ${key}`);
    }
  }

  if (Object.hasOwn(schema, "type")) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const allowed = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
    if (!types.length || types.some(type => typeof type !== "string" || !allowed.has(type)) || new Set(types).size !== types.length) {
      throw new Error(`MCP server supplied an invalid inputSchema type at ${path}.`);
    }
  }

  if (Object.hasOwn(schema, "enum") && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw new Error(`MCP server supplied an invalid inputSchema enum at ${path}.`);
  }
  if (Object.hasOwn(schema, "required") &&
      (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== "string") ||
       new Set(schema.required).size !== schema.required.length)) {
    throw new Error(`MCP server supplied an invalid inputSchema required list at ${path}.`);
  }

  const numericBounds = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];
  for (const key of numericBounds) {
    if (Object.hasOwn(schema, key) && (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) {
      throw new Error(`MCP server supplied an invalid inputSchema ${key} at ${path}.`);
    }
  }
  const integerBounds = ["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"];
  for (const key of integerBounds) {
    if (Object.hasOwn(schema, key) && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
      throw new Error(`MCP server supplied an invalid inputSchema ${key} at ${path}.`);
    }
  }
  for (const [minimum, maximum] of [
    ["minimum", "maximum"], ["exclusiveMinimum", "exclusiveMaximum"],
    ["minLength", "maxLength"], ["minItems", "maxItems"], ["minProperties", "maxProperties"]
  ]) {
    if (Object.hasOwn(schema, minimum) && Object.hasOwn(schema, maximum) && schema[minimum] > schema[maximum]) {
      throw new Error(`MCP server supplied contradictory inputSchema bounds at ${path}.`);
    }
  }

  if (Object.hasOwn(schema, "properties")) {
    if (!schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) {
      throw new Error(`MCP server supplied invalid inputSchema properties at ${path}.`);
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      validateSchemaDefinition(child, `${path}.properties.${key}`, depth + 1);
    }
  }
  if (Object.hasOwn(schema, "items")) validateSchemaDefinition(schema.items, `${path}.items`, depth + 1);
  if (Object.hasOwn(schema, "additionalProperties")) {
    const additional = schema.additionalProperties;
    if (typeof additional !== "boolean") validateSchemaDefinition(additional, `${path}.additionalProperties`, depth + 1);
  }
}

function validateSchemaValue(value, schema, path = "$", depth = 0) {
  if (depth > MAX_SCHEMA_DEPTH) schemaError(path, "schema nesting exceeds 32 levels.");
  if (schema === true || schema === undefined) return;
  if (schema === false) schemaError(path, "value is not allowed by the schema.");
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error("MCP server supplied an invalid tool inputSchema.");
  }

  for (const key of Object.keys(schema)) {
    if (!SCHEMA_ANNOTATIONS.has(key) && !SCHEMA_KEYWORDS.has(key)) {
      throw new Error(`MCP server supplied an unsupported inputSchema keyword: ${key}`);
    }
  }

  if (Object.hasOwn(schema, "const") && !isDeepStrictEqual(value, schema.const)) schemaError(path, "must equal the declared constant.");
  if (Array.isArray(schema.enum) && !schema.enum.some(item => isDeepStrictEqual(item, value))) {
    schemaError(path, "must be one of the allowed enum values.");
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.length || types.some(type => !["object", "array", "string", "number", "integer", "boolean", "null"].includes(type))) {
      throw new Error("MCP server supplied an unsupported inputSchema type.");
    }
    const matches = types.some(type => {
      if (type === "null") return value === null;
      if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (type === "array") return Array.isArray(value);
      if (type === "integer") return Number.isInteger(value);
      if (type === "number") return typeof value === "number" && Number.isFinite(value);
      return typeof value === type;
    });
    if (!matches) schemaError(path, `must have type ${types.join(" or ")}.`);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) schemaError(path, `must be at least ${schema.minimum}.`);
    if (schema.maximum !== undefined && value > schema.maximum) schemaError(path, `must be at most ${schema.maximum}.`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) schemaError(path, `must be greater than ${schema.exclusiveMinimum}.`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) schemaError(path, `must be less than ${schema.exclusiveMaximum}.`);
  }

  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (schema.minLength !== undefined && length < schema.minLength) schemaError(path, `must contain at least ${schema.minLength} characters.`);
    if (schema.maxLength !== undefined && length > schema.maxLength) schemaError(path, `must contain at most ${schema.maxLength} characters.`);
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) schemaError(path, `must contain at least ${schema.minItems} items.`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) schemaError(path, `must contain at most ${schema.maxItems} items.`);
    if (schema.items !== undefined) value.forEach((item, index) => validateSchemaValue(item, schema.items, `${path}[${index}]`, depth + 1));
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) schemaError(path, `must contain at least ${schema.minProperties} properties.`);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) schemaError(path, `must contain at most ${schema.maxProperties} properties.`);
    if (schema.required !== undefined) {
      if (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== "string")) {
        throw new Error("MCP server supplied an invalid inputSchema required list.");
      }
      for (const key of schema.required) if (!Object.hasOwn(value, key)) schemaError(path, `is missing required property "${key}".`);
    }
    const properties = schema.properties === undefined ? {} : schema.properties;
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
      throw new Error("MCP server supplied invalid inputSchema properties.");
    }
    for (const [key, childSchema] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) validateSchemaValue(value[key], childSchema, `${path}.${key}`, depth + 1);
    }
    for (const key of keys) {
      if (Object.hasOwn(properties, key)) continue;
      if (schema.additionalProperties === false) schemaError(`${path}.${key}`, "additional property is not allowed.");
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateSchemaValue(value[key], schema.additionalProperties, `${path}.${key}`, depth + 1);
      }
    }
  }
}

export function validateMcpToolCall(input, tools = []) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("MCP tool request must be an object.");
  const name = input.name;
  if (typeof name !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(name)) throw new Error("Invalid MCP tool name.");
  const tool = tools.find(candidate => candidate?.name === name);
  if (!tool) throw new Error("MCP tool is not in the discovered tool list.");
  const argumentsValue = input.arguments === undefined ? {} : input.arguments;
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)) throw new Error("MCP tool arguments must be a JSON object.");
  const encoded = JSON.stringify(argumentsValue);
  if (Buffer.byteLength(encoded, "utf8") > MAX_TOOL_ARGUMENT_BYTES) throw new Error("MCP tool arguments exceed 1 MiB.");
  if (tool.inputSchema !== undefined) validateSchemaValue(argumentsValue, tool.inputSchema);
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
      this.tools = discovered.map(tool => {
        if (!tool || typeof tool !== "object" || Array.isArray(tool) ||
            typeof tool.name !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(tool.name)) {
          throw new Error("HttpRunner MCP server returned an invalid tool definition.");
        }
        if (!tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) {
          throw new Error(`HttpRunner MCP tool "${tool.name}" has a missing or invalid inputSchema definition.`);
        }
        validateSchemaDefinition(tool.inputSchema, `tool[${tool.name}]`);
        return {
          name: tool.name,
          description: typeof tool.description === "string" ? tool.description.slice(0, 4000) : "",
          inputSchema: tool.inputSchema
        };
      });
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
