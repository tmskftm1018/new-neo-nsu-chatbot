import { createAgencyMemo } from "../src/agency-memo.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createActions } from "../src/actions.ts";
import { createCampusInfoSources } from "../src/campus-info-sources.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { reader } from "../src/documents.ts";
import { supplementFromAgency } from "../src/agency-research.ts";
import { shareText } from "../src/renderer/share.ts";
import type { HistoryItem, ResearchStats, CampusInfoResult } from "../src/contracts.ts";
import type { Providers } from "../src/providers.ts";

const date = "2026-12-13T09:00:00.000Z";
const question = "국가근로장학금은 어떻게 신청해?";
const school = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=106316";
const quote = "국가근로장학금 신청은 한국장학재단 홈페이지에서 로그인 후 진행합니다.";
const route = { action: "research", agency: "한국장학재단", topic: "국가근로장학금", field: "신청 방법" };
const url = "https://www.kosaf.go.kr/ko/scholar.do?pg=scholarship05_04_04p";
const agencyTitle = "국가근로장학금 안내";
function page(url: string, title: string, text: string) {
  return {
    title,
    url,
    notices: [],
    links: [],
    passages: [{ id: "", title, url, text, kind: "official" as const }],
  };
}
function fixture(text = question) {
  const prompts: string[] = [],
    queries: string[] = [],
    reads: string[] = [];
  const stats: ResearchStats = { stage: "", boards: 0, pages: 0, modelCalls: 0, webCalls: 0, elapsed: 0 };
  const base: CampusInfoResult = {
    kind: "campus-info",
    question: text,
    checkedAt: date,
    title: "학교 정보 확인",
    format: "overview",
    sections: [],
    sources: [],
    notes: [],
  };
  const mock = { route: { ...route }, quote, decision: "cite", url, title: agencyTitle, body: quote };
  const providers: Providers = {
    async ask(prompt, schema) {
      prompts.push(prompt);
      if (prompt.startsWith("추가 조사 판단")) return schema.parse(mock.route);
      if (prompt.startsWith("기관 원문 대조"))
        return schema.parse({ decision: mock.decision, refs: [{ passageId: "p1", quote: mock.quote }] });
      return schema.parse({ title: "학교 정보 확인", format: "overview", sections: [] });
    },
    async search(q, signal, domains) {
      queries.push(q);
      return [
        "https://www.kosaf.go.kr.evil.org/",
        "http://www.kosaf.go.kr/",
        "https://www.work24.go.kr/login/",
        "https://blog.naver.com/",
        mock.url,
        mock.url,
      ].map((url) => ({ url, title: mock.title }));
    },
  };
  const ctx: Parameters<typeof supplementFromAgency>[0] = {
    result: base,
    providers,
    stats,
    input: { text, kind: "text", seen: "unknown" },
    images: [],
    signal: new AbortController().signal,
    tavily: true,
    remainingMs: 80000,
    reader: {
      async read(address, label, signal, permit) {
        reads.push(address);
        if (!permit?.(address)) throw Error("missing policy");
        return page(mock.url, mock.title, mock.body);
      },
    },
  };
  return { ctx, mock, queries, reads, prompts, base };
}
test("학교 질문 → OCR 단서로 기관 결정 → 공식 원문 대조 → 기록, 복사, 원문 열기", async () => {
  const f = fixture();
  const catalog = createCampusCatalog(undefined, reader);
  const guides = createCampusInfoSources(reader);
  const history: HistoryItem[] = [];
  const title = "2027-1학기 국가근로장학금 1차신청";
  const image = {
    ...page(school, title, "").passages[0],
    text: "신청방법 한국장학재단 모바일 또는 누리집 인증서 필요",
    extraction: "ocr" as const,
    publisherUrl: school,
    fileName: "안내 이미지",
  };
  catalog.latest = async () => undefined;
  catalog.search = async () => ({ bundles: [{ ...page(school, title, ""), passages: [image] }] });
  guides.search = async () => ({ bundles: [], departments: [], missed: 0 });
  const actions = createActions(
    {
      connection: () => ({ model: "mock", gemini: true, tavily: false }),
      async credentials() {
        return { model: "mock", gemini: "mock", tavily: "" };
      },
      history: () => history,
      async addHistory(item) {
        history.push(item);
      },
      async removeHistory() {},
      async updateSettings() {
        throw Error();
      },
    },
    undefined,
    () => f.ctx.providers,
    { catalog, guides, agencyReader: f.ctx.reader },
  );
  const response = await actions.invoke("notice", [{ kind: "text", text: question }]);
  assert.ok(response.ok);
  const item = history[0];
  assert.equal(item.result.agencyGuide?.evidence[0].quote, quote);
  assert.match(
    f.prompts.find((p) => p.startsWith("추가 조사 판단"))!,
    /모바일 또는 누리집/,
  );
  assert.equal(item.stats?.external?.pages, 1);
  assert.equal(item.stats?.webCalls, 0);
  assert.deepEqual(f.reads, [url]);
  assert.match(shareText(item), /전국 공통 안내/);
  assert.match(shareText(item), /www.kosaf.go.kr/);
  assert.deepEqual(await actions.invoke("open", [url]), { ok: true, value: url });
  assert.equal((await actions.invoke("open", [url + "other"])).ok, false);
});
test("다른 분야도 동일한 엔진으로 조사하고 기관 이외의 주소는 읽지 않는다", async () => {
  for (const [agency, topic, address] of [
    ["고용24", "국민내일배움카드", "https://www.work24.go.kr/guide"],
    ["병무청", "입영연기", "https://www.mma.go.kr/guide"],
    ["큐넷", "정보처리기사", "https://www.q-net.or.kr/guide"],
  ]) {
    const f = fixture("김학생인데 " + topic + " 어떻게 신청해?");
    const body = topic + " 신청은 홈페이지 로그인 후 온라인 신청 메뉴에서 진행합니다.";
    Object.assign(f.mock, {
      url: address,
      body,
      quote: body,
      title: topic + " 안내",
      route: { ...route, agency, topic },
    });
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.queries, [topic + " 신청 방법"]);
    assert.deepEqual(f.reads, [address]);
    assert.equal(f.base.agencyGuide?.agency, agency);
    assert.equal(f.prompts.length, 2);
  }
});
test("자체 선발·개인 정보·카톡·첨부·확인된 학교 자료에는 추가 요청 없음", async () => {
  for (const q of [
    "학교 자체 국가근로장학금 선발 기준",
    "도서관 운영시간",
    "제 학번 20261234 국가근로",
    "국가근로 신청 외부 검색 없이 알려줘",
  ]) {
    const f = fixture(q);
    await supplementFromAgency(f.ctx);
    assert.equal(f.prompts.length, 0);
  }
  for (const type of ["kakao", "file", "enough"]) {
    const f = fixture();
    if (type === "kakao") f.ctx.input.kind = "kakao";
    if (type === "file") f.ctx.input.attachment = { name: "a.pdf", bytes: new ArrayBuffer(3) };
    if (type === "enough")
      f.base.sections.push({
        heading: "신청 방법",
        text: quote,
        evidence: [{ title: agencyTitle, url: school, kind: "official", quote }],
      });
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.prompts, []);
  }
});
test("모델의 중지 결정, 승인되지 않은 기관·항목·사업은 실행하지 않는다", async () => {
  for (const change of [
    { action: "stop" },
    { agency: "블로그" },
    { topic: "입영연기", agency: "병무청" },
    { field: "신청 기간" },
    { topic: "개인질문 https://example.org" },
  ]) {
    const f = fixture();
    Object.assign(f.mock.route, change);
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.queries, []);
  }
});
test("리디렉션 이탈·다른 학기·위조 인용·충돌 시 외부 답변을 확정하지 않는다", async () => {
  for (const change of [
    { url: "https://www.kosaf.go.kr.evil.org/" },
    { title: "2016년 2학기 " + agencyTitle },
    { quote: quote + " 내일 마감" },
    { decision: "conflict" },
    { body: "국가근로장학금 신청방법", quote: "국가근로장학금 신청방법" },
  ]) {
    const f = fixture();
    Object.assign(f.mock, change);
    await supplementFromAgency(f.ctx);
    assert.equal(f.base.agencyGuide, undefined);
  }
});
test("외부 자료는 남서울대 공지 판정과 일정을 덮어쓰지 않는다", async () => {
  const f = fixture();
  f.ctx.result = {
    kind: "notice",
    checkedAt: date,
    title: agencyTitle,
    conditions: [],
    notes: [],
    schedule: { end: "2027년 1월 4일", status: "접수 예정", evidence: [] },
    items: [{ id: "1", label: "신청 방법", claim: "", status: "unknown", reason: "미확인", evidence: [] }],
  };
  await supplementFromAgency(f.ctx);
  assert.equal(f.ctx.result.agencyGuide?.agency, route.agency);
  assert.equal(f.ctx.result.schedule?.end, "2027년 1월 4일");
  assert.equal(f.ctx.result.items[0].status, "unknown");
});
test("통신 실패는 학교 결과를 유지하고 사용자의 취소는 전파한다", async () => {
  const f = fixture();
  f.ctx.providers.ask = async () => {
    throw Error("offline");
  };
  await supplementFromAgency(f.ctx);
  assert.equal(f.base.agencyGuide, undefined);
  assert.match(f.base.notes.join(" "), /추가 검증/);
  const ctrl = new AbortController();
  f.ctx.signal = ctrl.signal;
  ctrl.abort();
  await assert.rejects(() => supplementFromAgency(f.ctx), /abort/i);
});
test("허용된 기관의 새 사업도 학교 공식 제목과 질문이 일치할 때만 검색한다", async () => {
  for (const [from, ok] of [
    [school, true],
    ["https://example.org/", false],
  ] as const) {
    const f = fixture("미래성장장학금 신청 방법 알려줘");
    const topic = "미래성장장학금";
    const body = topic + " 신청은 홈페이지에서 로그인 후 온라인으로 가능합니다.";
    Object.assign(f.mock, { title: topic + " 안내", body, quote: body, route: { ...route, topic } });
    f.base.sources.push({ label: "[한국장학재단] 미래성장장학금 신청 안내", url: from });
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.queries, ok ? [topic + " 신청 방법"] : []);
    assert.equal(Boolean(f.base.agencyGuide), ok);
  }
});
test("기관 일정은 질문의 연도 및 학기와 일치하는 자료만 채택한다", async () => {
  for (const term of ["2027학년도 1학기", "2027학년도 2학기", "2026학년도 1학기", ""]) {
    const f = fixture("다음 학기 국가장학금 신청 기간 알려줘");
    const topic = "국가장학금";
    const body = "신청 기간은 2월 4일부터 2월 12일까지입니다.";
    Object.assign(f.mock, {
      title: term + " " + topic,
      body,
      quote: body,
      route: { ...route, topic, field: "신청 기간" },
    });
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.queries, ["국가장학금 신청 기간 2027년 1학기"]);
    assert.equal(Boolean(f.base.agencyGuide), term === "2027학년도 1학기");
  }
});
test("기관 본문을 읽더라도 외부 호스트의 첨부와 OCR은 확정 근거에서 제외", async () => {
  for (const change of [
    { publisherUrl: "https://fake.org/" },
    { url: "https://fake.org/" },
    { extraction: "ocr" as const },
  ]) {
    const f = fixture();
    f.ctx.reader.read = async () => {
      const b = page(url, agencyTitle, quote);
      Object.assign(b.passages[0], change);
      return b;
    };
    await supplementFromAgency(f.ctx);
    assert.equal(f.base.agencyGuide, undefined);
  }
});
test("기관 한 곳과 원문 세 건까지만 조회하고 남은 시간이 짧으면 중단한다", async () => {
  const f = fixture("국가장학금 신청 방법 알려줘");
  f.mock.route.topic = "국가장학금";
  f.ctx.providers.search = async () => Array.from({ length: 9 }, (_, i) => ({ title: "국가장학금", url: url + i }));
  await supplementFromAgency(f.ctx);
  assert.equal(f.reads.length, 3);
  const short = fixture();
  short.ctx.remainingMs = 3000;
  await supplementFromAgency(short.ctx);
  assert.equal(short.prompts.length, 0);
});
test("다음 학기 공지의 전년도 11월 접수와 다른 회차를 구별한다", async () => {
  for (const round of ["1차", "2차"]) {
    const f = fixture("2027학년도 1학기 국가장학금 1차 신청 기간 알려줘");
    const topic = "국가장학금";
    const body = "신청 기간은 2026년 11월 24일부터 12월 18일까지입니다.";
    Object.assign(f.mock, {
      title: "2027학년도 1학기 " + topic + " " + round,
      body,
      quote: body,
      route: { ...route, topic, field: "신청 기간" },
    });
    await supplementFromAgency(f.ctx);
    assert.equal(Boolean(f.base.agencyGuide), round === "1차");
  }
});
test("같은 질문도 원문을 매번 다시 열고 인용이 달라지면 이전 결과를 재사용하지 않는다", async () => {
  let time = 0;
  const memo = createAgencyMemo(() => time);
  async function run(changes = {}, source = "기존 공지") {
    const f = fixture();
    f.ctx.memo = memo;
    f.base.sources = [{ url: school, label: source }];
    Object.assign(f.mock, changes);
    await supplementFromAgency(f.ctx);
    assert.deepEqual(f.reads, [url]);
    return f;
  }
  const first = await run();
  assert.equal(first.prompts.length, 2);
  const repeat = await run();
  assert.equal(repeat.prompts.length, 0);
  assert.equal(repeat.ctx.stats.reusedAI, 2);
  assert.deepEqual(repeat.base.agencyGuide, first.base.agencyGuide);
  const changed = await run({ body: "국가근로장학금 홈페이지의 온라인 신청 방법이 변경되었습니다." });
  assert.equal(changed.prompts.length, 1);
  assert.equal(changed.base.agencyGuide, undefined);
  assert.equal((await run({}, "수정 공지")).prompts.length, 2);
  time += 300001;
  assert.equal((await run()).prompts.length, 2);
  memo.clear();
  assert.equal((await run()).prompts.length, 2);
});
test("근거 미확인 결과와 사용자별 세션의 AI 판단은 공유하지 않는다", async () => {
  const a = createAgencyMemo(),
    b = createAgencyMemo();
  for (const [memo, decision] of [
    [a, "missing"],
    [a, "cite"],
    [b, "cite"],
  ] as const) {
    const f = fixture();
    f.ctx.memo = memo;
    f.mock.decision = decision;
    await supplementFromAgency(f.ctx);
    assert.equal(f.prompts.length, 2);
  }
});
