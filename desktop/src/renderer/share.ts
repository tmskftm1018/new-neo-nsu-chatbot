import type { HistoryItem, NoticeResult } from "../contracts.ts";
import { relatedGuide, relatedCopy } from "./answer-copy.ts";
import { claimCopy, labels, scheduleCopy, emptyMessage, sectionText, presentNotes } from "./answer-copy.ts";

export function shareText(item: HistoryItem) {
  const result = item.result;
  const lines = [
    result.title,
    (result.kind==="campus-info"&&result.storedOnly?"질문 시각 ":"자료 확인 ") + new Date(result.checkedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) + " (한국 시간)",
  ];
  const related = result.kind === "campus-info" ? relatedGuide(result) : undefined;
  if (result.kind === "campus-info") {
    if(result.scopeLabel&&result.scopeLabel!==result.title)lines.push(result.scopeLabel);
    for (const section of result.sections) lines.push(section.heading + " · " + sectionText(section));
    if (result.followUp) lines.push(result.followUp);
    if (related) lines.push(relatedCopy.title, relatedCopy.help);
    else if (!result.agencyGuide && !result.sections.length && !result.followUp)
      lines.push(emptyMessage(result.notes).title);
  } else {
    const period = result.schedule;
    if (period) {
      lines.push("확인 당시 · " + scheduleCopy(period));
      if (period.originalEnd) lines.push("기존 마감 · " + period.originalEnd);
      if (period.start) lines.push("시작 · " + period.start);
      if (period.end) lines.push("마감 · " + period.end);
    }
    for (const claim of result.items)
      lines.push([claim.label, labels[claim.status], claimCopy(claim)].filter(Boolean).join(" · "));
    if (!result.agencyGuide && !period && !result.items.length)
      lines.push(emptyMessage(result.notes, result.items).title);
  }
  const refs =
    result.kind === "campus-info"
      ? result.sections.flatMap((row) => row.evidence)
      : [...(result.schedule?.evidence ?? []), ...result.items.flatMap((row) => row.evidence)];
  const guide = result.agencyGuide;
  if (guide) {
    lines.push(
      "",
      guide.agency + " · " + guide.topic + " · " + guide.field + " (전국 공통 안내)",
      ...guide.evidence.map((e) => e.quote),
      "남서울대 자체 기준은 학교 공지를 확인해 주세요.",
    );
    refs.push(...guide.evidence);
  }
  const sources = new Set(
    refs
      .filter((e) => e.kind === "official")
      .map((e) => {
        const url = e.publisherUrl ?? e.url;
        return url
          ? [e.title, e.fileName, e.page ? e.page + "쪽" : e.locator, url].filter(Boolean).join(" · ")
          : "";
      })
      .filter(Boolean),
  );
  if (result.kind === "campus-info" && !sources.size)
    for (const link of result.sources) sources.add(link.label + " · " + link.url);
  const complete=refs.length>0&&!result.notes.some(n=>/확인하지 못|보류했어요|충돌|서로 달라/.test(n))&&
    (result.kind==="campus-info"?!result.sections.some(s=>/원문 발췌|원문 인용/.test(s.heading)):
      result.items.every(i=>i.status==="supported"||i.status==="contradicted"));
  const notes=result.notes.filter(n => {
    if(related&&/인용으로 확인된 답변|공식 원문으로 확인하지 못한 항목/.test(n))return false;
    // A per-file failure left over from a neighbouring candidate is not
    // a limitation of a complete cited answer. Retain general verification
    // caveats and failed attachments when the requested facts are missing.
    const file=/^([^·]{1,180})\s+·\s+(?:첨부|PDF|문서|이미지).{0,35}(?:미확인|읽지 못|확인하기 어려)/.exec(n)?.[1].trim();
    return !complete||!file||refs.some(e=>e.fileName===file);
  });
  const {intro,limits}=presentNotes(notes);
  lines.push(...intro,...limits);
  if (sources.size) lines.push("", result.kind==="campus-info"&&result.storedOnly&&!result.sections.length?"저장된 관련 공지":"공식 자료", ...sources);
  return lines.join("\n");
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
const escapeIcs = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/[\r\n]+/g, "\\n")
    .replace(/([,;])/g, "\\$1");
// Fold by UTF-8 octets, including Hangul, rather than splitting UTF-16 characters.
function fold(line: string) {
  const encoder = new TextEncoder();
  let output = "",
    size = 0;
  for (const char of line) {
    const length = encoder.encode(char).length;
    if (size + length > 75) {
      output += "\r\n ";
      size = 1;
    }
    output += char;
    size += length;
  }
  return output;
}
export function deadlineEvent(result: NoticeResult, id: string) {
  const period = result.schedule;
  if (result.notes.some((note) => note.startsWith("샘플 자료")) || /^(샘플|예시) ·/.test(result.title)) return;
  const proof = period?.evidence.find((e) => e.kind === "official" && (e.publisherUrl || e.url));
  if (
    !proof ||
    !period?.end ||
    !/^[a-z\d-]+$/i.test(id) ||
    /서로 다른|변경 공지의 신청 마감 확인 필요/.test(period.status)
  )
    return;
  const match = /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일(?:\s*·?\s*(?:(\d{1,2}):(\d{2})|시각 미표기))?$/.exec(
    period.end,
  );
  if (!match) return;
  const [, y, m, d, h, min] = match;
  const utcDay = Date.UTC(+y, +m - 1, +d);
  if (new Date(utcDay).getUTCDate() !== +d || +m < 1 || +m > 12 || Number(h) > 23 || Number(min) > 59) return;
  const start = utcDay + ((Number(h) - 9) * 60 + Number(min)) * 60000;
  const url = proof.publisherUrl ?? proof.url!;
  const title = "신청 마감 · " + result.title + (h ? "" : " (시간 확인 필요)");
  const dates = h
    ? ["DTSTART:" + stamp(start), "DTEND:" + stamp(start + 60000)]
    : [
        "DTSTART;VALUE=DATE:" + stamp(utcDay).slice(0, 8),
        "DTEND;VALUE=DATE:" + stamp(utcDay + 86400000).slice(0, 8),
      ];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//New Neo//Campus//KO",
    "BEGIN:VEVENT",
    "UID:" + id + "@newneo.local",
    "DTSTAMP:" + stamp(Date.parse(result.checkedAt)),
    ...dates,
    "SUMMARY:" + escapeIcs(title),
    "DESCRIPTION:" + escapeIcs(period.end + " (한국 시간)\n" + url),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}
