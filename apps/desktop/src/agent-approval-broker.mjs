import { randomUUID } from "node:crypto";

function safeLabel(value, fallback) {
  if (typeof value !== "string") return fallback;
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 160) || fallback;
}

export function createAgentApprovalBroker({ sendToRenderer, timeoutMs = 60_000 } = {}) {
  if (typeof sendToRenderer !== "function") throw new TypeError("An approval event sender is required.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300_000) throw new TypeError("Approval timeout must be between 1000 and 300000 milliseconds.");
  const pending = new Map();
  function settle(id, outcome) {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    clearTimeout(item.timer);
    item.resolve({ outcome });
    return true;
  }
  function request(params) {
    const id = randomUUID();
    const approval = {
      id,
      toolName: safeLabel(params?.toolName ?? params?.name, "未命名工具"),
      reason: safeLabel(params?.reason ?? params?.description, "Agent 请求执行一项工具操作。"),
    };
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(id, "rejected"), timeoutMs);
      pending.set(id, { resolve, timer });
      try { sendToRenderer(approval); } catch { settle(id, "rejected"); }
    });
  }
  function respond(id, outcome) {
    if (typeof id !== "string" || id.length > 64 || !["allowed-once", "rejected"].includes(outcome)) return false;
    return settle(id, outcome);
  }
  function rejectAll() { for (const id of pending.keys()) settle(id, "rejected"); }
  return Object.freeze({ request, respond, rejectAll, getPendingCount: () => pending.size });
}
