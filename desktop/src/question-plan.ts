import {intentOf, planned} from "./turn-plan.ts";
// Concept features are used only to find candidates. They never become evidence.
const concepts: [string, RegExp][] = [
  [
    "이용 기간",
    /(?:대출|대여|이용|사용|보관)\s*(?:가능\s*)?(?:기간|일수|기한|며칠)|(?:며칠|얼마나\s*오래).{0,15}(?:빌릴|대출|대여|사용|이용)/,
  ],
  ["연장 방법", /(?:재대출|연장|갱신)(?:은|을|하는)?\s*(?:절차|방법|어떻게|하려면)/],
  ["신청 기간", /언제|마감|기한|일정|기간|며칠|시작일|종료일|접수일|신청\s*날짜/],
  [
    "신청 방법",
    /(?:신청|접수|지원)\s*(?:(?:기간|대상|마감일?|자격|일정|서류)\s*(?:이랑|랑|과|와|하고|,|·|및)\s*)?(?:방법|절차|경로)|어떻게\s*하는지|어떻게\s*(?:해|하|신청)|어디(?:서|로|에)\s*(?:신청|접수)|신청은?\s*어디|신청하려면\s*어떻게/,
  ],
  ["제출 서류", /서류|준비물|구비|챙겨|챙기|첨부할|필요한\s*파일|제출물|뭘\s*(?:내야|준비|제출)/],
  [
    "신청 대상",
    /(?:신청|지원|참여|참가|모집)\s*대상|(?:^|\s)대상(?:은|이랑|과|자|,|·|\s|$)|누가|누구(?:나|까지|한테)?\s*(?:신청|지원|참여)|자격|지원\s*조건|대상자|신청할\s*수|지원\s*가능/,
  ],
  ["연락처", /어디로\s*(?:전화|문의)|전화|연락처|문의처|내선|어디(?:에|로)\s*물어|문의(?:는)?\s*어디/],
  ["위치", /위치|어디에|어디야|찾아가|호실|몇\s*(?:층|호)|오시는\s*길/],
  ["운영 시간", /운영\s*시간|이용\s*시간|개방\s*시간|문을?\s*(?:열|닫)|개관|폐관|몇\s*시까지\s*(?:열|운영)/],
  ["금액", /금액|비용|얼마(?!나)|요금|수수료|납부액|지원액|가격|참가비|수강료|무료|유료/],
  ["예외", /예외|제외|면제|불가|제한|대체/],
];
const synonyms: [string, RegExp][] = [
  [
    "복학",
    /복학|(?:휴학.{0,14}|학교.{0,5})다시\s*(?:학교.{0,3})?(?:다니|다닐|다녀|다닐려|다니려|다닐까|돌아|나가)|휴학.{0,8}복귀/,
  ],
  ["휴학", /휴학(?!생)|학교.{0,6}(?:쉬려|쉬고|쉴\s*수)/],
  ["전과", /전과(?!목)|(?:학과|전공)(?:를|을)?(?:\s*다른\s*(?:전공|학과)(?:으로|로)?)?\s*(?:바꾸|옮기|변경)/],
  ["복수전공", /복수\s*전공|전공.{0,5}(?:두\s*개|하나\s*더)|이중\s*전공/],
  ["생활관", /생활관|기숙사|기숙\s*시설/],
  ["교육과정", /교육\s*과정|교과\s*과정|커리큘럼|뭘\s*배워|무슨\s*(?:수업|과목)/],
  ["국가근로", /국가\s*근로|국근(?=$|[은는이가도\s?])/],
  [
    "국가장학금",
    /국가\s*장학금|(?:^|\s)국장(?=$|[은는이가도\s?])(?![이가은는]?\s*(?:누구|님|전화|연락|이름|업무|직책|사무실))/,
  ],
  ["상담센터", /심리\s*상담|고민\s*상담|마음.{0,8}(?:힘들|불안|우울)|정서\s*지원/],
  ["교환학생", /교환\s*학생|(?:외국|해외|다른\s*나라).{0,14}(?:대학|학교).{0,18}(?:파견|공부|학기|학점)/],
  ["캠퍼스 맵", /(?:건물|캠퍼스|교내|학교).{0,12}(?:배치|약도|지도|찾아가|위치도)|캠퍼스\s*맵/],
  ["통학버스", /통학\s*버스|셔틀|스쿨\s*버스/],
  ["학사일정", /학사\s*일정|학사\s*달력|학교\s*일정/],
  ["증명서", /증명서|증명\s*발급/],
  ["동계", /겨울\s*방학|동계/],
  ["하계", /여름\s*방학|하계/],
];
export function conceptKeys(text: string) {
  return [...synonyms, ...concepts].flatMap(([key, re]) => (re.test(text) ? [key] : []));
}

export const planQuestion=planned(derivePlanQuestion);
function derivePlanQuestion(text: string) {
  const fields = concepts
    .filter(([, re]) => re.test(text))
    .sort((a, b) => text.search(a[1]) - text.search(b[1]))
    .map(([key]) => key);
  if (
    fields.includes("이용 기간") &&
    !/(?:신청|접수|모집|등록|지원).{0,10}(?:기간|언제|마감|일정|기한)/.test(text)
  ) {
    const date = fields.indexOf("신청 기간");
    if (date >= 0) fields.splice(date, 1);
  }
  const intent=intentOf(text);
  const discard=(name:string)=>{const i=fields.indexOf(name);if(i>=0)fields.splice(i,1);};
  const include=(name:string)=>{if(!fields.includes(name))fields.push(name);};
  if(intent.venue)include("위치");
  else if(intent.destination)discard("위치");
  if(intent.participants)include("인원");
  if(intent.eventTime){discard("신청 기간");include("행사 일시");}
  const topics = synonyms.filter(([, re]) => re.test(text)).map(([key]) => key);
  if (topics.includes("복학") && !/휴학.{0,5}(?:과|이랑|비교)|복학.{0,6}휴학/.test(text)) {
    const index = topics.indexOf("휴학");
    if (index >= 0) topics.splice(index, 1);
  }
  const query = text
    .replace(
      /휴학(?:을|하고|했다가|이|한\s*뒤)?\s*(?:끝나고|후에?|후)?\s*다시\s*(?:학교에?|학교를?)?\s*(?:다니려면|다니고|돌아가려면|복귀하려면)/g,
      "복학 신청",
    )
    .replace(/학교(?:를|에)?\s*다시\s*(?:다니려면|다니고|다닐려면|돌아가려면)/g, "복학 신청")
    .replace(/(?:^|\s)국근(?=$|[은는이가도\s?])/g, " 국가근로장학금")
    .replace(
      /(?:^|\s)국장(?=$|[은는이가도\s?])(?![이가은는]?\s*(?:누구|님|전화|연락|이름|업무|직책|사무실))/g,
      " 국가장학금",
    )
    .trim();
  const expanded = [...new Set([...topics, ...fields])].filter(
    (key) => !query.replace(/\s/g, "").includes(key.replace(/\s/g, "")),
  );
  return { fields, topics, query, expanded };
}

// Keep the name the student supplied, even when it is absent from the
// synonym list. A question's field names must not dominate title lookup.
export function questionFocus(question: string) {
  const plan = planQuestion(question);
  if (plan.fields.length < 2 || question.length > 240) return;
  const start = Math.min(...concepts.map(([, pattern]) => question.search(pattern)).filter((i) => i >= 0));
  const name = plan.query === question.trim() ? question.slice(0, start).trim() : "";
  const focus = name
    .replace(/^(?:남서울대(?:학교)?\s+)?(?:이번|다음|지난|이번에|최근|최신)?\s*(?:학기\s*)?/, "")
    .replace(/^(?:20\d{2}\s*(?:학년도|년도|년)?\s*[-.]?\s*)?(?:[12]\s*학기\s*)?/, "")
    .replace(/(?:에\s*대해|에서|이랑|이요|의|은|는|을|를|도|에|,|[?？])\s*$/, "")
    .replace(/\s+(?:공지|공고|신청|접수|모집|관련|지원|참여|참가)$/, "")
    .trim();
  if (
    !/^[가-힣a-zA-Z0-9 ]{2,40}$/.test(focus) ||
    /\d{6}|(?:학번|연락처|개인정보|비밀번호)/.test(focus) ||
    !/[가-힣a-zA-Z]{2}/.test(focus) ||
    /^(?:학교|신청|모집|접수|지원|재학생|학생|공지|행사|이번|저는|학기)$/.test(focus)
  )
    return;
  return focus;
}

// Search cues and actual evidence have different roles. A table of contents,
// a bare field name or an unverified OCR transcript cannot fill a slot.
const indicators: Record<string, RegExp> = {
  "이용 기간": /(?:대출|대여|이용|사용|보관).{0,65}\d+\s*(?:일|주|개월|시간)/,
  "연장 방법":
    /(?:연장|재대출|갱신).{0,65}(?:방문|홈페이지|신청|온라인|클릭|로그인|직접|불가)|(?:홈페이지|방문|온라인|로그인).{0,65}(?:연장|재대출|갱신)/,
  "신청 기간": /(?:신청|접수|모집|지원|마감|기한).{0,70}\d{1,2}\s*(?:월|[./-])\s*\d{1,2}/,
  "신청 방법":
    /(?:신청|접수|제출|포털|포탈|홈페이지).{0,65}(?:로그인|방문|이메일|온라인|메일|제출|➜|→|접속|클릭)|(?:방문|온라인|이메일|포털|포탈).{0,20}(?:신청|접수)/,
  "제출 서류":
    /(?:서류|구비|준비물|제출물).{0,70}(?:신청서|증명서|확인서|사본|원본|이력서|계획서|신분증|\d\s*부|불필요|없음|면제)|(?:증명서|신청서|확인서|사본).{0,25}(?:제출|\d\s*부)/,
  "신청 대상":
    /(?:대상|자격|조건|제한).{0,50}(?:학생|재학|학년|대학|이수|졸업|휴학|전공|학부|누구나|무관)|(?:학생|학년|재학).{0,30}(?:신청|참여|지원)\s*(?:가능|불가)/,
  연락처: /0\d{1,2}[- )]\s*\d{3,4}[- ]\d{4}|내선\s*[:：]?\s*\d{3,4}|[\w.-]+@[\w.-]+\.[a-z]{2,}/i,
  인원: /(?:정원|인원|모집|선발|참가|회차별|대상|선착순).{0,40}\d+\s*명/,
  "행사 일시": /(?:일시|일정|날짜|행사일|개최일|진행일).{0,45}\d{1,2}\s*(?:월|[./-])\s*\d{1,2}/,
  위치: /(?:위치|장소|주소).{0,30}(?:관|동|실|층|센터|대학|강당|홀|온라인|비대면)|\d+\s*(?:호실|층)/,
  "운영 시간": /(?:운영|개방|평일|주말|하계|동계|개관|이용).{0,48}\d{1,2}\s*(?:시|:\d{2})/,
  금액: /무료|무상|\d[\d,.]*\s*(?:천|만|백만)?\s*원/,
  예외: /예외|제외|면제|불가|제한|대체/,
};
type SourceRow = { text: string; kind: string; extraction?: string };
export function hasAspect(field: string, row: SourceRow) {
  return row.kind === "official" && !row.extraction && Boolean(indicators[field]?.test(row.text));
}
export function missingAspects(question: string, passages: SourceRow[]) {
  return planQuestion(question).fields.filter((field) => !passages.some((row) => hasAspect(field, row)));
}

export function needsMore(question: string, bundles: { passages: SourceRow[] }[]) {
  const rows = bundles.flatMap((bundle) => bundle.passages);
  return (
    !rows.some((row) => row.kind === "official" && !row.extraction) || missingAspects(question, rows).length > 0
  );
}

// Preserve the strongest topical match, then reserve space for each requested
// aspect in the existing context budget. Never import a different semester.
export function coverAspects<T extends SourceRow & { title: string }>(
  ranked: T[],
  question: string,
  limit: number,
) {
  const fields = planQuestion(question).fields;
  if (fields.length < 2 || limit <= 1 || !ranked.length) return ranked.slice(0, limit);
  const term = (s: string) => {
    const m = /(20\d{2})\s*(?:학년도|년도|년)?\s*[-.]?\s*([12])\s*학기/.exec(s);
    return m && m[1] + m[2];
  };
  const wanted = term(question);
  const top = new Set([ranked[0]]);
  for (const field of fields) {
    if (top.size >= limit) break;
    if ([...top].some((row) => hasAspect(field, row))) continue;
    const hit = ranked.find((row) => {
      const actual = term(row.title);
      return (!wanted || !actual || actual === wanted) && hasAspect(field, row);
    });
    if (hit) top.add(hit);
  }
  return [...top, ...ranked.filter((row) => !top.has(row))].slice(0, limit);
}
