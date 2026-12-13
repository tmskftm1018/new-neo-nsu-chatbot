import { createHash } from "node:crypto";
export const version = "e5-761b726d-96-v1";
export const indexName = "nsu-vectors-v1.json";
export const vectorKey = (text: string) =>
  createHash("sha256")
    .update(version + "\n" + text)
    .digest("base64url");
export function pack(v: Float32Array) {
  const scale = Math.max(...v.map(Math.abs)) || 1;
  return Buffer.from(Int8Array.from(v, (x) => Math.round((x * 127) / scale))).toString("base64");
}
export function unpack(data: string) {
  const v = new Int8Array(Buffer.from(data, "base64"));
  if (v.length !== 384) return;
  const norm = Math.hypot(...v);
  return norm > 0 ? Float32Array.from(v, (n) => n / norm) : undefined;
}
export function cosine(a: Float32Array, b: Float32Array) {
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}
export function titleText(text: string) {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 160);
}
export function menuText(target: { title: string; group: string }, body?: string) {
  return titleText(
    [target.title, target.group.split(">").at(-1)?.trim(), body?.slice(0, 115)].filter(Boolean).join(" "),
  );
}
