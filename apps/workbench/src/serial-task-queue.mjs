export function createSerialTaskQueue() {
  let tail = Promise.resolve();
  let pending = 0;

  function run(task) {
    if (typeof task !== "function") throw new TypeError("Queued task must be a function.");
    pending += 1;
    const operation = tail.then(task, task);
    tail = operation.then(
      value => { pending -= 1; return value; },
      () => { pending -= 1; },
    );
    return operation;
  }

  return {
    run,
    get pending() { return pending; },
    async idle() { await tail; },
  };
}
