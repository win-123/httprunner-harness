const MAX_PROMPT_LENGTH = 32 * 1024;
export function registerAgentIpcHandlers({ ipcMain, getSupervisor, getApprovalBroker = () => null, removeBundle, isTrustedSender, configStore }) {
  if (!ipcMain || typeof ipcMain.handle !== "function" || typeof getSupervisor !== "function" || typeof isTrustedSender !== "function") throw new TypeError("Agent IPC dependencies are required.");
  const authorize = event => {
    if (!isTrustedSender(event?.sender, event?.senderFrame)) {
      const error = new Error("Untrusted renderer cannot access the Agent runtime.");
      error.code = "AGENT_IPC_FORBIDDEN";
      throw error;
    }
  };
  ipcMain.handle("httprunner-agent:approval:respond", async (event, payload) => {
    authorize(event);
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.id !== "string" || !["allowed-once", "rejected"].includes(payload.outcome)) {
      const error = new TypeError("Agent approval response is invalid."); error.code = "AGENT_APPROVAL_INVALID"; throw error;
    }
    return Boolean(getApprovalBroker()?.respond(payload.id, payload.outcome));
  });
  ipcMain.handle("httprunner-agent:status", async event => {
    authorize(event);
    const supervisor = getSupervisor();
    return supervisor ? supervisor.getStatus() : { state: "idle", pid: null };
  });
  ipcMain.handle("httprunner-agent:prompt", async (event, payload) => {
    authorize(event);
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.input !== "string"
      || !payload.input.trim() || payload.input.length > MAX_PROMPT_LENGTH
      || (payload.sessionId !== undefined && (typeof payload.sessionId !== "string" || !payload.sessionId.trim() || payload.sessionId.length > 256))) {
      const error = new TypeError("Agent prompt must contain non-empty text up to 32 KiB and an optional valid session ID.");
      error.code = "AGENT_IPC_INVALID_INPUT";
      throw error;
    }
    const supervisor = getSupervisor();
    if (!supervisor || supervisor.getStatus().state !== "ready") {
      const error = new Error("Agent runtime is not configured or ready.");
      error.code = "AGENT_NOT_READY";
      throw error;
    }
    return supervisor.prompt(payload.input, payload.sessionId);
  });
  if (typeof removeBundle === "function") {
    ipcMain.handle("httprunner-agent:plugin:bundle:remove", async (event, payload) => {
      authorize(event);
      const target = payload && typeof payload === "object" && !Array.isArray(payload) ? payload.target : undefined;
      if (typeof target !== "string" || target.length > 214 || target !== target.trim()
        || !/^(?:@[a-z0-9][a-z0-9._-]*\\/)?[a-z0-9][a-z0-9._-]*$/i.test(target)) {
        const error = new TypeError("DSH Bundle removal requires an exact npm package name without a version or URL.");
        error.code = "AGENT_PLUGIN_TARGET_INVALID";
        throw error;
      }
      return removeBundle(target);
    });
  }
  if (configStore) {
    ipcMain.handle("httprunner-agent:config:get", async event => { authorize(event); return configStore.getPublicConfig(); });
    ipcMain.handle("httprunner-agent:config:save", async (event, payload) => {
      authorize(event);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        const error = new TypeError("Agent config payload is invalid.");
        error.code = "AGENT_CONFIG_INVALID";
        throw error;
      }
      return configStore.save(payload);
    });
    ipcMain.handle("httprunner-agent:config:clear", async event => { authorize(event); return configStore.clear(); });
  }
}
