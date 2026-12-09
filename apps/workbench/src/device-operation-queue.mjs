export function createDeviceOperationQueue() {
  let tail = Promise.resolve();
  return function runDeviceOperation(operation) {
    if (typeof operation !== "function") throw new TypeError("Device operation must be a function.");
    const current = tail.then(operation, operation);
    tail = current.then(() => undefined, () => undefined);
    return current;
  };
}
