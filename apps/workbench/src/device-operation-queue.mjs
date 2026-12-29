const deviceKey = device => device ? `${device.platform}:${device.serial}` : "global";

export function createDeviceOperationQueue({ maxConcurrentDevices = 2 } = {}) {
  if (!Number.isInteger(maxConcurrentDevices) || maxConcurrentDevices < 1 || maxConcurrentDevices > 8) {
    throw new RangeError("maxConcurrentDevices must be between 1 and 8.");
  }
  const queue = [];
  const lockedDevices = new Set();
  let globalLocked = false;
  let active = 0;
  let closed = false;
  let shutdownError = null;
  const idleWaiters = new Set();

  function createShutdownError() {
    const error = new Error("Device operation queue is shutting down.");
    error.statusCode = 503;
    error.code = "DEVICE_OPERATION_QUEUE_CLOSED";
    error.uixtShutdownCancellation = true;
    return error;
  }

  function notifyIdle() {
    if (active !== 0 || queue.length !== 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function drain() {
    if (closed) {
      while (queue.length) queue.shift().reject(shutdownError || createShutdownError());
      notifyIdle();
      return;
    }
    for (let index = 0; index < queue.length && active < maxConcurrentDevices;) {
      const task = queue[index];
      if (globalLocked) break;
      if (task.deviceKey === "global") {
        if (active > 0) break;
      } else {
        const globalBarrier = queue.findIndex(item => item.deviceKey === "global");
        if (globalBarrier >= 0 && index > globalBarrier) break;
        if (lockedDevices.has(task.deviceKey)) { index += 1; continue; }
      }
      queue.splice(index, 1);
      active += 1;
      if (task.deviceKey === "global") globalLocked = true;
      else lockedDevices.add(task.deviceKey);
      Promise.resolve().then(task.operation).then(task.resolve, task.reject).finally(() => {
        active -= 1;
        if (task.deviceKey === "global") globalLocked = false;
        else lockedDevices.delete(task.deviceKey);
        drain();
        notifyIdle();
      });
    }
  }

  function runDeviceOperation(operation, device = null) {
    if (typeof operation !== "function") throw new TypeError("Device operation must be a function.");
    return new Promise((resolve, reject) => {
      if (closed) { reject(shutdownError || createShutdownError()); return; }
      queue.push({ deviceKey: deviceKey(device), operation, resolve, reject });
      drain();
    });
  }

  runDeviceOperation.close = () => {
    if (closed) return;
    closed = true;
    shutdownError = createShutdownError();
    drain();
  };
  runDeviceOperation.reopen = () => {
    closed = false;
    shutdownError = null;
    drain();
  };
  runDeviceOperation.waitForIdle = () => {
    if (active === 0 && queue.length === 0) return Promise.resolve();
    return new Promise(resolve => idleWaiters.add(resolve));
  };
  runDeviceOperation.getCapacity = () => ({
    activeDeviceOperations: active,
    maxConcurrentDevices,
    queuedDeviceOperations: queue.length,
  });
  return runDeviceOperation;
}
