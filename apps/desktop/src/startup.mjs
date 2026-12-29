export function waitForListening(instance) {
  if (instance.listening) return Promise.resolve(instance);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      instance.off("listening", onListening);
      instance.off("error", onError);
    };
    const onListening = () => {
      cleanup();
      resolve(instance);
    };
    const onError = error => {
      cleanup();
      reject(error);
    };
    instance.once("listening", onListening);
    instance.once("error", onError);
  });
}

export function getListeningPort(instance) {
  const address = instance.address();
  if (!address || typeof address === "string" || !Number.isInteger(address.port)) {
    throw new Error("Could not determine local workbench port.");
  }
  return address.port;
}

export function getWorkbenchWindowOpenDecision(rawUrl, port) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { action: "deny" };
  }
  if (url.protocol === "https:") {
    if (url.username || url.password) return { action: "deny" };
    return { action: "external", url: url.href };
  }
  if (
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.port === String(port) &&
    !url.username &&
    !url.password &&
    url.pathname === "/api/reports/view" &&
    Boolean(url.searchParams.get("path"))
  ) return { action: "allow" };
  return { action: "deny" };
}


export function isAllowedReportPreviewNavigation(rawUrl, initialUrl, port) {
  let url;
  let initial;
  try {
    url = new URL(rawUrl);
    initial = new URL(initialUrl);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.port === String(port) &&
    !url.username &&
    !url.password &&
    url.pathname === "/api/reports/view" &&
    Boolean(url.searchParams.get("path")) &&
    url.origin === initial.origin &&
    url.pathname === initial.pathname &&
    url.search === initial.search
  );
}

let restorationPromise = null;

export function restoreWindow({
  windowCount,
  server,
  createWindow,
  onError = () => {},
  canRestore = () => true,
}) {
  if (windowCount !== 0 || !server?.listening || !canRestore()) return Promise.resolve(false);
  if (restorationPromise) return restorationPromise;
  const operation = (async () => {
    try {
      if (!canRestore()) return false;
      const created = await createWindow(getListeningPort(server));
      return created !== false && canRestore();
    } catch (error) {
      await onError(error);
      return false;
    }
  })();
  const tracked = operation.finally(() => {
    if (restorationPromise === tracked) restorationPromise = null;
  });
  restorationPromise = tracked;
  return tracked;
}


export function focusWorkbenchWindow(window) {
  if (!window || window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return true;
}
