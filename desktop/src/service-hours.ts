import type { Bundle } from "./documents.ts";
import type { CampusInfoResult } from "./contracts.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";

export function weekdayServiceQuestion(question: string) {
  return (
    /센터|상담소|지원실|도서관|사무실|연구소/.test(question) &&
    /근무|운영|이용\s*시간|몇\s*시|문을?\s*(?:열|닫)|개관|폐관/.test(question) &&
    !/20\d\d|오늘|이번|내일|주말|공휴일|휴무|휴관|토요일|일요일|임시|특별|변경|공지|예약|신청|모집|방문일/.test(
      question,
    )
  );
}

// Answer only explicitly labeled weekday ranges. Keep each period tied to its row.
// An exception, an ambiguous row, or a second requested topic goes to normal retrieval.
export function weekdayServiceHours(question: string, bundles: Bundle[]): CampusInfoResult["sections"] {
  if (
    !weekdayServiceQuestion(question) ||
    /점심|연락|전화|위치|어디|주소|비용|대여|이용법|가능|방법|맞아|맞나요/.test(question)
  )
    return [];
  const periods = ["학기중", "하계", "동계"];
  const normalized = question
    .replace(/여름(?:\s*방학)?/g, "하계")
    .replace(/겨울(?:\s*방학)?/g, "동계")
    .replace(/\s+/g, "");
  const requested = periods.filter((s) => normalized.includes(s));
  if (!requested.length) return [];
  const groups = new Map<string, CampusInfoResult["sections"]>();
  const name = (s: string) => s.replace(/\s+/g, "");
  for (const bundle of bundles) {
    if (
      !officialCampusUrl(bundle.url) ||
      !/(센터|상담소|지원실|도서관|사무실|연구소)$/.test(bundle.title) ||
      !name(question).includes(name(bundle.title))
    )
      continue;
    for (const row of bundle.passages) {
      if (
        row.kind !== "official" ||
        row.extraction ||
        row.fileName ||
        row.url !== bundle.url ||
        !/(?:근무|운영|이용)\s*시간/.test(row.text)
      )
        continue;
      if (/단축|한시|예외|변경|미운영|운영하지|제외|임시|휴관|휴무/.test(row.text)) return [];
      for (const m of row.text.matchAll(
        /(학기\s*중|하계|동계|여름\s*방학|겨울\s*방학)\s*(?:방학)?\s*[:：]?\s*(?:평일|월\s*[~∼\-–]\s*금)\s*(\d{1,2}:[0-5]\d)\s*[~∼\-–]\s*(\d{1,2}:[0-5]\d)(?!\d)/g,
      )) {
        const period = name(m[1]).replace("여름방학", "하계").replace("겨울방학", "동계");
        if (!requested.includes(period)) continue;
        const start = m[2].padStart(5, "0"),
          end = m[3].padStart(5, "0");
        if (start >= end || end > "23:59") return [];
        const text = start + " ~ " + end;
        const previous = groups.get(period) ?? [];
        if (previous.some((s) => s.text !== text)) return [];
        if (!previous.length)
          groups.set(period, [
            {
              heading: period === "학기중" ? "학기 중 평일" : period === "하계" ? "여름방학 평일" : "겨울방학 평일",
              text,
              evidence: [{ kind: "official", title: bundle.title, url: bundle.url, quote: m[0] }],
            },
          ]);
      }
    }
  }
  return requested.every((key) => groups.has(key)) ? requested.flatMap((k) => groups.get(k)!) : [];
}
