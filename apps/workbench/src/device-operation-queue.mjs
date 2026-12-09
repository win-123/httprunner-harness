const deviceKey = device => device ? `${device.platform}:${device.serial}` : "global";

export function createDeviceOperationQueue({ maxConcurrentDevices = 2 } = {}) {
  if (!Number.isInteger(maxConcurrentDevices) || maxConcurrentDevices < 1 || maxConcurrentDevices > 8) {
    throw new RangeError("maxConcurrentDevices must be between 1 and 8.");
  }
  const queue = [];
  const lockedDevices = new Set();
  let globalLocked = false;
  let active = 0;

  function drain() {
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
      });
    }
  }

  function runDeviceOperation(operation, device = null) {
    if (typeof operation !== "function") throw new TypeError("Device operation must be a function.");
    return new Promise((resolve, reject) => {
      queue.push({ deviceKey: deviceKey(device), operation, resolve, reject });
      drain();
    });
  }

  runDeviceOperation.getCapacity = () => ({
    activeDeviceOperations: active,
    maxConcurrentDevices,
    queuedDeviceOperations: queue.length,
  });
  return runDeviceOperation;
}
