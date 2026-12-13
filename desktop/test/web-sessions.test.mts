import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryItem } from "../src/contracts.ts";
import { createWebSessions, webSessionCookie } from "../src/web-sessions.ts";

const key = (token: string) => webSessionCookie + "=" + token;
const settings = { model: "fixture", gemini: "", tavily: "" };

test("separate browsers can investigate at the same time and access only their own records", async () => {
  const sessions = createWebSessions(settings);
  const first = sessions.open();
  const second = sessions.open();
  assert.ok(first && second);
  assert.notEqual(first, second);
  const a = sessions.access(key(first))!;
  const b = sessions.access(key(second))!;
  assert.ok(a && b);
  const study = a("sample", ["campus"]);
  const busy = a("sample", []);
  const other = b("sample", []);
  const [result, blocked, secondResult] = await Promise.all([study, busy, other]);
  assert.ok(result.ok && secondResult.ok);
  assert.equal(blocked.ok, false);
  const record = result.value as HistoryItem;
  const otherRecord = secondResult.value as HistoryItem;
  assert.deepEqual(await a("history", []), { ok: true, value: [record] });
  assert.deepEqual(await b("history", []), { ok: true, value: [otherRecord] });
  await b("remove", [record.id]);
  assert.deepEqual(await a("history", []), { ok: true, value: [record] });
  assert.equal(sessions.open(key(first)), first);
});

test("idle sessions expire and an unknown browser cookie cannot recover another session", async () => {
  let time = 0;
  const sessions = createWebSessions(settings, () => time);
  const token = sessions.open()!;
  assert.equal(sessions.access(key("A".repeat(43))), undefined);
  const handler = sessions.access(key(token))!;
  assert.ok((await handler("sample", ["campus"])).ok);
  time = 30 * 60_000;
  assert.equal(sessions.access(key(token)), undefined);
  const replacement = sessions.open(key(token))!;
  assert.notEqual(token, replacement);
  assert.deepEqual(await sessions.access(key(replacement))!("history", []), { ok: true, value: [] });
});
