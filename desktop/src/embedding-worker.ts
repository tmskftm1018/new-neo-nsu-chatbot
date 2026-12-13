import { parentPort } from "node:worker_threads";
import { openModel } from "./e5-model.ts";
const encode = await openModel();
parentPort!.on("message", async ({ texts, query }: { texts: string[]; query: boolean }) => {
  try {
    const vectors = await encode(texts, query);
    parentPort!.postMessage(vectors);
  } catch {
    parentPort!.postMessage(null);
  }
});
