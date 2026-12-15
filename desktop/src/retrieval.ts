import { conceptKeys, planQuestion } from "./question-plan.ts";
import { normalized } from "../../lib/verification.ts";
import type { Passage } from "./documents.ts";

const stop =
  /^(?:학교|남서울대(?:학교)?|학년도|공식|안내|관련|알려줘|알려주세요|알려|어떻게|대해서|무엇|어떤|공지(?:사항)?|정보|기준|어디|언제|각각|궁금해|가능|있어|있나요|부탁해|최근|최신)$/;
const particle = /(?:에서는|으로는|에게|에서|까지|인가요|이야|이랑|하고|으로|은|는|이|가|을|를|와|과|의|에|도)$/;
const compact = (s: string) => normalized(s).replace(/[^\p{L}\p{N}]/gu, "");
const canonicalTerm = (text: string) =>
  normalized(text).replace(/(?<!\d)(20\d{2})\s*(?:학년도|년도|년)?\s*[-.]?\s*([12])\s*학기/g, "$1학년도 $2학기");
const termKeys = (text: string) => new Set(canonicalTerm(text).match(/20\d{2}학년도 [12]학기/g) ?? []);

export function queryTerms(query: string) {
  const words = normalized(query).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const keys = new Set<string>();
  for (const word of words) {
    if (stop.test(word) || word.length > 50) continue;
    const stem = word.replace(particle, "");
    if (stem.length >= 2 && !stop.test(stem)) keys.add(stem);
    if (stem !== word && !stop.test(stem)) keys.add(word);
    if (keys.size >= 40) break;
  }
  return [...keys];
}

// BM25 on Korean substrings. Repeated boilerplate contributes little. Preserve the
// original passage and locator for citation verification, never the normalized copy.
export function rankPassages(rows: Passage[], query: string, hints = "") {
  const wanted = termKeys(query);
  // The semester is a scope constraint, not a content word. Counting the
  // year twice (학년 and 학년도) can overpower a unique subject match.
  const terms = queryTerms(canonicalTerm(query)).filter(
    (term) => !wanted.size || !/^(?:20\d{2}학년도?|[12]학기)$/.test(term),
  );
  const queryFeatures = new Set(conceptKeys(query));
  const keys = [...new Set([...terms, ...queryTerms(hints), ...planQuestion(query).expanded])];
  const df = keys.map(() => 0);
  let total = 0;
  const docs = rows.map((row) => {
    const text = compact([row.tableRow?.caption,row.tableHeader,
      ...new Set(row.tableRow?.merged?.map(m => m.value)),row.text].filter(Boolean).join(" "));
    const title = compact(canonicalTerm(row.title) + " " + (row.fileName ?? ""));
    total += text.length;
    const tf = keys.map((key, i) => {
      let count = 0,
        start = 0;
      while (count < 8) {
        const index = text.indexOf(key, start);
        if (index < 0) break;
        count++;
        start = index + key.length;
      }
      if (count) df[i]++;
      return count;
    });
    const features = queryFeatures.size ? conceptKeys(row.title + " " + row.text) : [];
    const common = features.filter(key => queryFeatures.has(key)).length;
    const cosine = common / (Math.sqrt(queryFeatures.size * features.length) || 1);
    return { row, title, text, tf, cosine };
  });
  const average = total / Math.max(1, rows.length) || 1;
  const idf = df.map((n) => Math.log(1 + (rows.length - n + 0.5) / (n + 0.5)));
  // Reward phrase continuity and tolerate spacing, suffixes and compound nouns.
  const grams = new Set(
    terms.flatMap((term) =>
      term.length < 3 ? [] : Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2)),
    ),
  );
  const phrase = compact(query);
  const ranked = docs
    .map(({ row, title, text, tf, cosine }) => {
      const length = 1.2 * (0.4 + (0.6 * text.length) / average);
      let score = keys.reduce(
        (sum, key, i) =>
          sum +
          (i < terms.length ? 1 : 0.15) *
            ((idf[i] * 2.2 * tf[i]) / (tf[i] + length) +
              (title.includes(key) ? (/^\d/.test(key) ? 0.25 : Math.min(3, key.length * 0.55)) : 0)),
        0,
      );
      score += 2.5 * cosine;
      const documentTerms = termKeys(row.title);
      const mismatch = Boolean(wanted.size && documentTerms.size && ![...wanted].some((term) => documentTerms.has(term)));
      if (wanted.size && documentTerms.size) score += mismatch ? -12 : 3;
      if (phrase.length >= 3 && text.includes(phrase)) score += 2;
      if (grams.size) score += [...grams].filter((g) => text.includes(g)).length / grams.size;
      return { row, score, tf, mismatch };
    })
    .sort((a, b) => b.score - a.score);
  // A rare requested field must not disappear behind many repetitions of another.
  const best = new Set(ranked.slice(0, 1));
  for (const index of terms.map((_, i) => i).sort((a, b) => df[a] - df[b])) {
    const hit = ranked.find((d) => !d.mismatch && d.tf[index]);
    if (hit) best.add(hit);
    if (best.size >= 6) break;
  }
  return [...best, ...ranked.filter((hit) => !best.has(hit))].map((hit) => hit.row);
}

export function searchWords(text: string, limit: number) {
  const clean = text.replace(/https?:\/\/[^\s]+|[^\s@]+@[^\s@]+/gi, " ");
  const keys = new Set<string>();
  for (const word of normalized(clean).match(/[가-힣a-z]{2,32}/g) ?? []) {
    if (!stop.test(word)) keys.add(word);
    if (keys.size >= limit) break;
  }
  return [...keys].join(" ");
}

// Short local search keys are only hints for rediscovery. Fetch the current
// official page again before treating any match as evidence.
export function bodyKeys(passages: Passage[]) {
  return searchWords(passages.filter(p => p.kind === "official" && !p.extraction).map(p => p.text).join(" "), 450);
}

// Preserve only Korean terms as OCR retrieval hints. Never synthesize passages,
// dates, prices or citations from the index.
export function imageKeys(passages: Passage[]) {
  const terms = searchWords(passages.filter(p => p.kind === "official" && p.extraction === "ocr")
    .map(p => p.text).join(" "), 200).split(" ").filter(word => /^[가-힣]{2,20}$/.test(word));
  return terms.length >= 3 ? terms.join(" ").slice(0, 600) : "";
}

const generic = /^(?:해줘|알려줘|알려주세요|알려|안내|알려줄래|찾아줘|보여줘|나와|어디서|어디야|어딘지|언제야|누가|뭐야|어떻게|어떤|되나요|있을까|있나|있니|나오나요|나와요|있는데|알려줄수|되려면|위치|전화|문의|연락처|시간|운영시간|얼마|신청|모집|마감|마감일|제출|기간|대상|방법|조건|절차|일정|장소|학기|학년|이번|올해|내년|학교|학생|재학생|게시판|공고|공지|공식|관련|지원|서류|필요한|궁금해|가능한|가능해|있어요|알고|싶어)$/;
const scopeWord=/^(?:남서울대(?:학교)?|도서관|중앙도서관|생활관|기숙사|센터|프로그램|행사|장소|강의실|호실|운영|자료|학과|학부|담당|누구야|몇|날짜|시각|안했어)$/;
const fieldRoot=/^(?:신청|모집|대상|기간|일정|서류|방법|마감|장소|시간|날짜|공고|공지|행사|운영|이유|내용|장학금|연락처|신청서|강의실|지원|요건)(?:하고|이랑|으로|까지|부터|이라도|인지는|인지|이라면|이야|어디야|알려줘)?$/;
const ending = /(?:에서는|에서는?|으로|로는|로|으로는|에게|까지|부터|이면|이라고|이라도|인지는|이라면|이랑|하고|에서|으로|인가요|인가|이야|알려줘|요|은|는|이|가|을|를|와|과|의|에|도)$/;

// Same atomic query evidence for board routing and hint matching. Full
// natural-language phrases, years and requested field labels are not names.
export function noticeAnchors(question:string) {
  const input=normalized(question).replace(/https?:\/\/[^\s]+|[^\s@]+@[^\s@]+/gi," ");
  return [...new Set((input.match(/[가-힣a-zA-Z][가-힣a-zA-Z0-9]{1,19}/g)??[]).flatMap(word=>{
    const stem=word.replace(ending,"");
    const key=stem.length>=2?stem:word;
    return /\d/.test(key)||generic.test(word)||generic.test(key)||scopeWord.test(word)||scopeWord.test(key)||
      fieldRoot.test(word)||fieldRoot.test(key)?[]:[key];
  }))].slice(0,8);
}

export function anchorHits(value:string,terms:readonly string[]) {
  const text=compact(value);
  return terms.filter(term=>text.includes(compact(term))).length;
}

// Count independent subject anchors inside one document. Relative corpus
// rarity is a ranking signal, not a hard filter: a one-off room/field label
// in a distractor cannot suppress the requested title's two strong nouns.
export function bodyMatcher(question:string,corpus:Map<string,string>) {
  const terms=noticeAnchors(question);
  const minimum=Math.min(2,terms.length);
  const relevant=(text:string)=>minimum>0&&anchorHits(text,terms)>=minimum;
  return {relevant,hits:new Set([...corpus].filter(([,text])=>relevant(text)).map(([key])=>key))};
}

export function bodyHits(text: string, terms: string[]) {
  return terms.reduce((n, t) => n + Number(t.length >= 2 && !/^\d+$/.test(t) && text.includes(t)), 0);
}
