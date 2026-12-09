export function getUixtToolFailure(result) {
  if (result?.isError) {
    return result.error?.message || "UIXT MCP tool reported an error.";
  }
  if (result?.structuredContent?.success === false) {
    return result.structuredContent.message || "UIXT tool reported an unsuccessful result.";
  }
  for (const item of result?.content || []) {
    if (item?.type !== "text" || typeof item.text !== "string") continue;
    try {
      const payload = JSON.parse(item.text);
      if (payload?.success === false) return payload.message || "UIXT tool reported an unsuccessful result.";
    } catch {}
  }
  return null;
}
