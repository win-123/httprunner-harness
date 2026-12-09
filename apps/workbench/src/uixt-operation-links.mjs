export function linkUixtOperationArtifacts({ audit, operationId, sessionId, screenshots = [], screenshotCaptureErrors = [] } = {}) {
  const linkedSessionId = audit?.before?.sessionId ?? sessionId ?? null;
  const linkedScreenshots = screenshots.map(({ id, mimeType, bytes, capturedAt, url, operationId: screenshotOperationId, sessionId: screenshotSessionId }) => ({
    id, mimeType, bytes, capturedAt, url,
    operationId: screenshotOperationId ?? operationId ?? null,
    sessionId: screenshotSessionId ?? linkedSessionId,
  }));
  if (!audit) return { audit: null, sessionId: linkedSessionId };
  return {
    sessionId: linkedSessionId,
    audit: {
      ...audit,
      operationId: operationId ?? audit.operationId,
      before: { ...(audit.before ?? {}), sessionId: linkedSessionId },
      screenshots: linkedScreenshots,
      ...(screenshotCaptureErrors.length ? { screenshotCaptureErrors: screenshotCaptureErrors.map(error => String(error).slice(0, 300)) } : {}),
    },
  };
}
