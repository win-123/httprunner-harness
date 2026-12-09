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
