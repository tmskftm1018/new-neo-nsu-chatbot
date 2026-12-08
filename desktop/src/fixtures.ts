import { runNotice } from "./agent.ts";
import type { Evidence, NoticeInput, NoticeResult } from "./contracts.ts";
import type { Bundle, Passage, Reader } from "./documents.ts";
import type { Providers } from "./providers.ts";
import { runCampusInfo } from "./campus-info.ts";
import { officialBody } from "./documents.ts";

const checkedAt = "2026-12-03T03:00:00Z";
const schoolUrl = "https://campus.contextlens.example/notice";
const schoolPdf = "https://campus.contextlens.example/rules.pdf";
const yearQuote = "신청 대상은 1학년 재학생으로 제한합니다.";
const schoolTitle = "교내 학습지원 장학금";

const sources: Bundle[] = [{
  url: schoolUrl, title: schoolTitle, links: [], notices: [], passages: [
    { id: "", title: schoolTitle, url: schoolUrl, kind: "official", text: "학습지원 장학금 공고 · 신청 방법은 학생지원팀 방문 접수입니다. 접수 마감은 2026년 12월 15일입니다." },
    { id: "", title: schoolTitle, url: schoolPdf, publisherUrl: schoolUrl, page: 3, fileName: "장학금_모집요강.pdf", kind: "official", text: yearQuote },
  ],
}];

function findProof(passages: Passage[], url: string, quote: string) {
  const row = passages.find(row => row.url === url && row.text.includes(quote));
  return { passageId: row?.id ?? "p0", quote };
}

export function sampleDependencies() {
  const counts = { search: 0, model: 0, read: 0 };
  const reader: Reader = {
    async read(url) { counts.read++; return sources.find(source => source.url === url) ?? null; },
    async localPdf() { return []; },
    async image() { return undefined; },
  };
  const providers: Providers = {
    async search(query) {
      counts.search++;
      return query.includes("장학금") ? [{ url: schoolUrl, title: schoolTitle }] : [];
    },
    async ask(prompt, schema, signal) {
      signal.throwIfAborted();
      counts.model++;
      const divider = prompt.lastIndexOf("\n자료 ");
      const data = divider >= 0 ? JSON.parse(prompt.slice(divider + 4)) : null;
      const passages: Passage[] = data?.passages ?? [];
      let result: unknown;
      if (prompt.startsWith("사용자가 확인하려는")) {
        result = { title: schoolTitle, query: "학습지원 장학금", items: [
          { id: "1", label: "신청 대상", claim: "2학년이 장학금을 신청할 수 있나요?" },
          { id: "2", label: "접수 마감", claim: "접수 마감 날짜" },
          { id: "3", label: "신청 방법", claim: "방문 접수 방법" },
        ] };
      } else if (prompt.startsWith("각 확인 항목")) {
        result = { items: [
          { id: "1", status: "contradicted", reason: "요강에서 1학년 재학생으로 확인했어요.", refs: [findProof(passages, schoolPdf, yearQuote)] },
          { id: "2", status: "supported", reason: "2026년 12월 15일에 마감해요.", refs: [findProof(passages, schoolUrl, "접수 마감은 2026년 12월 15일입니다.")] },
          { id: "3", status: "supported", reason: "학생지원팀에 방문해서 제출해요.", refs: [findProof(passages, schoolUrl, "신청 방법은 학생지원팀 방문 접수입니다.")] },
        ], conditions: [
          { kind: "year", value: 1, ref: findProof(passages, schoolPdf, yearQuote) },
          { kind: "enrolled", value: true, ref: findProof(passages, schoolPdf, yearQuote) },
        ] };
      } else {
        throw new Error("Unexpected sample prompt");
      }
      return schema.parse(result);
    },
  };
  return { reader, providers, counts };
}

const simulated = "샘플 자료와 모의 API 응답으로 조사했어요. 실제 공고가 아닙니다.";
const removeSampleLinks = (proof: Evidence): Evidence => ({ ...proof, url: undefined, publisherUrl: undefined });

export async function sampleCampusInfo(signal: AbortSignal) {
  const guide = "졸업 심사는 학과 기준에 따라 논문, 졸업시험, 작품 발표 중 지정된 방식으로 진행합니다.";
  const bundle = officialBody("<p>" + guide + "</p>", "샘플 학사안내", "https://www.nsu.ac.kr/?m1=page%25&menu_id=141%25");
  const result = await runCampusInfo({
    async search() { return { bundles: [bundle], departments: [], missed: 0 }; },
  }, {
    async ask(_prompt, schema) {
      return schema.parse({
        title: "졸업논문과 대체 방식", format: "overview",
        sections: [{ heading: "졸업 심사 방식", text: "학과 기준에 따라 논문, 졸업시험, 작품 발표가 졸업 심사에 사용될 수 있어요.", refs: [{ passageId: "p1", quote: guide }] }],
        followUp: "어느 학과의 졸업 기준을 확인할까요?",
      });
    },
  }, "졸업논문 알려줘", signal, checkedAt);
  return {
    ...result, title: "샘플 · " + result.title, notes: [simulated], sources: [],
    sections: result.sections.map(section => ({ ...section, evidence: section.evidence.map(removeSampleLinks) })),
  };
}

export async function sampleNotice(signal: AbortSignal): Promise<NoticeResult> {
  const { reader, providers } = sampleDependencies();
  const input: NoticeInput = { kind: "text", text: "교내 학습지원 장학금은 2학년도 신청할 수 있나요?", seen: "unknown" };
  const result = await runNotice(reader, providers, input, signal, checkedAt);
  return {
    ...result, title: `샘플 · ${result.title}`, notes: [simulated, ...result.notes], applyUrl: undefined,
    items: result.items.map(item => ({ ...item, evidence: item.evidence.map(removeSampleLinks) })),
    conditions: result.conditions.map(item => ({ ...item, evidence: removeSampleLinks(item.evidence) })),
  };
}
