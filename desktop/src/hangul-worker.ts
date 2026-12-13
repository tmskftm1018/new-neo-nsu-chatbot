import { parentPort, workerData } from "node:worker_threads";
import { readHangulText } from "./hangul-text.ts";

import { readOfficeText } from "./office-text.ts";
parentPort?.postMessage(workerData.type ? await readOfficeText(Buffer.from(workerData.input), workerData.type)
  : await readHangulText(Buffer.from(workerData.input ?? workerData)));
