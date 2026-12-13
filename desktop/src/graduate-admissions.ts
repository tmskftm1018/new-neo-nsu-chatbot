import { load } from "cheerio";
import type { CampusInfoResult, NoticeInput } from "./contracts.ts";
import type { Reader, publicHtml } from "./documents.ts";

const graduate = "https://gr.nsu.ac.kr";
const intakePages = {
  general: "/kor/21/pdfViewer/CAT006",
  international: "/kor/93/pdfViewer/CAT080",
};

export function graduateAdmissionTarget(text: string) {
  if (!/대학원/.test(text) ||
    !/모집\s*(?:요강|일정|공고|정원|학과)|원서\s*접수|입학\s*(?:안내|전형|지원|절차|신청)|신입생\s*모집|편입학\s*(?:요강|지원|접수)|추가\s*서류\s*제출/.test(text)) return undefined;
  return /국제\s*대학원/.test(text) ? intakePages.international : intakePages.general;
}

function edition(text: string) {
  return {
    year: text.match(/(?<!\d)(20\d{2})\s*학년도/)?.[1],
    phase: text.match(/(?:^|[\s(])(전기|후기)(?=$|\s|\d)/)?.[1],
    round: text.match(/(?<!\d)(\d{1,2})\s*차(?:\s|$)/)?.[1],
  };
}

function officialPdf(href: string | undefined, page: string) {
  if (!href) return undefined;
  try {
    const link = new URL(href, page);
    if (link.origin !== graduate || link.username || link.password ||
      !/^\/attach\/(?:pdf\/)?[\da-f]{32}\/[\da-f]{32}$/i.test(link.pathname)) return undefined;
    return link.href;
  } catch { return undefined; }
}

export async function readGraduateAdmissions(
  input: NoticeInput, getHtml: typeof publicHtml, reader: Pick<Reader, "read">, signal: AbortSignal,
  checkedAt = new Date().toISOString(),
): Promise<CampusInfoResult | undefined> {
  if (input.kind !== "text" || input.verify || input.attachment) return undefined;
  const target = graduateAdmissionTarget(input.text);
  if (!target) return undefined;
  const page = graduate + target;
  const result: CampusInfoResult = {
    kind: "campus-info", title: "대학원 모집요강", question: input.text, checkedAt, format: "overview",
    sections: [], notes: [], sources: [{ label: "남서울대 대학원 모집요강", url: page }],
  };
  const html = await getHtml(page, signal).catch(() => null);
  signal.throwIfAborted();
  if (!html || new URL(html.url).origin !== graduate) {
    result.notes.push("대학원 모집요강 페이지를 읽지 못했어요. 공식 안내에서 확인해 주세요.");
    return result;
  }
  const $ = load(html.html);
  const card = $(".pdf_down").first();
  const title = card.find(".titles").first().text().replace(/\s+/g, " ").trim();
  const current = edition(title);
  const asked = edition(input.text);
  if (!title || Object.entries(asked).some(([key, value]) => value && current[key as keyof typeof current] !== value)) {
    result.sources.push({ label: "이전 대학원 전형 안내", url: page.replace("/pdfViewer/", "/pdfViewers/") });
    result.notes.push("질문의 모집 시기와 일치하는 요강을 확인하지 못했어요. 이전 전형 안내도 확인해 주세요.");
    return result;
  }
  result.title = title;
  const href = card.find("a.down[href]").toArray().find(anchor => /모집\s*요강/.test($(anchor).text()));
  const file = officialPdf(href && $(href).attr("href"), page);
  if (!file) {
    result.notes.push("공식 안내에서 모집요강 PDF 주소를 확인하지 못했어요.");
    return result;
  }
  result.sources.push({ label: "대학원 모집요강 PDF", url: file });
  const relevant = /서류/.test(input.text) ? /모집일정|지원일정|제출서류/ : /모집일정|지원일정|전형일정/;
  result.guidePages = $("a[href='#shotcut'][onclick]").toArray().flatMap(anchor => {
    const heading = $(anchor).text().trim();
    const number = $(anchor).attr("onclick")?.match(/^viewPdfjs\(['"]([1-9]\d?)['"],/i)?.[1];
    return number && relevant.test(heading) ? [{ title: heading, page: Number(number), pdf: true, url: file }] : [];
  });
  const original = await reader.read(file, title, signal).catch(() => null);
  signal.throwIfAborted();
  const labels = /추가\s*서류/.test(input.text) ? /추가\s*서류\s*제출/ : /원서\s*접수/;
  const excerpt = original?.passages.find(row => row.kind === "official" && row.url === file && row.page &&
    !row.extraction && labels.test(row.text) && result.guidePages?.some(entry => entry.page === row.page));
  if (excerpt?.page) {
    result.sections.push({
      heading: "모집요강 원문 발췌", text: excerpt.text,
      evidence: [{ kind: "official", title, url: file, publisherUrl: page, page: excerpt.page, quote: excerpt.text, externalPdf: true }],
    });
  }
  result.notes.push("질문하신 날짜·시각이나 지원 예외를 확정하지 못했어요. 아래 공식 요강의 해당 쪽에서 확인할 수 있어요.");
  return result;
}
