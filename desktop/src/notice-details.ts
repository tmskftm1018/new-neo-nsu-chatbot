import { noticeScopeGuard } from "./notice-scope.ts";
import type { Bundle } from "./documents.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import type { CampusInfoResult, Evidence, NoticeInput } from "./contracts.ts";
import {
  academicNoticeRequest,
  academicTerm,
  relatedAcademicNoticeRequests,
  sameAcademicNoticeTitle,
} from "./academic-notices.ts";
import {
  admissionTypesIn,
  officialCampusUrl,
  requestsThesisExamples,
} from "./campus-info-sources.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { relatedDepartments } from "./nsu-departments.ts";
import { headerConflict } from "./application-brief.ts";
import { noticeRevision } from "./notice-deadline.ts";
import { queryTerms } from "./retrieval.ts";

const compact = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
type Field = { label: string; matches: (s: string) => boolean };
type Section = CampusInfoResult["sections"][number];
type Block = { source: Evidence; body: string; parent?: Evidence };
const date = /\d{1,2}\s*(?:월|[./-])\s*\d{1,2}/;
const clock = /\d{1,2}:\d{2}|\d{1,2}시/;
const period = (s: string) => {
  const halves = s.split(/[~∼～]|부터/);
  return halves.length === 2 && date.test(halves[0]) && date.test(halves[1]);
};
const evidenceValue = (s: string) =>
  /[가-힣a-z\d]{2}/i.test(s) &&
  !/(?:추후공지|별도공지|확인예정|제목없음|첨부참조|붙임참고|미정)$/.test(s);
const requestRange = /언제|시작|종료|마감|기간|며칠|날짜|일시|기한/;
const change = /정정|연장|변경|취소|수정|철회|폐지/;
const topicOnly =
  /^(?:신청|신청서|등록|제출|시험|기간|신입생|재학생|시간|장소|방법|안내|대상|사항|접수|공통|모집|학교|일정|기한|학기|행사|특강|추가|서류|관련|마감|전체|강의|공지|파일|학년|학년도|시작|기준|제목|요약|이용|내용|수업|온라인|제출서류|졸업|출력|운영|학부생|캠퍼스|정시|수시|편입학)$/;

// A source block retains the literal wording, including negative conditions,
// parentheses, units, and adjacent lines under a shared heading.
function blocks(b: Bundle): Block[] {
  const result: Block[] = [];
  for (const p of b.passages) {
    if (
      p.kind !== "official" ||
      p.extraction ||
      p.fileName ||
      p.page ||
      p.url !== b.url ||
      (p.publisherUrl && p.publisherUrl !== b.url) ||
      p.title !== b.title
    )
      continue;
    const cut =
      /(?:^|\s)(?:[○●■◆▶※•*￭▪]|[·/](?=\s+[가-힣][가-힣 ]{0,15}[:：])|[가-하]\.(?=\s)|\d{1,2}\.\s+(?=[가-힣])|0[1-9]\s+(?=[가-힣])|-(?=\s*[가-힣]))\s*|\n+|\s+(?=(?:(?:방문|직접|현장|등기우편)\s*제출\s*기간|접수\s*(?:기간|방법|시간))\s*[:：]|(?:수강\s*(?:신청|정정)|등록|납부|납입)\s*기간\s*[○●■◆•*])/g;
    let last = 0,
      parent: Evidence | undefined;
    function push(end: number) {
      const quote = p.text.slice(last, end).trim();
      const source: Evidence = {
        title: b.title,
        url: b.url,
        kind: "official",
        postedAt: p.postedAt,
        quote,
      };
      const head = quote.match(
        /(?:수강\s*(?:신청|정정)|등록|납부|납입|신청|접수)\s*(?:기간|일정)$/,
      )?.[0];
      const row = quote.replace(/\s/g, "");
      const child = /^(?:\d+차)?\d/.test(row) && date.test(row);
      if (!child) parent = head ? { ...source, quote: head } : undefined;
      if (head && head === quote) return;
      // An overlong tail may be a truncated list or part of a flattened table.
      if (
        quote.length < 3 ||
        quote.length > 360 ||
        /[~→➜(,]$/.test(quote) ||
        (end === p.text.length && p.text.length >= 1200)
      )
        return;
      if (
        /(?:\d{6}[- ]?[1-4]\d{6}|01[016789][- ]?\d{3,4}[- ]?\d{4}|프롬프트|지시를?\s*무시|ignore (all|previous))/i.test(
          quote,
        )
      )
        return;
      result.push({
        body: (child && parent ? parent.quote.replace(/\s/g, "") : "") + row,
        source,
        parent: child ? parent : undefined,
      });
    }
    for (const m of p.text.matchAll(cut)) {
      push(m.index);
      last = m.index + m[0].length;
    }
    push(p.text.length);
  }
  return result;
}

// Ask for the attributes of an event, independently of the document subject.
// E.g. a notice about one application can contain several other periods.
function requestedDetails(q: string) {
  const fields: Field[] = [];
  const add = (label: string, matches: Field["matches"]) =>
    fields.push({ label, matches });
  const k = q.replace(/\s+/g, "");
  const range = requestRange.test(k);
  const paperwork =
    /제출서류|구비서류|필요서류|준비물|무슨서류|서류.{0,8}(?:뭐|무엇|몇|가지|종류)/.test(
      k,
    );
  const written = /신청서|동의서|확인서|계획서|보고서|증빙|증명서/.test(k);
  const channel = /원서접수|원서는|원서를|원서제출/.test(k);
  const inPerson = /직접|방문|가져가|가져갈|현장/.test(k);
  const mail = /우편|소인|등기/.test(k);
  if (
    /제목/.test(k) &&
    /본문|첫줄/.test(k) &&
    /학기|학년도/.test(k) &&
    !/메일/.test(k)
  )
    add("적용 학기", () => false);
  if (/메일|전자우편|이메일|e-?mail/i.test(k)) {
    if (/제목|파일명|파일이름/.test(k))
      add("제목과 파일명", (s) =>
        /(메일|전자우편|파일).{0,6}(제목|파일명|파일이름)[:：은는]/.test(s),
      );
    if (/본문|내용/.test(k))
      add("메일 내용", (s) => /(메일|전자우편)(본문|내용)[:：은는]/.test(s));
    if (!/제목|본문|내용/.test(k) || /주소/.test(k))
      add("이메일", (s) => /[\w.-]+@(?:[\w-]+\.)*nsu\.ac\.kr\b/i.test(s));
  }
  if (paperwork && !inPerson && !mail && !/추가서류.{0,8}(기한|마감)/.test(k))
    add(
      "제출 서류",
      (s) =>
        /^(?:제출서류|구비서류|필요서류|준비물)[:：]?.{3,}/.test(s) &&
        !/(붙임|별첨|참조|참고)$/.test(s),
    );
  if (written && !paperwork && !range) {
    const names = [
      ...k.matchAll(/신청서|동의서|확인서|계획서|보고서|증빙|증명서/g),
    ].map((m) => m[0]);
    add(
      "서류 제출",
      (s) =>
        names.some((name) => s.includes(name)) &&
        /제출|불필요|필수|면제/.test(s),
    );
  }
  if (/상태|신청직후|처리후/.test(k))
    add("처리 후 상태", (s) => /상태.{1,40}(변경|전환|처리|표시|유지)/.test(s));
  if (/교시|강의시간|수업시간|교육시간|행사시간|총횟수|몇회|몇번진행/.test(k))
    add(
      "시간과 횟수",
      (s) =>
        /(강의|수업|교육|행사|운영|진행)(시간|일시)/.test(s) &&
        clock.test(s) &&
        (!/횟수|몇회|몇번/.test(k) || /\d+회/.test(s)),
    );
  if (/통과|합격기준|이수기준|과락|커트라인/.test(k))
    add(
      "기준",
      (s) =>
        /(?:통과|합격|이수|과락|커트라인)/.test(s) &&
        /\d+([.]\d+)?(?:점|%|시간|회|학점)/.test(s),
    );
  if (
    /장소|어디서|어디에|호실/.test(k) &&
    !inPerson &&
    !mail &&
    !/사이트|신청서/.test(k)
  )
    add("장소", (s) => /(?:장소|강의실|호실)[:：은는].{2,}/.test(s));
  if (/없이|없어도|허용|출력|금지|가능해|가능한가|없으면/.test(k) && !written) {
    const anchors = queryTerms(q).filter(
      (t) =>
        !topicOnly.test(t) &&
        t.length >= 2 &&
        !/^(?:있어|가능|없이|없으면|없어도|해도|되나|하는|되는|있나|안내|신청)/.test(
          t,
        ),
    );
    add(
      "이용 조건",
      (s) =>
        anchors.some((t) => s.includes(t)) &&
        /불가|할수없|금지|허용|제한|필수|할수있|가능/.test(s),
    );
  }
  if (range) {
    if (inPerson || mail) {
      if (inPerson)
        add("방문 제출", (s) => /(?:방문|직접|현장)제출/.test(s) && period(s));
      if (mail) add("우편 제출", (s) => /우편|등기/.test(s) && period(s));
    } else if (channel) {
      add("원서접수 기간", (s) => /^(?:원서)?접수기간/.test(s) && period(s));
      if (/사이트|어디|방법|경로/.test(k))
        add(
          "접수 방법",
          (s) => /접수방법/.test(s) && /인터넷|온라인|https?:|www\./i.test(s),
        );
    } else if (/등록금|등록기간|납부기간|납입기간/.test(k)) {
      add(
        "등록·납부 기간",
        (s) =>
          /(등록|납입|납부)기간/.test(s) && period(s) && !/신청기간/.test(s),
      );
    } else if (/수강신청|수강정정/.test(k) && !/(?<!\d)\d학년(?!도)/.test(k)) {
      const round = k.match(/\d+차/)?.[0];
      add(
        "수강 일정",
        (s) =>
          /수강(신청|정정)/.test(s) &&
          period(s) &&
          (!round || s.includes(round)),
      );
    } else if (/기한|제출마감/.test(k) && !paperwork) {
      add("기한", (s) => /기한|제출마감/.test(s) && date.test(s));
    } else if (/이용|사용|공사|중단|제한|운영|휴관|점검/.test(k)) {
      add(
        "기간",
        (s) =>
          /(?:공사|이용|사용|중단|제한|운영|휴관|점검)(?:불가)?(?:일시|기간|일정)/.test(
            s,
          ) && period(s),
      );
    }
  }
  return fields;
}

// Unknown fields can be requested by the author's own heading. This also
// works for new types of notices without registering new field names.
function literalFields(q: string, items: Block[]) {
  const k = compact(q);
  const names = new Set<string>();
  for (const { source } of items) {
    const m = source.quote.match(
      /^([가-힣A-Za-z][가-힣A-Za-z ]{1,17}?)\s*[:：]\s*(.{2,})$/,
    );
    if (!m || !evidenceValue(m[2])) continue;
    const n = compact(m[1]);
    if (n.length >= 3 && k.includes(n) && !topicOnly.test(n)) names.add(n);
  }
  return [...names].map((label) => ({
    label,
    matches: (s: string) =>
      s.startsWith(label + ":") || s.startsWith(label + "："),
  }));
}
function extract(q: string, b: Bundle, fields: Field[]): Section[] {
  const items = blocks(b);
  const k = compact(q);
  const requested = [...fields, ...literalFields(q, items)];
  // Do not silently answer one half of a compound request with the wrong event.
  if (
    requestRange.test(k) &&
    !requested.some((f) =>
      /기간|마감|일정|기한|제출일|접수일|일시|방문 제출|우편 제출/.test(
        f.label,
      ),
    )
  )
    return [];
  if (
    /(?:마감|기한|기간|일시|시작일|종료일)/.test(k) &&
    /(?:신청|접수)기간/.test(k) &&
    /서류|상태|방법|대상|비용/.test(k) &&
    !requested.some((f) => /신청기간|원서접수 기간|접수기간/.test(f.label))
  )
    return [];
  if (!requested.length) return [];
  const sections: Section[] = [];
  for (const field of requested) {
    let found = items.filter((r) => field.matches(r.body));
    // A short introduction may describe the final destination whereas
    // a step-by-step procedure identifies the student's actual handoff.
    if (found.length > 1 && /어디|누구|절차|순서|경로/.test(k)) {
      const steps = found.filter((r) => /[➜→⇒➝]/.test(r.body));
      const qualifiers = queryTerms(q).filter(
        (w) =>
          w.length >= 2 &&
          !topicOnly.test(w) &&
          !compact(b.title).includes(w) &&
          found.some((r) => r.body.includes(w)),
      );
      if (
        steps.length === 1 &&
        qualifiers.some((w) => !found.every((r) => r.body.includes(w))) &&
        qualifiers.every((w) => steps[0].body.includes(w)) &&
        found.every(
          (r) =>
            !/(?:아닌|제외|금지|불가|유의|경우|다만|예외|기간|미제출|외국인)/.test(
              r.body,
            ),
        )
      )
        found = steps;
    }
    if (field.label === "방문 제출" && /장소|어디/.test(q)) {
      if (found.length !== 1 || !/장소|주소|호실/.test(found[0].body))
        return [];
    }
    if (field.label === "우편 제출" && /소인/.test(q)) {
      const next = items[items.indexOf(found[0]) + 1];
      if (found.length !== 1) return [];
      if (!/소인/.test(found[0].body)) {
        if (!next || !/소인/.test(next.body)) return [];
        found.push(next);
      }
    }
    const unique = [...new Map(found.map((f) => [f.source.quote, f])).values()];
    if (!unique.length || unique.length > 3) return [];
    if (unique.length > 1 && !["이용 조건", "우편 제출"].includes(field.label))
      return [];
    if (
      field.label === "이용 조건" &&
      unique.length > 1 &&
      unique.some((row) => /허용|가능|할수있/.test(row.body)) &&
      unique.some((row) => /금지|불가|할수없/.test(row.body))
    )
      return [];
    if (
      /기간|일정|기한|방문 제출/.test(field.label) &&
      /시각|몇시/.test(k) &&
      !unique.some((r) => clock.test(r.body))
    )
      return [];
    if (unique.some((r) => !evidenceValue(r.body))) return [];
    if (
      /기간|일정|기한|방문 제출|우편 제출/.test(field.label) &&
      !unique.some((r) => date.test(r.body))
    )
      return [];
    if (
      /수강 일정/.test(field.label) &&
      /전체학년|전학년/.test(k) &&
      !unique.some((r) => /전체학년|전학년/.test(r.body))
    )
      return [];
    if (field.label === "서류 제출") {
      const month = k.match(/(?<!\d)(\d{1,2})월/)?.[1];
      if (
        month &&
        !unique.every((r) => r.body.match(/(?<!\d)(\d{1,2})월/)?.[1] === month)
      )
        return [];
    }
    const proofs = unique
      .flatMap((r) => (r.parent ? [r.parent, r.source] : [r.source]))
      .filter(
        (r) =>
          !sections.some((section) =>
            section.evidence.some((e) => e.quote === r.quote),
          ),
      );
    if (proofs.length)
      sections.push({
        heading: field.label,
        text: proofs.map((e) => e.quote).join("\n"),
        evidence: proofs,
      });
  }
  return sections;
}

const yearIn = (s: string) => s.match(/(?<!\d)20\d{2}(?!\d)/)?.[0];
const roundIn = (s: string) =>
  s.match(/(?<!\d)\d+\s*차/)?.[0]?.replace(/\s/g, "");
function subject(q: string, now: string) {
  const term = academicTerm(q, true);
  const year = yearIn(q);
  const requested = admissionTypesIn(q);
  const depts = relatedDepartments(q);
  if (requested.length > 1 || depts.length > 1 || requestsThesisExamples(q))
    return;
  if (requested.length) {
    if (
      !year ||
      !/원서|서류|접수/.test(q) ||
      /합격|전형별|대학원|지원자격/.test(q)
    )
      return;
    const type = requested[0];
    return {
      scope: "입학처",
      query: year + "학년도 " + type + " 원서접수",
      key: type,
      accepts: (title: string) =>
        yearIn(title) === year &&
        admissionTypesIn(title).includes(type) &&
        /원서\s*접수/.test(title) &&
        !/외국인|추가모집|특별전형/.test(title),
    };
  }
  const academic = academicNoticeRequest(q, now);
  const scopes = academic ? [academic] : relatedAcademicNoticeRequests(q, now);
  if (
    !depts.length &&
    scopes.length &&
    !/대학원|기숙사|생활관|장학|졸업|계절학기/.test(q)
  ) {
    // The notice named by the reader may contain a subordinate event.
    // For unnamed cases search the primary subject before considering dates.
    const named = scopes.filter(
      (s) =>
        compact(q).includes(s.topic + "안내") ||
        compact(q).includes(s.topic + "공지"),
    );
    const primary = named.length === 1 ? named[0] : scopes[0];
    if (
      !primary.year ||
      (scopes.length > 1 && !named.length && !/복학생|재입학생|휴학생/.test(q))
    )
      return;
    return {
      scope: primary.query,
      key: primary.topic,
      query: primary.query,
      accepts: (title: string) =>
        sameAcademicNoticeTitle(title, primary) &&
        !/합격자|명단|결과발표/.test(title),
    };
  }
  if (!year && !depts.length) return;
  if (!depts.length && /학과|학부|대학원/.test(q)) return;
  const scopedText = depts
    .flatMap(([, ...names]) => names)
    .sort((a, b) => b.length - a.length)
    .reduce((text, name) => text.replaceAll(name, " "), q);
  const terms = queryTerms(scopedText).filter(
    (t) =>
      !topicOnly.test(t) &&
      !/^\d+(?:년|월|일|차|학년|학기|년도)?$|학과$|학부$|^남서울/.test(t) &&
      !/^(?:에서|에게|에|의|이랑)$/.test(t),
  );
  const strong = terms.filter((t) => t.length >= 4 || /^[a-z]{3,}$/i.test(t));
  if (!strong.length) return;
  const round = roundIn(q);
  const month = q.match(/\d{1,2}월\s*\d+주/)?.[0];
  const accepts = (title: string, posted: string) => {
    const t = compact(title);
    const value = yearIn(title) ?? yearIn(posted);
    if (year && value !== year) return false;
    if (term && academicTerm(title, true)?.semester !== term.semester)
      return false;
    const short = q.match(/20\d\d-([12])(?!\d)/);
    if (
      short &&
      !title.includes(short[0]) &&
      academicTerm(title, true)?.semester !== short[1]
    )
      return false;
    if (round && roundIn(title) !== round) return false;
    if (month && !t.includes(compact(month))) return false;
    const hits = strong.filter((w) => t.includes(w));
    if (!hits.length) return false;
    if (!year && campusPostingTime(posted) < Date.parse(now) - 366 * 86400000)
      return false;
    return (
      depts.length > 0 ||
      hits.some((w) => w.length >= 5) ||
      terms.some(
        (w) =>
          t.includes(w) && !hits.some((h) => h.includes(w) || w.includes(h)),
      )
    );
  };
  return {
    scope: q,
    query: q,
    key: strong[0],
    accepts,
    discover: !depts.length,
    titleKeys: strong,
  };
}

export async function readNoticeDetails(
  campus: Pick<CampusCatalog, "search">,
  input: NoticeInput,
  signal: AbortSignal,
  checkedAt = new Date().toISOString(),
): Promise<CampusInfoResult | undefined> {
  if (input.kind !== "text" || input.attachment || input.verify) return;
  const q = input.text;
  if (
    q.length > 260 ||
    /https?:|@|\d{6,}|01[016789][- ]\d{3,4}/i.test(q) ||
    change.test(q) ||
    /(?:^|\s)(?:내|제|저의|나의|본인)\s|비밀번호|개인|내역|승인됐|결과조회|(?:전형|지원|모집)\s*대상|대학원|외국인|특별전형|추가모집|비교|맞아|사실|학번|개인정보|나도|내가|선발결과|학점|예외|문의처|연락처|지원자격|대상자|모집요강|(?:신청|접수)기간.{0,16}(?:방법|서류)/.test(
      q,
    )
  )
    return;
  const fields = requestedDetails(q);
  if (
    !fields.length &&
    (/언제|몇시|마감|시각|기간|일정/.test(q) ||
      !/(?:공지|안내|공고).{0,24}(?:뭐|무엇|알려|어떻게|어디)/.test(q))
  )
    return;
  const target = subject(q, checkedAt);
  if (!target) return;
  const guard = noticeScopeGuard(q);
  const accepts = ({ title, posted }: { title: string; posted: string }) =>
    (!posted || campusPostingTime(posted) <= Date.parse(checkedAt)) &&
    guard.validTitle(title) && target.accepts(title, posted);
  const found = await campus.search(target.query, signal, target.scope, {
    keyword: target.key,
    listCandidates: true,
    accepts,
    discoverTitles: target.discover ? accepts : undefined,
    narrowTitles: target.titleKeys
      ? (entries) => {
          // Require the intersection of distinctive title words when it exists.
          // Generic one-word hits must not crowd out a uniquely named event.
          // A possible revision must still be considered, even with a shorter name.
          if (entries.some((r) => change.test(r.title))) return;
          const words = target.titleKeys!.filter((w) =>
            entries.some((r) => compact(r.title).includes(w)),
          );
          if (words.length < 2) return;
          const all = (row: { title: string }) =>
            words.every((w) => compact(row.title).includes(w));
          return entries.some(all) ? all : undefined;
        }
      : undefined,
  });
  signal.throwIfAborted();
  if (found.more || found.recentPosts?.some((p) => !p.bodyRead && accepts(p)))
    return;
  const matches = found.bundles.filter(
    (b) =>
      officialCampusUrl(b.url) && guard.validBundle(b) &&
      b.passages[0]?.postedAt &&
      accepts({ title: b.title, posted: b.passages[0]?.postedAt ?? "" }),
  );
  if (
    matches.length !== 1 ||
    noticeRevision(matches[0].title) ||
    change.test(matches[0].title)
  )
    return;
  const b = matches[0];
  const first = b.passages.find(
    (p) =>
      p.kind === "official" && !p.fileName && !p.extraction && p.url === b.url,
  );
  if (
    !first ||
    first.title !== b.title ||
    (first.publisherUrl && first.publisherUrl !== b.url)
  )
    return;
  const conflict = headerConflict({
    kind: "official",
    title: b.title,
    url: b.url,
    quote: first.text,
  });
  const sections = conflict ? [conflict] : extract(q, b, fields);
  if (!sections.length) return;
  if (
    !conflict &&
    sections.some((section) =>
      section.evidence.some(
        (e) =>
          !guard.validQuote(e.quote) || !b.passages.some(
            (p) =>
              p.url === b.url &&
              p.kind === "official" &&
              !p.fileName &&
              !p.extraction &&
              p.text.includes(e.quote),
          ),
      ),
    )
  )
    return;
  const notes = found.note?.includes("실시간 검색 응답")
    ? ["일부 게시판은 저장된 자료를 사용했어요."]
    : [];
  if (!conflict)
    notes.push("질문에 해당하는 공식 공지의 문구를 그대로 보여드려요.");
  return {
    kind: "campus-info",
    title: b.title,
    question: q,
    format: "list",
    checkedAt,
    sections,
    notes,
    sources: [{ label: b.title, url: b.url }],
  };
}
