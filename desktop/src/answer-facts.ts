// Terms that change a user's action must be in the supporting sentence.
// These are conservative checks on structured Korean answers.
const markers = [
  /매일|날마다/,
  /매주|주마다/,
  /매월|매달/,
  /상시/,
  /수시로/,
  /연중\s*무휴|휴일\s*없이/,
  /24\s*시간/,
  /당일/,
  /익일|다음\s*날/,
  /즉시|바로\s*(?:발급|승인|처리)/,
  /무료|무상|비용\s*없/,
  /유료|비용\s*발생/,
  /필수|의무|반드시|꼭\s*(?:내|제출|신청)/,
  /선택\s*(?:사항|제출)|선택입니다/,
  /면제/,
  /자동\s*(?:등록|신청|연장|승인|선발)/,
  /이메일|전자\s*우편|메일|e-mail/i,
  /팩스|fax/i,
  /문자\s*(?:발송|전송|접수|신청)/,
  /우편\s*(?:접수|신청|제출|발송|배송)/,
  /선착순/,
  /추첨/,
  /전액/,
  /누구나|전원|모든\s*학생/,
  /신분증/,
  /신청서/,
  /추천서/,
  /성적\s*증명/,
  /재학\s*증명/,
  /졸업\s*증명/,
  /통장\s*사본/,
  /원본/,
  /사본/,
];
const numericActions = [
  /신청|접수/,
  /발표|결과\s*공개/,
  /지급|송금/,
  /납부|납입/,
  /반납/,
  /유예/,
  /대여|대출/,
  /연장|갱신/,
  /등록금/,
  /장학금/,
  /수강료/,
  /참가비/,
  /보증금/,
  /연체료/,
  /평균\s*평점|평점\s*평균/,
];
const date = /(?<!\d)(?:20\d{2}\s*년\s*)?(\d{1,2})월\s*(\d{1,2})일/g;
const dayKey = (m: RegExpMatchArray) => Number(m[1]) + "-" + Number(m[2]);
function wrongEndpoint(clause: string, source: string) {
  const endpoints = [...source.matchAll(date)];
  if (endpoints.length !== 2 || !/부터|[~∼～–]|에서/.test(source.slice(endpoints[0].index!, endpoints[1].index!)))
    return false;
  const days = [...clause.matchAll(date)];
  if (days.length === 2 && /부터|[~∼～–]|에서/.test(clause))
    return days.some((d, i) => dayKey(d) !== dayKey(endpoints[i]));
  if (days.length !== 1) return false;
  if (/마감|종료|끝나|까지/.test(clause)) return dayKey(days[0]) !== dayKey(endpoints[1]);
  if (/시작|개시|부터/.test(clause)) return dayKey(days[0]) !== dayKey(endpoints[0]);
  return false;
}
export function consistentFacts(heading: string, clause: string, sources: string[]) {
  // Preserve the building name with its floor or room. Matching "2층"
  // in a different building is not enough.
  const places = [
    ...clause.matchAll(
      /([가-힣A-Za-z]{1,18}(?:관|센터|동|캠퍼스|학과사무실|행정실))\s*(?:(지하\s*)?(\d{1,4}\s*(?:층|호실|호)))?(?=에서|으로|에|로|은|는|이|가|\s|$|입니다)/g,
    ),
  ];
  for (const place of places) {
    if (!place[3] && !/(?:관|센터|캠퍼스|사무실|행정실)$/.test(place[1])) continue;
    const location = place[0].replace(/\s/g, "");
    if (!sources.some((s) => s.replace(/\s/g, "").includes(location))) return false;
  }
  for (const pattern of markers) {
    if (!pattern.test(clause)) continue;
    const matched = sources.filter((s) => pattern.test(s));
    if (!matched.length) return false;
    if (
      !/아님|아니|않|제외|불가|아닙/.test(clause) &&
      matched.every((s) =>
        /(?:무료|무상|유료|필수|의무|면제|자동)(?:가|이|는|은)?\s*(?:아님|아니|아닙|제외|불가)/.test(s),
      )
    )
      return false;
    if (/무료|무상|유료|필수|의무|면제|자동|선착순|전액/.test(clause)) {
      const entities = [
        /교재/,
        /수강료/,
        /참가비/,
        /등록금/,
        /교통비/,
        /기숙사|생활관/,
        /식비/,
        /주차/,
        /배송비/,
        /응시료/,
      ];
      if (entities.some((re) => re.test(heading + " " + clause) && !matched.some((s) => re.test(s)))) return false;
    }
  }
  if (!/\d/.test(clause)) return true;
  const days = [...clause.matchAll(date)].map(dayKey);
  if (!days.length) return true;
  const actions = numericActions.filter((re) => re.test(clause));
  // A date must belong to the event named in the answer, not just occur
  // somewhere in a citation. Use a heading only for a bare value.
  if (!actions.length) actions.push(...numericActions.filter((re) => re.test(heading)));
  const candidates = sources.filter((s) => actions.every((re) => re.test(s)));
  if (!candidates.length) return false;
  if (
    days.some(
      (day) =>
        !candidates.some(
          (s) => [...s.matchAll(date)].some((m) => dayKey(m) === day) && !wrongEndpoint(heading + " " + clause, s),
        ),
    )
  )
    return false;
  return true;
}

export function valueMatchesAction(clause: string, source: string, value: string) {
  if (/학년|학기|학년도/.test(value)) return true;
  return numericActions.every((re) => !re.test(clause) || re.test(source));
}
