import { Worker, type WorkerOptions } from "node:worker_threads";
import { fork } from "node:child_process";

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

// A native PDF rasterizer fault cannot be caught inside a worker thread.
// Contain it in a separate Node process on the Windows local server.
async function isolatedPdf<T>(url:URL,options:WorkerOptions,signal:AbortSignal){
  const child=fork(url,[],{windowsHide:true,serialization:"advanced",silent:true,
    execArgv:["--max-old-space-size=192"]});
  child.stdout?.resume();
  child.stderr?.resume();
  let cancel:()=>void=()=>{};
  try{
    return await new Promise<T>((resolve,reject)=>{
      cancel=()=>reject(signal.reason);
      signal.addEventListener("abort",cancel,{once:true});
      child.once("error",reject);
      child.once("exit",()=>reject(Error("PDF reader exited without a result")));
      child.once("message",value=>resolve(value as T));
      signal.throwIfAborted();
      child.send(options.workerData,(error)=>{if(error)reject(error);});
    });
  }finally{
    signal.removeEventListener("abort",cancel);
    if(child.exitCode===null && child.signalCode===null)child.kill();
  }
}

export function runDocumentWorker<T>(url: URL, options: WorkerOptions, signal: AbortSignal) {
  return queue(signal, async () => {
    if(process.platform==="win32"&&!process.versions.electron&&url.pathname.endsWith("/pdf-worker.mjs")){
      return isolatedPdf<T>(url,options,signal);
    }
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
