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

export async function restoreWindow({
  windowCount,
  server,
  createWindow,
  onError = () => {},
}) {
  if (windowCount !== 0 || !server?.listening) return false;
  try {
    await createWindow(getListeningPort(server));
    return true;
  } catch (error) {
    await onError(error);
    return false;
  }
}
