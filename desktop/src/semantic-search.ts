import { Worker } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cosine, indexName, titleText, unpack, vectorKey, version } from "./vector-format.ts";

// One inference at a time. The local worker can be terminated even if the
// runtime stops responding. Queries live for one investigation, never on disk.
function localEncoder() {
  const url = new URL(
    import.meta.url.endsWith(".ts") ? "../build/embedding-worker.mjs" : "./embedding-worker.mjs",
    import.meta.url,
  );
  let worker: Worker | undefined;
  let idle: NodeJS.Timeout | undefined;
  let waiting = Promise.resolve();
  function submit(texts: string[], query: boolean, signal: AbortSignal) {
    const task = waiting.then(async () => {
      signal.throwIfAborted();
      clearTimeout(idle);
      const w = (worker ??= new Worker(url, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 448 } }));
      return new Promise<Float32Array[]>((resolve, reject) => {
        const fail = () => done(null);
        const done = (vectors: Float32Array[] | null) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", fail);
          w.off("message", done).off("exit", fail).off("error", fail);
          if (!vectors || vectors.length !== texts.length) {
            worker = undefined;
            void w.terminate();
            reject(new Error("Local inference unavailable"));
          } else {
            idle = setTimeout(() => {
              worker = undefined;
              void w.terminate();
            }, 90_000);
            idle.unref();
            w.unref();
            resolve(vectors);
          }
        };
        const timer = setTimeout(fail, 8500);
        signal.addEventListener("abort", fail, { once: true });
        w.once("error", fail).once("exit", fail).once("message", done);
        w.ref();
        w.postMessage({ texts, query });
      });
    });
    waiting = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  return submit;
}

export function createVectorSearch(directory: string, override?: ReturnType<typeof localEncoder>) {
  const encode = override ?? localEncoder();
  const cache = new Map<string, Float32Array>();
  let loaded: Promise<void> | undefined;
  const enabled =
    !!override ||
    (process.env.NEO_EMBEDDINGS !== "off" &&
      existsSync(new URL("../models/e5/model_quantized.onnx", import.meta.url)));
  async function load() {
    try {
      const index = JSON.parse(await readFile(join(directory, indexName), "utf8"));
      if (index.version !== version) return;
      for (const [key, value] of Object.entries(index.rows)) {
        if (typeof value !== "string" || value.length !== 512) continue;
        const vector = unpack(value);
        if (vector) cache.set(key, vector);
      }
    } catch {
      /* A clean install can still rerank a bounded shortlist. */
    }
  }
  return (signal: AbortSignal, onStatus: (state: "local" | "fallback") => void = () => {}) => {
    const queries = new Map<string, Promise<Float32Array[]>>();
    let disabled = !enabled;
    let remaining = 64;
    return async (question: string, candidates: string[], mode: "titles" | "chunks") => {
      const result = new Map<string, number>();
      signal.throwIfAborted();
      if (!candidates.length || !question.trim()) return result;
      if (disabled) {
        onStatus("fallback");
        return result;
      }
      try {
        await (loaded ??= load());
        signal.throwIfAborted();
        const query = question.slice(0, 400);
        const vector = queries.get(query) ?? encode([query], true, signal);
        queries.set(query, vector);
        const [q] = await vector;
        const unique = new Map([...new Set(candidates)].filter(Boolean).map((s) => [s, vectorKey(s)]));
        const missing = [...unique]
          .filter(([, key]) => !cache.has(key))
          .slice(0, Math.min(remaining, mode === "titles" ? 16 : 24));
        remaining -= missing.length;
        for (let i = 0; i < missing.length; i += 8) {
          const batch = missing.slice(i, i + 8);
          const vectors = await encode(
            batch.map(([text]) => text),
            false,
            signal,
          );
          for (const [j, [, key]] of batch.entries()) cache.set(key, vectors[j]);
        }
        for (const [text, key] of unique) {
          const v = cache.get(key);
          if (v) result.set(text, cosine(q, v));
        }
        while (cache.size > 19000) cache.delete(cache.keys().next().value!);
        if (result.size) onStatus("local");
        return result;
      } catch {
        signal.throwIfAborted();
        disabled = true;
        onStatus("fallback");
        return new Map<string, number>();
      }
    };
  };
}
export type SemanticSearch = ReturnType<ReturnType<typeof createVectorSearch>>;

// E5 cosine values are relative signals, not confidence percentages.
// Require separation from the rest of the same pool before promoting a title.
export async function titleMatches(search: SemanticSearch | undefined, question: string, titles: string[]) {
  const scores = new Map<string, number>();
  if (!search || !titles.length) return scores;
  const values = await search(question, titles.map(titleText), "titles");
  if (!values.size) return scores;
  const ranked = [...values].sort((a, b) => b[1] - a[1]);
  const median = ranked[Math.floor(ranked.length / 2)][1];
  const threshold = Math.max(0.835, ranked[0][1] - 0.022, median + 0.022);
  for (const [text, score] of ranked.slice(0, 8)) {
    if (score >= threshold) scores.set(text, score);
  }
  return scores;
}
