const APPROVAL_METHOD = "approval/request";
const VALID_OUTCOMES = new Set(["allowed-once", "rejected", "cancelled"]);

function invalidRequest(message) {
  const error = new Error(message);
  error.code = "INVALID_HARNESS_APPROVAL_REQUEST";
  return error;
}

/**
 * Adapt the official DeepSeek Harness SDK server-to-client approval request
 * into the desktop host's explicit approval callback.
 *
 * Install this handler with:
 *   harness.client.start();
 *   harness.client.onRequest(createHarnessApprovalRequestHandler({ requestApproval }));
 *   await harness.start(); // approvalRequests: true
 *
 * The callback must return true to grant this single tool operation. Every
 * other value fails closed. The SDK protocol's one-shot decision is returned
 * unchanged as an allowed-once/rejected/cancelled outcome.
 */
export function createHarnessApprovalRequestHandler({ requestApproval } = {}) {
  if (typeof requestApproval !== "function") {
    throw new TypeError("A host approval request callback is required.");
  }

  return async function handleHarnessRequest(method, params) {
    if (method !== APPROVAL_METHOD) {
      const error = new Error("Unsupported DeepSeek Harness server request: " + String(method));
      error.code = "UNSUPPORTED_HARNESS_REQUEST";
      throw error;
    }

    if (!params || typeof params !== "object" || Array.isArray(params)
      || typeof params.sessionId !== "string" || !params.sessionId
      || typeof params.toolName !== "string" || !params.toolName
      || (params.callId !== undefined && typeof params.callId !== "string")
      || (params.reason !== undefined && typeof params.reason !== "string")) {
      throw invalidRequest("DeepSeek Harness approval request is missing valid sessionId/toolName metadata.");
    }

    const decision = await requestApproval(Object.freeze({
      sessionId: params.sessionId,
      toolName: params.toolName,
      callId: params.callId ?? null,
      reason: params.reason ?? null,
      risk: "control",
    }));

    const outcome = decision === true
      ? "allowed-once"
      : decision === "cancelled" ? "cancelled" : "rejected";

    if (!VALID_OUTCOMES.has(outcome)) return { outcome: "rejected" };
    return { outcome };
  };
}
