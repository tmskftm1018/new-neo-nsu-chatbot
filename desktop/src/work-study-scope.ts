const otherWork = /(?:동계|하계|여름\s*방학|겨울\s*방학|계절학기|집중근로|희망\s*근로지|출근부)/;

export function workStudyApplicationTitle(title: string) {
  return /국가\s*근로\s*(?:장학금|장학생)?.{0,38}(?:신청|접수)/.test(title) && !otherWork.test(title) &&
    !/지급|배정|근로지|결과|선발\s*(?:안내|결과|명단)|교육|매뉴얼|서류\s*제출|가구원\s*동의/.test(title);
}

export function workStudyApplicationQuestion(text: string) {
  return /국가\s*근로/.test(text) && !otherWork.test(text) &&
    !/맞(?:아|나요|는지)|사실|진짜|비교|차이|신청\s*(?:취소|내역)|자격|조건|(?:신청|지원)\s*대상|신청\s*방법|어떻게|서류|가구원/.test(text) &&
    (/신청|접수|마감|기간|일정/.test(text) || /^국가\s*근로(?:\s*장학금)?[?\s]*$/.test(text.trim()));
}
