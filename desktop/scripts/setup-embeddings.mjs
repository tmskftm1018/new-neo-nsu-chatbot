// Explicit setup only. Runtime never contacts a model registry.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const version = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
const directory = fileURLToPath(new URL("../models/e5/", import.meta.url));
const files = [
  ["tokenizer_config.json", 443, "059214673d9d6d2ee319411e2ffec8c024b816d5"],
  ["tokenizer.json", 17082730, "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"],
  ["onnx/model_quantized.onnx", 118308185, "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"],
];
await mkdir(directory, { recursive: true });
for (const [name, size, digest] of files) {
  const path = join(directory, name.split("/").pop());
  const check = (bytes) =>
    bytes?.length === size &&
    (digest.length === 64
      ? createHash("sha256").update(bytes)
      : createHash("sha1")
          .update("blob " + size + "\0")
          .update(bytes)
    ).digest("hex") === digest;
  if (check(await readFile(path).catch(() => null))) continue;
  const r = await fetch("https://huggingface.co/Xenova/multilingual-e5-small/resolve/" + version + "/" + name, {
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) throw Error(name + " HTTP " + r.status);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (!check(bytes)) throw Error("Size or hash mismatch for " + name);
  await writeFile(path + ".part", bytes);
  await rename(path + ".part", path);
  console.log("Verified", name, bytes.length);
}
