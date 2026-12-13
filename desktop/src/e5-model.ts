import { readFile } from "node:fs/promises";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-web/wasm";

export async function openModel() {
  const load = (name: string) => readFile(new URL("../models/e5/" + name, import.meta.url));
  const tokenizer = new Tokenizer(
    JSON.parse((await load("tokenizer.json")).toString()),
    JSON.parse((await load("tokenizer_config.json")).toString()),
  );
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
  const session = await ort.InferenceSession.create(new Uint8Array(await load("model_quantized.onnx")), {
    executionProviders: ["wasm"],
  });
  return async (texts: string[], query = false) => {
    if (!texts.length || texts.length > 16) throw Error("Invalid embedding batch");
    const tokens = texts.map((text) => {
      const ids = tokenizer.encode((query ? "query: " : "passage: ") + text.slice(0, 512)).ids;
      return ids.length <= 96 ? ids : [...ids.slice(0, 95), ids[ids.length - 1]];
    });
    const width = Math.max(...tokens.map((t) => t.length));
    const ids = new BigInt64Array(width * texts.length).fill(1n);
    const mask = new BigInt64Array(ids.length);
    tokens.forEach((row, i) =>
      row.forEach((id, j) => {
        ids[i * width + j] = BigInt(id);
        mask[i * width + j] = 1n;
      }),
    );
    const tensor = (data: BigInt64Array) => new ort.Tensor("int64", data, [texts.length, width]);
    const output = await session.run({
      input_ids: tensor(ids),
      attention_mask: tensor(mask),
      token_type_ids: tensor(new BigInt64Array(ids.length)),
    });
    const hidden = output.last_hidden_state.data as Float32Array;
    if (hidden.length !== ids.length * 384) throw Error("Unexpected embedding dimensions");
    // L2 normalization cancels the divisor in masked average pooling.
    return tokens.map((row, i) => {
      const vector = new Float32Array(384);
      for (let j = 0; j < row.length; j++) {
        const offset = (i * width + j) * 384;
        for (let d = 0; d < 384; d++) vector[d] += hidden[offset + d];
      }
      const norm = Math.hypot(...vector);
      if (!Number.isFinite(norm) || !norm) throw Error("Invalid embedding");
      return vector.map((v) => v / norm);
    });
  };
}
