const OUTPUT_SCHEMA = Object.freeze({ type: "object" });

function renderToolResult(_args, value) {
  return [{ type: "text", text: JSON.stringify(value) }];
}

function toolDefinition(defineTool, { name, description, parameters, execute }) {
  return defineTool({
    name,
    description,
    parameters,
    output: { schema: OUTPUT_SCHEMA, render: renderToolResult },
    execute,
  });
}

/**
 * Build a Cordis plugin using the documented ctx.tools.register() extension.
 * The host owns the executor and approval UI; this plugin only adapts them to
 * the Harness tool registry. Cordis disposes registrations when the plugin unloads.
 */
export function createHttpRunnerCordisPlugin({
  defineTool,
  executor,
  requestApproval,
} = {}) {
  if (typeof defineTool !== "function") throw new TypeError("Harness defineTool is required.");
  if (!executor || typeof executor.invoke !== "function") throw new TypeError("A HttpRunner Agent tool executor is required.");
  if (typeof requestApproval !== "function") throw new TypeError("A host approval request function is required.");

  return Object.freeze({
    name: "httprunner-agent-tools",
    inject: ["tools"],
    apply(ctx) {
      if (!ctx?.tools || typeof ctx.tools.register !== "function") {
        throw new TypeError("Cordis tools service is unavailable.");
      }

      const tools = [
        toolDefinition(defineTool, {
          name: "httprunner.list_commands",
          description: "List commands supported by the application-managed HttpRunner runtime.",
          parameters: {},
          execute: async () => executor.invoke("httprunner.list_commands"),
        }),
        toolDefinition(defineTool, {
          name: "httprunner.inspect_testcase",
          description: "Validate a workspace HttpRunner YAML/JSON testcase without executing it.",
          parameters: {
            testcase: { type: "string", required: true, description: "Workspace-relative testcase path." },
          },
          execute: async args => executor.invoke("httprunner.inspect_testcase", args),
        }),
        toolDefinition(defineTool, {
          name: "httprunner.run_testcase",
          description: "Run a workspace testcase with the managed HttpRunner runtime. Always requests explicit user approval before execution.",
          parameters: {
            testcase: { type: "string", required: true, description: "Workspace-relative testcase path." },
          },
          execute: async args => {
            const decision = await requestApproval({
              capability: "httprunner.run_testcase",
              risk: "control",
              summary: "Run HttpRunner testcase: " + args.testcase,
            });
            if (decision !== true) return { status: "approval_denied", testcase: args.testcase };
            return executor.invoke("httprunner.run_testcase", args, { approved: true });
          },
        }),
      ];

      for (const tool of tools) ctx.tools.register(tool);
    },
  });
}
