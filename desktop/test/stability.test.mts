import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocumentQueue, runDocumentWorker } from "../src/document-runner.ts";
import { createCampusCoverage, classifyMenu } from "../src/campus-coverage.ts";
import { officialBody } from "../src/documents.ts";
import { weekdayServiceHours } from "../src/service-hours.ts";
import { createCampusInfoSources } from "../src/campus-info-sources.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { createActions } from "../src/actions.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { ModelUnavailableError } from "../src/providers.ts";
const signal = new AbortController().signal;
test("취소된 문서는 대기열에서 빠지고 실패한 작업도 슬롯을 돌려준다", async () => {
  const run = createDocumentQueue(1);
  const gate = Promise.withResolvers<void>();
  const first = run(signal, async () => {
    await gate.promise;
    throw Error("read error");
  });
  const controller = new AbortController();
  const second = run(controller.signal, async () => assert.fail("cancelled"));
  const third = run(signal, async () => 42);
  controller.abort();
  await assert.rejects(second, { name: "AbortError" });
  gate.resolve();
  await assert.rejects(first, /read error/);
  assert.equal(await third, 42);
});
test("결과 없이 정상 종료한 워커와 무응답 워커가 다음 작업을 막지 않음", async () => {
  const invoke = (code: string, ms = 2000) =>
    runDocumentWorker(new URL("data:text/javascript," + encodeURIComponent(code)), {}, AbortSignal.timeout(ms));
  await assert.rejects(invoke("void 0"), /before reporting/);
  await assert.rejects(invoke("setInterval(()=>{},1000)", 80), { name: "TimeoutError" });
  assert.equal(await invoke("import {parentPort} from 'node:worker_threads';parentPort.postMessage(7)"), 7);
});
test("검색과 개인 조회는 동적 메뉴로 분리하고 실패한 메뉴만 다시 읽는다", async () => {
  const url = "https://nsulib.nsu.ac.kr/";
  const mk = (title: string, path: string) => ({ title, url: url + path, group: "" });
  const targets = [
    mk("검색", "search/laz"),
    mk("대출조회/연장", "profile"),
    mk("운영안내", "guide"),
    mk("서비스", "services"),
  ];
  const tracker = createCampusCoverage([{ name: "도서관", url }]);
  tracker.listed(url, targets);
  tracker.checked(targets[2], null);
  assert.deepEqual(tracker.nextBatch("retry"), [targets[2]]);
  assert.deepEqual(tracker.nextBatch(), [targets[3]]);
  assert.equal(classifyMenu(targets[0]).dynamic, true);
  tracker.checked(targets[2], officialBody("<p>공식 안내</p>", "안내", targets[2].url));
  assert.deepEqual(tracker.nextBatch("retry"), []);
});
test("기관별 운영시간은 하계·동계 근거가 한 쌍일 때만 답하고 예외와 충돌을 거른다", () => {
  const q = "가상지원센터의 여름방학과 겨울방학 평일 운영시간은?";
  const make = (s: string) =>
    officialBody("<p>운영 시간 " + s + "</p>", "가상지원센터", "https://www.nsu.ac.kr/service");
  const a = make("하계 평일 10:00~14:00 동계 월~금 08:30~16:30");
  const rows = weekdayServiceHours(q, [a]);
  assert.deepEqual(
    rows.map((r) => r.text),
    ["10:00 ~ 14:00", "08:30 ~ 16:30"],
  );
  assert.equal(rows[1].evidence[0].quote, "동계 월~금 08:30~16:30");
  assert.deepEqual(weekdayServiceHours(q, [a, make("동계 월~금 08:30~17:00")]), []);
  assert.deepEqual(weekdayServiceHours(q, [make("동계 월~금 08:30~16:30")]), []);
  assert.deepEqual(weekdayServiceHours(q + " 오늘은?", [a]), []);
  assert.deepEqual(weekdayServiceHours(q, [make("하계 평일 10:00~14:00 동계 월~금 08:30~16:30 예외 있음")]), []);
});
test("Gemini 사용 한도 도달 후 다음 요청은 재호출 없이 원문을 안내", async () => {
  const reader = sampleDependencies().reader;
  const catalog = createCampusCatalog(undefined, reader);
  const guides = createCampusInfoSources(reader);
  catalog.latest = async () => undefined;
  catalog.search = async () => ({ bundles: [] });
  guides.search = async () => ({
    departments: [],
    missed: 0,
    bundles: [officialBody("<p>도서관 운영 시간은 평일 오전 9시입니다.</p>", "도서관", "https://www.nsu.ac.kr/guide")],
  });
  let calls = 0;
  const actions = createActions(
    {
      connection: () => ({ model: "fake", gemini: true, tavily: false }),
      async credentials() {
        return { model: "fake", gemini: "mock", tavily: "" };
      },
      history: () => [],
      async addHistory() {},
      async removeHistory() {},
      async updateSettings() {
        throw Error("Not expected");
      },
    },
    undefined,
    () => ({
      async ask() {
        calls++;
        throw new ModelUnavailableError("Gemini 사용 한도에 도달했어요.");
      },
      async search() {
        assert.fail("unused");
      },
    }),
    { catalog, guides },
  );
  for (let i = 0; i < 2; i++) {
    const r = await actions.invoke("notice", [{ kind: "text", text: "도서관 운영 시간은?", seen: "unknown" }]);
    assert.ok(r.ok);
    assert.match(JSON.stringify(r.value), /사용 한도/);
  }
  assert.equal(calls, 1);
});
