import type { IncomingMessage, ServerResponse } from "node:http";
import type { Outcome } from "./contracts.ts";

const payloadLimit = 12 * 1024 * 1024;
export type Invoke = (action: string, input: unknown[]) => Promise<Outcome<unknown>>;

export function sendJson(response: ServerResponse, code: number, value: unknown) {
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
}

async function inputOf(request: IncomingMessage): Promise<unknown[]> {
  if (request.headers["content-type"] !== "application/json" || Number(request.headers["content-length"]) > payloadLimit) {
    throw new Error("Bad request type");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > payloadLimit) throw new Error("Request too large");
    chunks.push(part);
  }
  const input: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(input) || input.length > 2) throw new Error("Bad arguments");
  return input;
}

function decodeAttachment(input: unknown[]) {
  const value = input[0];
  if (!value || typeof value !== "object" || !("attachment" in value) || !value.attachment) return;
  const attachment = value.attachment;
  if (typeof attachment !== "object" || !("bytes" in attachment) || typeof attachment.bytes !== "string") throw new Error("Bad attachment");
  const data = Buffer.from(attachment.bytes, "base64");
  if (data.byteLength > 8 * 1024 * 1024) throw new Error("Attachment too large");
  attachment.bytes = Uint8Array.from(data).buffer;
}

export async function replyToAction(request: IncomingMessage, response: ServerResponse, action: string, invoke: Invoke) {
  try {
    const input = await inputOf(request);
    if (action === "notice") decodeAttachment(input);
    const outcome = await invoke(action, input);
    if (outcome.ok && outcome.value instanceof Uint8Array) {
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(outcome.value);
    } else sendJson(response, 200, outcome);
  } catch { sendJson(response, 400, { ok: false, message: "입력 내용과 파일 크기를 확인해 주세요." }); }
}
