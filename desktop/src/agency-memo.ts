import { createHash } from "node:crypto";
import type { ResearchStats } from "./contracts.ts";
import type { Providers } from "./providers.ts";

// Per application/session. Keys are fingerprints, not raw questions or scanned text.
// Only a completed, verified investigation can commit a route and its exact quotes.
export function createAgencyMemo(now = Date.now) {
  const entries = new Map<string, { created: number; value: unknown }>();
  const ttl = 5 * 60_000;
  let generation = 0;
  function clear() {
    generation++;
    entries.clear();
  }
  function start(providers: Providers, stats: ResearchStats, scope: unknown) {
    const version = generation;
    const pending = new Map<string, unknown>();
    const ask: Providers["ask"] = async (prompt, schema, signal, tokens) => {
      signal.throwIfAborted();
      const key = createHash("sha256")
        .update(JSON.stringify([scope, prompt, tokens]))
        .digest("hex");
      const item = entries.get(key);
      if (item && now() >= item.created && now() - item.created < ttl) {
        const parsed = schema.safeParse(item.value);
        if (parsed.success) {
          stats.reusedAI = (stats.reusedAI ?? 0) + 1;
          return parsed.data;
        }
      }
      const output = await providers.ask(prompt, schema, signal, tokens);
      signal.throwIfAborted();
      pending.set(key, output);
      return output;
    };
    function commit() {
      if (generation !== version) return;
      for (const [key, value] of pending) {
        entries.delete(key);
        entries.set(key, { created: now(), value });
      }
      while (entries.size > 32) {
        const first = entries.keys().next();
        if (first.done) break;
        entries.delete(first.value);
      }
    }
    return { providers: { ask, search: providers.search.bind(providers) }, commit };
  }
  return { clear, start };
}
