import { test } from "node:test";
import assert from "node:assert/strict";
import { applicationFocus } from "../src/application-focus.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { reader, officialBody } from "../src/documents.ts";
import { investigation } from "../src/investigation.ts";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const date = "2026-12-13T12:13:25Z";
const question = "국가근로장학금은 어떻게 신청해?";
const latest = "2027-1학기 국가근로장학금 1차신청";
const row = (title: string, id = 1) => ({
  id,
  boardId: 3,
  title,
  posted: "2026-11-20 09:03:20",
  modified: "2026-12-07 09:47:18",
  pinned: false,
  attachments: 0,
});
test("같은 사업의 최신 신청과 정정, 상시 안내를 남기고 이전 학기와 다른 업무를 문서 열기 전에 제외", () => {
  const focus = applicationFocus(question, date)!;
  const keep = focus.narrowTitles([row(latest)])!;
  for (const t of [latest, "2027-1학기 국가근로장학금 1차신청 정정", "국가근로장학금 신청 매뉴얼"])
    assert.ok(keep(row(t)));
  for (const t of [
    "2026-2학기 국가근로장학금 3차신청안내",
    "국가근로장학금 입금일 확인 방법",
    "국가근로장학금 희망근로지 신청",
    "서울지방국세청 국가근로장학생 선발 안내",
    "겨울방학 국가근로 모집",
  ])
    assert.equal(keep(row(t)), false);
  assert.equal(focus.narrowTitles([row("2024-2학기 국가근로장학금 신청")]), undefined);
});
test("비교, 연장, 학기 지정, 다른 업무, 복수 제도, 교내 질문에는 최신 신청 필터를 강제하지 않음", () => {
  for (const q of [
    "국가근로 신청 방법과 국가장학금 신청 방법 비교",
    "국가근로 희망근로지 신청 방법",
    "2026학년도 2학기 국가근로 신청 방법",
    "국가근로 신청 연장 방법",
    "교내장학금 신청 방법",
    "복학 신청 방법",
    "국가근로 및 학자금대출 신청 방법",
  ])
    assert.equal(applicationFocus(q, date), undefined, q);
  assert.ok(applicationFocus("국가장학금 신청 방법 알려줘", date));
});
test("목록에서 같은 버전이 확인된 본문만 장시간 재사용하고 수정·불완전·기간 경과 시 새로 읽음", async () => {
  const path = await mkdtemp(join(tmpdir(), "neo-reuse-"));
  try {
    for (const kind of ["same", "oldHtml", "modified", "title", "incomplete", "expired", "missingTimestamp"]) {
      const entry = row(latest);
      const live = { ...entry };
      if (kind === "modified") live.modified = "2026-12-10 11:12:15";
      if (kind === "title") live.title += " (정정)";
      if (kind === "missingTimestamp") live.modified = entry.modified = "2026-12-07";
      const document = {
        entry,
        bundle: officialBody(
          "<p>국가근로 신청 방법은 온라인으로 신청합니다.</p>",
          latest,
          "https://www.nsu.ac.kr/",
        ),
        attachments: 0,
        attachmentsRead: 0,
        bodyRead: true,
        imagesRead: 0,
        retryAttachments: kind === "incomplete",
      };
      if (kind === "oldHtml") delete document.bundle.htmlVersion;
      const fetchedAt = new Date(Date.now() - (kind === "expired" ? 25 : 2) * 3600000).toISOString();
      await writeFile(
        join(path, "nsu-notices.json"),
        JSON.stringify({ listings: [], details: { "3:1": { modified: entry.modified, document, fetchedAt } } }),
      );
      let reads = 0;
      const catalog = createCampusCatalog(path, reader, {
        async list() {
          return { entries: [live], total: 1, rejected: 0 };
        },
        async read() {
          reads++;
          return { ...document, entry: live };
        },
      });
      const run = investigation({ stage: "", boards: 0, pages: 0, modelCalls: 0, webCalls: 0, elapsed: 0 });
      await catalog.search("국가근로장학금", new AbortController().signal, undefined, { boardIds: [3], run });
      assert.equal(reads, kind === "same" ? 0 : 1, kind);
      assert.equal(run.stats.reused ?? 0, kind === "same" ? 1 : 0);
    }
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
test("신청 방법 단독 질문에서만 PDF 날짜·자격 이미지 분석을 미룬다", () => {
  assert.equal(applicationFocus(question, date)?.methodOnly, true);
  for (const q of [
    "국가근로 신청 방법과 마감일",
    "국가근로 신청 방법과 자격",
    "국가장학금 신청 방법과 기간",
    "국가근로 신청 방법 PDF",
    "국가근로 신청 방법과 학점 제한",
  ])
    assert.ok(!applicationFocus(q, date)?.methodOnly, q);
});
test("방법 조회로 만든 PDF 텍스트 캐시를 일정이나 자격의 근거로 사용하지 않는다", async () => {
  const modes: boolean[] = [];
  const entry = { ...row(latest), attachments: 1 };
  const signal = new AbortController().signal;
  const catalog = createCampusCatalog(
    undefined,
    {
      ...reader,
      async read(url, label, abort, permit, textOnly) {
        modes.push(Boolean(textOnly));
        return { ...officialBody("<p>국가근로장학금 신청 방법</p>", label, url), pdfScannedPages: 2 };
      },
    },
    {
      async list() {
        return { entries: [entry], total: 1, rejected: 0 };
      },
      async read(board, id, selected, abort) {
        const bundle = await selected.read("https://www.nsu.ac.kr/document.pdf", "guide.pdf", abort);
        return {
          entry,
          bundle: bundle!,
          bodyRead: true,
          attachments: 1,
          attachmentsRead: 1,
          retryAttachments: false,
          imagesRead: 0,
        };
      },
    },
  );
  for (const methodOnly of [true, true, false, false, true])
    await catalog.search("국가근로장학금", signal, undefined, { boardIds: [3], methodOnly });
  assert.deepEqual(modes, [true, false]);
});
