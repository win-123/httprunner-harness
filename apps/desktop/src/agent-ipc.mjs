const MAX_PROMPT_LENGTH = 32 * 1024;

export function registerAgentIpcHandlers({ ipcMain, getSupervisor, isTrustedSender }) {
  if (!ipcMain || typeof ipcMain.handle !== "function" || typeof getSupervisor !== "function"
    || typeof isTrustedSender !== "function") throw new TypeError("Agent IPC dependencies are required.");
  const authorize = event => {
    if (!isTrustedSender(event?.sender, event?.senderFrame)) {
      const error = new Error("Untrusted renderer cannot access the Agent runtime.");
      error.code = "AGENT_IPC_FORBIDDEN";
      throw error;
    }
  };
  ipcMain.handle("httprunner-agent:status", event => {
    authorize(event);
    const supervisor = getSupervisor();
    return supervisor ? supervisor.getStatus() : { state: "idle", pid: null };
  });
  ipcMain.handle("httprunner-agent:prompt", async (event, payload) => {
    authorize(event);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || typeof payload.input !== "string" || !payload.input.trim()
      || payload.input.length > MAX_PROMPT_LENGTH
      || (payload.sessionId !== undefined && (typeof payload.sessionId !== "string"
        || !payload.sessionId.trim() || payload.sessionId.length > 256))) {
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
}
