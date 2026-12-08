import type { CampusInfoResult } from "./contracts.ts";
import type { Passage } from "./documents.ts";

export function admissionYear(question: string) {
  const full = question.match(/(?:입학\s*(?:연도|년도)\s*[:은는]?\s*(20\d{2})|(20\d{2})\s*(?:학번|(?:학년도|년)?\s*(?:에\s*)?입학))/);
  if (full) return Number(full[1] ?? full[2]);
  const short = question.match(/(?<!\d)(\d{2})\s*학번/);
  return short ? 2000 + Number(short[1]) : undefined;
}

export function earlyGraduationGpa(question: string, passages: Passage[]): Pick<CampusInfoResult, "sections" | "followUp"> | undefined {
  if (!/조기\s*졸업/.test(question) || !/평점|학번|입학|가능|평균|기준/.test(question)) return undefined;
  const year = admissionYear(question);
  const source = passages.find(row => row.kind === "official" && !row.extraction && row.title === "졸업 및 수료" &&
    row.url && /^https:\/\/(?:www\.)?nsu\.ac\.kr\/\?/.test(row.url) && /총\s*평점평균/.test(row.text));
  const quote = source?.text.match(/총\s*평점평균[이가]?\s+\d(?:\.\d+)?\s*\([^)]+\)(?:\s*[,，·]\s*\d(?:\.\d+)?\s*\([^)]+\))+\s*이상/)?.[0];
  if (!source || !quote) return undefined;
  const rules = [...quote.matchAll(/(\d(?:\.\d+)?)\s*\((20\d{2})(?:\s*[~∼–-]\s*(20\d{2}))?\s*학번\s*(이후|이전|부터|까지)?\)/g)]
    .flatMap(([, gpa, left, right, direction]) => {
      const from = Number(left);
      const through = right ? Number(right) : from;
      if (through < from || Number(gpa) > 4.5) return [];
      const applies = !year || (direction === "이후" || direction === "부터" ? year >= from :
        direction === "이전" || direction === "까지" ? year <= through : year >= from && year <= through);
      return applies ? [{ heading: right ? left + "–" + right + "학번" : left + "학번" + (direction ? " " + direction : ""),
        text: "조기졸업 평점평균 요건은 " + gpa + " 이상입니다.",
        evidence: [{ kind: "official" as const, title: source.title, url: source.url, quote, modifiedAt: source.modifiedAt }],
      }] : [];
    });
  if (year && rules.length !== 1) return undefined;
  if (!rules.length) return undefined;
  return { sections: rules, followUp: year ? undefined : "몇 년도에 입학하셨나요? 입학연도에 해당하는 평점평균 기준을 확인해 드릴게요." };
}
