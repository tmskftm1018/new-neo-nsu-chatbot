import { admissionTypesIn, officialCampusUrl } from "./campus-info-sources.ts";
import type { CampusInfoResult } from "./contracts.ts";

export function readableCampusHistory(result: CampusInfoResult): CampusInfoResult {
  const raw = result.sections.filter(section => /^PDF \d+쪽 자동 인식$/.test(section.heading));
  const index = result.sections.filter(section => /^모집요강 목차에 표시된 위치는 \d+쪽입니다\.$/.test(section.text));
  if (!raw.length && !index.length) return result;

  const requested = admissionTypesIn(result.question);
  const pdfs = raw.flatMap(section => section.evidence).filter(proof =>
    proof.kind === "official" && proof.externalPdf && proof.extraction === "ocr" && proof.url && officialCampusUrl(proof.url) &&
    (!requested.length || admissionTypesIn(proof.title).every(type => requested.includes(type))),
  );
  const pageLinks = index.flatMap(section => {
    const guide = section.evidence.find(item => item.kind === "official" && item.url && officialCampusUrl(item.url));
    const page = Number(section.text.match(/(\d+)쪽/)?.[1]);
    if (!guide?.url || !Number.isInteger(page) || page < 1 || page > 180) return [];
    const file = pdfs.find(proof => proof.publisherUrl === guide.url)?.url;
    return [{ title: section.heading, url: file ?? guide.url, page, pdf: Boolean(file) }];
  });
  const legacyPages = pageLinks.length ? pageLinks.sort((a, b) =>
    Number(/전형\s*일정/.test(b.title)) - Number(/전형\s*일정/.test(a.title)),
  ) : pdfs.flatMap(proof => proof.url && proof.page ? [{ title: proof.title, url: proof.url, page: proof.page, pdf: true }] : []);
  const notes = result.notes.filter(note => !note.startsWith("모집요강의 일부 쪽에서 글자를 자동 인식했어요."));
  const sections = result.sections.filter(section => !raw.includes(section) && !index.includes(section));
  if (raw.length && !sections.length && !notes.some(note => /확인된 답변|확정하지 못/.test(note))) {
    notes.push("읽을 수 있는 원문에서 확인된 요약이 없어요. 아래에서 공식 자료를 열 수 있어요.");
  }
  return { ...result, sections, notes, guidePages: result.guidePages ?? legacyPages.slice(0, 4) };
}
