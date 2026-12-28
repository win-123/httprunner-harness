export function createPluginHttpRouteHandler({ pluginManager } = {}) {
  if (!pluginManager || typeof pluginManager.list !== "function") throw new TypeError("pluginManager is required");

  return async function handlePluginHttpRoute(method, pathname) {
    if (method === "GET" && pathname === "/api/plugins") {
      return { statusCode: 200, body: { plugins: pluginManager.list() } };
    }
    const match = pathname.match(/^\/api\/plugins\/([a-z0-9][a-z0-9._-]{1,63})\/(enable|disable)$/);
    if (method !== "POST" || !match) return null;
    const [, id, operation] = match;
    try {
      const plugin = operation === "enable"
        ? await pluginManager.enable(id)
        : await pluginManager.disable(id);
      return { statusCode: 200, body: { plugin } };
    } catch (error) {
      const statusCode = error.code === "plugin-required" || error.code?.startsWith("api-") || error.code?.startsWith("runtime-")
        ? 409
        : /^Unknown plugin:/.test(error.message) ? 404 : 500;
      return { statusCode, body: { error: error.message, code: error.code || "PLUGIN_OPERATION_FAILED" } };
    }
  };
}
