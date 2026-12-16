import { fixturePhone } from "./synthetic-contact.mts";
import { readWorkStudyApplication } from "../src/work-study-application.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { utils, write } from "cfb";
import { readOfficeText } from "../src/office-text.ts";
import { createActions } from "../src/actions.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { createCampusInfoSources } from "../src/campus-info-sources.ts";
import { checkRef, officialBody, splitPassages } from "../src/documents.ts";
import type { HistoryItem, NoticeResult } from "../src/contracts.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { canContinue, resolveTurn, followUps, threadOf } from "../src/conversation.ts";
import { groundedText } from "../src/evidence-checks.ts";
import { deadlineEvent, shareText } from "../src/renderer/share.ts";
import { rankPassages } from "../src/retrieval.ts";
import { planQuestion } from "../src/question-plan.ts";

const reader = sampleDependencies().reader;
const signal = new AbortController().signal;
const base: NoticeResult = {
  kind: "notice",
  checkedAt: "2026-12-12T06:00:00Z",
  items: [],
  conditions: [],
  notes: [],
  title: "복학",
};
function turn(text: string, previous?: HistoryItem): HistoryItem {
  return { id: text, result: base, turn: { question: text, ...resolveTurn(text, previous) } };
}
test("3단계 후속 질문은 주제와 요청 학기만 이어받고 학기·주제 변경을 구분", () => {
  const a = turn("2027학년도 1학기 복학은 언제야?");
  const b = turn("군 복학도 똑같아?", a);
  const c = turn("그럼 필요한 서류는?", b);
  assert.equal(c.turn?.resolved, "2027학년도 1학기 군복학 그럼 필요한 서류는?");
  assert.deepEqual(
    threadOf(c, [a, b, c]).map((row) => row.id),
    [a.id, b.id, c.id],
  );
  assert.doesNotMatch(resolveTurn("2026학년도 2학기는?", c).resolved, /2027/);
  assert.equal(resolveTurn("그럼 도서관 운영 시간은?", c).parentId, undefined);
  assert.match(resolveTurn("신청 방법은?", c).resolved, /군복학/);
  assert.ok(followUps(c).length > 0);
  assert.doesNotMatch(c.turn!.resolved, /언제/);
});
test("학과·입학연도 답변, 축약 질의, 비공개 자료 격리", () => {
  const first = turn("졸업논문 알려줘");
  const second = turn("컴소과", first);
  assert.match(second.turn!.resolved, /졸업논문/);
  assert.match(resolveTurn("2023년 입학", second).resolved, /컴소과/);
  assert.match(planQuestion("학교 다시 다니려면 어떻게 해야 해?").query, /복학/);
  assert.equal(planQuestion("국근 신청").query, "국가근로장학금 신청");
  for (const text of [fixturePhone("-"), "https://example.com", "2023" + "0".repeat(5), "내 성적 조회"]) {
    assert.equal(canContinue({ text, kind: "text", seen: "unknown" }), false);
  }
  assert.equal(canContinue({ text: "내일 마감", kind: "kakao", seen: "forwarded" }), false);
});
test("긴 자료의 뒤쪽도 검색하고 인용은 원문 일부와 쪽수를 보존", () => {
  const text = "자료 문단입니다. ".repeat(3700) + "구비 서류는 재학증명서 원본입니다.";
  const chunks = splitPassages(text, { kind: "official", title: "신청 안내", page: 8 });
  assert.ok(chunks.every((c) => c.text.length <= 1250 && text.includes(c.text)));
  const best = rankPassages(chunks, "필요한 준비물은?")[0];
  assert.match(best.text, /재학증명서/);
  assert.equal(best.page, 8);
});
test("최신 자료 4건에 필요한 항목이 없으면 다음 공지까지 읽고 범위가 다른 학기는 제외", async () => {
  const reads: number[] = [];
  const catalog = createCampusCatalog(undefined, reader, {
    async list() {
      return {
        total: 7,
        rejected: 0,
        entries: Array.from({ length: 7 }, (_, i) => ({
          id: i + 1,
          boardId: 2,
          pinned: false,
          posted: "2026-12-0" + (7 - i),
          modified: "2026-12-01",
          title: (i === 0 ? "2025" : "2026") + "학년도 2학기 특별프로그램 모집",
        })),
      };
    },
    async read(_b, id, _r, _s, entry) {
      reads.push(id);
      return {
        entry: entry!,
        bundle: officialBody(
          "<p>" + (id === 6 ? "제출 서류는 성적증명서입니다." : "상세 안내") + "</p>",
          entry!.title,
          "https://www.nsu.ac.kr/" + id,
        ),
        attachments: 0,
        attachmentsRead: 0,
        imagesRead: 0,
        bodyRead: true,
        retryAttachments: false,
      };
    },
  });
  const result = await catalog.search("2026학년도 2학기 특별프로그램", signal, undefined, {
    boardIds: [2],
    intent: "필요한 서류는?",
  });
  assert.ok(!reads.includes(1) && reads.includes(6));
  assert.ok(result.bundles.some((b) => b.passages.some((p) => p.text.includes("성적증명서"))));
});
test("원문에 있는 날짜와 시각을 다른 조합으로 붙이거나 출처 없는 설명을 덧붙일 수 없음", () => {
  const proof = { kind: "official" as const, title: "일정", quote: "신청 3월 2일 09:00, 접수 3월 4일 15:00" };
  assert.equal(groundedText("", "3월 2일 15:00", [proof]), false);
  assert.equal(groundedText("", "3월 2일 09:00", [proof]), true);
  assert.equal(groundedText("", "신청 3월 2일 09:00. 기숙사 무료 제공입니다.", [proof]), false);
  const row = { kind: "official" as const, title: "성적", id: "p1", text: "장학금 지원은 평균평점 3.5 이상" };
  assert.equal(
    checkRef({ passageId: "p1", quote: "장학금 지원은 평균평점 3", translation: "" }, new Map([["p1", row]])),
    undefined,
  );
});
function zip(files: Record<string, string>) {
  const cf = utils.cfb_new();
  for (const [path, xml] of Object.entries(files)) utils.cfb_add(cf, path, Buffer.from(xml));
  return Buffer.from(write(cf, { type: "buffer", fileType: "zip", compression: true }));
}
test("워드 문단과 표의 행 번호를 보존하고 삭제된 글자는 근거에서 제외", async () => {
  const bytes = zip({
    "word/document.xml":
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>지원 안내</w:t></w:r><w:del><w:t>삭제</w:t></w:del></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>시작</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>3월 1일</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  });
  const { blocks } = await readOfficeText(bytes, "docx");
  assert.deepEqual(blocks, [
    { text: "지원 안내", locator: "문단 1" },
    { text: "시작 | 3월 1일", locator: "표 1 · 1행" },
  ]);
});
test("엑셀 시트와 행, 공유 문자열을 추출하고 수식·숨김 행·서식 숫자는 제외", async () => {
  const bytes = zip({
    "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="일정" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>신청</t></si></sst>",
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1" hidden="1"><c r="A1"><v>232</v></c></row><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="inlineStr"><is><t>3월 1일</t></is></c><c r="C3"><f>A1</f><v>232</v></c><c r="D3" s="1"><v>60000</v></c></row></sheetData></worksheet>',
  });
  const { blocks, issue } = await readOfficeText(bytes, "xlsx");
  assert.deepEqual(blocks, [{ text: "신청 | 3월 1일", locator: "일정 · 3행" }]);
  assert.equal(issue, "limit");
});
test("달력은 한국 시간 기준으로 변환하고 시각이 없으면 종일, 상충 자료와 예시는 저장하지 않음", () => {
  const url = "https://www.nsu.ac.kr/notice";
  const schedule = {
    status: "접수 기간",
    end: "2027년 1월 1일 08:00",
    evidence: [{ kind: "official" as const, url, title: "공식 공지", quote: "신청" }],
  };
  const result = { ...base, schedule };
  assert.match(deadlineEvent(result, "test")!, /DTSTART:20261231T230000Z/);
  assert.match(shareText({ id: "test", result }), /www.nsu.ac.kr/);
  schedule.end = "2027년 1월 1일 · 시각 미표기";
  assert.match(deadlineEvent(result, "test")!, /DTSTART;VALUE=DATE:20270101/);
  assert.equal(deadlineEvent({ ...result, notes: ["샘플 자료와 모의 API 응답"] }, "test"), undefined);
  schedule.status = "서로 다른 기간이 확인됐어요.";
  assert.equal(deadlineEvent(result, "test"), undefined);
  assert.equal(deadlineEvent(base, "test"), undefined);
});
test("실제 액션 경로에서 후속 질문을 다시 검색하고 삭제된 선행 질문은 거부", async () => {
  const history: HistoryItem[] = [];
  const queries: string[] = [];
  const quote = "도서관 운영 시간은 평일 오전 9시입니다.";
  const catalog = createCampusCatalog(undefined, reader);
  const guides = createCampusInfoSources(reader);
  catalog.latest = async () => undefined;
  catalog.search = async () => ({ bundles: [] });
  guides.search = async (question) => {
    queries.push(question);
    return {
      departments: [],
      missed: 0,
      bundles: [officialBody("<p>" + quote + "</p>", "도서관", "https://www.nsu.ac.kr/guide")],
    };
  };
  const actions = createActions(
    {
      connection: () => ({ model: "fake", gemini: true, tavily: false }),
      async credentials() {
        return { model: "fake", gemini: "mock", tavily: "" };
      },
      history: () => history,
      async addHistory(item) {
        history.push(item);
      },
      async removeHistory() {
        history.shift();
      },
      async updateSettings() {
        throw Error("Not expected");
      },
    },
    undefined,
    () => ({
      async ask(_prompt, schema) {
        this.onUsage?.(25);
        return schema.parse({
          title: "도서관",
          format: "overview",
          sections: [{ heading: "운영 시간", text: quote, refs: [{ passageId: "p1", quote }] }],
        });
      },
      async search() {
        assert.fail("no external call");
      },
    }),
    { catalog, guides },
  );
  const ask = async (text: string, previousId?: string) =>
    actions.invoke("notice", [{ kind: "text", text, previousId }]);
  const first = await ask("도서관 이용 안내");
  assert.ok(first.ok);
  const id = (first.value as HistoryItem).id;
  const next = await ask("운영 시간은?", id);
  assert.ok(next.ok);
  const item = next.value as HistoryItem;
  assert.match(queries.at(-1)!, /도서관 운영 시간/);
  assert.equal(item.turn?.parentId, id);
  assert.equal(item.stats?.modelCalls, 1);
  assert.equal(item.stats?.tokens, 25);
  assert.deepEqual(await actions.invoke("progress", []), { ok: true, value: null });
  await actions.invoke("remove", [id]);
  assert.equal((await ask("위치는?", id)).ok, false);
});
test("겨울방학 연장 공지와 입학연도를 구분하고 다른 학기에 연장 조건을 넘기지 않음", () => {
  const start = turn("2026학년도 겨울방학 국가근로 연장 공지 알려줘");
  assert.equal(
    resolveTurn("그럼 최종 마감 시각은?", start).resolved,
    "2026학년도 겨울방학 국가근로 연장 그럼 최종 마감 시각은?",
  );
  assert.doesNotMatch(resolveTurn("2027년 여름방학은?", start).resolved, /연장|겨울|2026/);
  assert.equal(resolveTurn("2027년 축제 언제야?", start).parentId, undefined);
  const student = turn("졸업요건 알려줘 컴소과 2023년 입학 3학년 재학생");
  assert.match(resolveTurn("예외는?", student).resolved, /2023년 입학/);
  assert.doesNotMatch(resolveTurn("4학년도 해당돼?", student).resolved, /3학년/);
  assert.equal((resolveTurn("예외는?", student).resolved.match(/2023/g) ?? []).length, 1);
});
test("낯선 사업명도 질문과 공식 제목에 공통으로 등장할 때만 이어받음", () => {
  const start = turn("별빛멘토링 신청은 언제야?");
  assert.equal(resolveTurn("서류는?", start).parentId, undefined);
  start.result = {
    ...base,
    schedule: {
      status: "접수 기간",
      evidence: [{ kind: "official", title: "별빛멘토링 신청 안내 별도지시", quote: "기한 확인" }],
    },
  };
  assert.equal(resolveTurn("서류는?", start).resolved, "별빛멘토링 서류는?");
});
test("같은 검색 결과에 다음 학기 공지가 있으면 이전 학기의 무거운 첨부를 읽지 않음", async () => {
  const reads: number[] = [];
  const entries = ["2026-2학기", "2027-1학기"].map((term, index) => ({
    id: index + 1,
    boardId: 3,
    title: term + " 국가근로장학금 1차 신청",
    pinned: false,
    posted: "2026-11-20",
    modified: "2026-11-20",
  }));
  const catalog = createCampusCatalog(undefined, reader, {
    async list() {
      return { total: 2, rejected: 0, entries };
    },
    async read(_b, id, _r, _s, entry) {
      reads.push(id);
      const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=" + id;
      const bundle = officialBody("<p>신청기간 2026.11.24.(화) 09:00 ~ 2027.1.7.(목) 18:00</p>", entry!.title, url);
      return {
        entry: entry!,
        bundle,
        bodyRead: true,
        attachments: 0,
        attachmentsRead: 0,
        imagesRead: 0,
        retryAttachments: false,
      };
    },
  });
  const result = await readWorkStudyApplication(
    catalog,
    { text: "국가근로신청", kind: "text", seen: "unknown" },
    signal,
    "2026-12-12T03:00:00Z",
  );
  assert.deepEqual(reads, [2]);
  assert.equal(result?.title, entries[1].title);
  assert.equal(result?.schedule?.end, "2027년 1월 7일 18:00");
});
