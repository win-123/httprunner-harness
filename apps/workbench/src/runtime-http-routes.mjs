export function createRuntimeHttpRouteHandler({
  getRuntimeInitializationController,
  getApplicationServiceLifecycle,
} = {}) {
  if (typeof getRuntimeInitializationController !== "function"
    || typeof getApplicationServiceLifecycle !== "function") {
    throw new TypeError("Runtime and application lifecycle accessors are required.");
  }

  return async function handleRuntimeHttpRoute(method, pathname) {
    if (method === "GET" && pathname === "/api/runtime/status") {
      const controller = getRuntimeInitializationController();
      controller.start();
      return { statusCode: 200, body: controller.getSnapshot() };
    }

    if (method === "POST" && pathname === "/api/runtime/retry") {
      const result = getRuntimeInitializationController().retry();
      return {
        statusCode: result.statusCode,
        body: {
          accepted: result.accepted,
          status: result.status,
          ...(result.error ? { error: result.error } : {}),
        },
      };
    }

    if (method === "GET" && pathname === "/api/services/status") {
      return { statusCode: 200, body: getApplicationServiceLifecycle().getStatus() };
    }

    if (method === "POST" && pathname === "/api/services/retry") {
      return { statusCode: 200, body: await getApplicationServiceLifecycle().retry() };
    }

    return null;
  };
}
