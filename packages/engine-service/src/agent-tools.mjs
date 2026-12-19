const TOOL_DEFINITIONS = Object.freeze([
  {
    name: "httprunner.list_commands",
    description: "List HttpRunner commands supported by the application-managed runtime.",
    risk: "read",
    requiresApproval: false,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "httprunner.inspect_testcase",
    description: "Validate an existing YAML/JSON HttpRunner testcase inside the selected workspace without executing it.",
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: { testcase: { type: "string", minLength: 1, maxLength: 1024 } },
      required: ["testcase"],
      additionalProperties: false,
    },
  },
  {
    name: "httprunner.run_testcase",
    description: "Execute an existing workspace testcase with the managed HttpRunner runtime. Requires explicit user approval.",
    risk: "control",
    requiresApproval: true,
    inputSchema: {
      type: "object",
      properties: { testcase: { type: "string", minLength: 1, maxLength: 1024 } },
      required: ["testcase"],
      additionalProperties: false,
    },
  },
]);

function toolError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateInput(tool, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw toolError("INVALID_TOOL_INPUT", "Agent tool input must be an object.");
  }
  const allowed = new Set(Object.keys(tool.inputSchema.properties));
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw toolError("INVALID_TOOL_INPUT", "Unknown input field: " + key);
  }
  for (const key of tool.inputSchema.required || []) {
    if (!Object.hasOwn(input, key)) throw toolError("INVALID_TOOL_INPUT", "Missing required input field: " + key);
  }
  for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (typeof value !== "string" || value.length < schema.minLength || value.length > schema.maxLength) {
      throw toolError("INVALID_TOOL_INPUT", key + " must be a string between " + schema.minLength + " and " + schema.maxLength + " characters.");
    }
  }
}

function validateWorkspaceTestcasePath(value) {
  if (typeof value !== "string" || !value.trim() || value.includes(String.fromCharCode(0)) || value.includes(String.fromCharCode(92))) {
    throw toolError("INVALID_TESTCASE_PATH", "Use a normalized workspace-relative testcase path.");
  }
  const segments = value.split("/");
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)
    || segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw toolError("INVALID_TESTCASE_PATH", "Testcase path must stay inside the selected workspace.");
  }
  if (![".yaml", ".yml", ".json"].includes(value.slice(value.lastIndexOf(".")).toLowerCase())) {
    throw toolError("INVALID_TESTCASE_PATH", "Only YAML and JSON HttpRunner testcases are supported.");
  }
  return value;
}

export function listHttpRunnerAgentTools() {
  return TOOL_DEFINITIONS.map(tool => ({
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...tool.inputSchema.properties },
      required: tool.inputSchema.required ? [...tool.inputSchema.required] : undefined,
    },
  }));
}

/**
 * Creates a deliberately narrow Agent-facing surface over the managed engine.
 * Workspace resolution remains an application responsibility so symlink and
 * realpath checks cannot be bypassed by model-supplied paths.
 */
export function createHttpRunnerAgentToolExecutor({
  engineService,
  resolveTestcase,
  inspectTestcase,
  listCommands = () => [],
  cwd,
} = {}) {
  if (!engineService || typeof engineService.executeCommand !== "function") {
    throw new TypeError("A managed HttpRunner engine service is required.");
  }
  if (typeof resolveTestcase !== "function" || typeof inspectTestcase !== "function") {
    throw new TypeError("Workspace testcase resolution and inspection callbacks are required.");
  }
  if (typeof cwd !== "string" || !cwd.trim()) throw new TypeError("A selected workspace cwd is required.");

  const tools = new Map(TOOL_DEFINITIONS.map(tool => [tool.name, tool]));

  return Object.freeze({
    list: listHttpRunnerAgentTools,
    async invoke(name, input = {}, {
      approved = false,
      signal,
      onOutput,
      onState,
    } = {}) {
      const tool = tools.get(name);
      if (!tool) throw toolError("UNKNOWN_AGENT_TOOL", "Unknown HttpRunner Agent tool: " + String(name));
      validateInput(tool, input);

      if (name === "httprunner.list_commands") {
        return { commands: await listCommands() };
      }

      // Approval is checked before any workspace/path resolution for execution requests.
      if (name === "httprunner.run_testcase" && !approved) {
        throw toolError("APPROVAL_REQUIRED", "Running a testcase requires explicit user approval.");
      }

      const testcase = validateWorkspaceTestcasePath(input.testcase);
      const resolved = await resolveTestcase(testcase);
      if (!resolved || resolved.relativePath !== testcase) {
        throw toolError("TESTCASE_RESOLUTION_FAILED", "Workspace resolver did not return the requested canonical relative testcase path.");
      }

      if (name === "httprunner.inspect_testcase") {
        return await inspectTestcase(testcase, resolved);
      }

      const result = await engineService.executeCommand("run", [resolved.relativePath, "--log-json"], {
        cwd,
        signal,
        onOutput,
        onState,
      });
      return {
        testcase: resolved.relativePath,
        status: result.status,
        exitCode: result.exitCode ?? null,
        signal: result.signal ?? null,
      };
    },
  });
}
