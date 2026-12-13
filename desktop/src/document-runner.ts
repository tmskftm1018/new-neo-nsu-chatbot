import { Worker, type WorkerOptions } from "node:worker_threads";

// Limit concurrent decoders across searches and browser sessions. A cancelled
// request must leave the queue immediately and never start a worker later.
export function createDocumentQueue(limit = 2) {
  if (!Number.isInteger(limit) || limit < 1) throw RangeError("Invalid worker limit");
  let active = 0;
  const waiting = new Set<() => void>();
  return async function run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        waiting.delete(start);
        reject(signal.reason);
      };
      const start = () => {
        waiting.delete(start);
        signal.removeEventListener("abort", cancel);
        active++;
        resolve();
      };
      if (active < limit) start();
      else {
        waiting.add(start);
        signal.addEventListener("abort", cancel, { once: true });
      }
    });
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      active--;
      waiting.values().next().value?.();
    }
  };
}

const queue = createDocumentQueue();

export function runDocumentWorker<T>(url: URL, options: WorkerOptions, signal: AbortSignal) {
  return queue(signal, async () => {
    const worker = new Worker(url, { ...options, execArgv: [] });
    try {
      return await new Promise<T>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        const clear = () => signal.removeEventListener("abort", cancel);
        signal.addEventListener("abort", cancel, { once: true });
        worker.once("message", (result: T) => {
          clear();
          resolve(result);
        });
        worker.once("error", (error) => {
          clear();
          reject(error);
        });
        // A zero exit without a message is also a failure.
        worker.once("exit", (code) => {
          clear();
          reject(Error("Reader exited before reporting a result (" + code + ")"));
        });
      });
    } finally {
      await worker.terminate();
    }
  });
}
