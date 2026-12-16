// Scope all derived plans to one local request. No questions or labels are
// kept in a process-wide cache or shared between simultaneous web sessions.
// This module also runs in the renderer, where derivation stays pure.
type Scope=Map<symbol,Map<string,unknown>>;
const plans=typeof process!=="undefined" && typeof process.getBuiltinModule==="function"
  ? new (process.getBuiltinModule("node:async_hooks").AsyncLocalStorage)<Scope>() : undefined;
export function inQuestionTurn<T>(run:()=>T):T {
  return plans ? plans.run(new Map(),run) : run();
}
export function planned<T>(derive:(question:string)=>T) {
  const id=Symbol();
  return (question:string):T=>{
    const turn=plans?.getStore();
    if(!turn)return derive(question);
    let values=turn.get(id);
    if(!values){values=new Map();turn.set(id,values);}
    if(!values.has(question))values.set(question,derive(question));
    return values.get(question) as T;
  };
}

export const intentOf=planned((question:string)=>{
  const text=question.normalize("NFKC");
  const q=text.replace(/\s+/g,"");
  // Attach "where" to its verb. A submission destination is not a venue.
  const destination=/접수처|제출처|어디(?:에|로|서|에서)?(?:직접|가서|방문해서|서류를?)?(?:제출|내야|내면|보내|접수|신청|등록)|(?:신청|접수|제출)(?:은|는|을|를)?어디(?!에서(?:열|진행|개최))/.test(q);
  const explicitVenue=/장소|위치|어느(?:홀|강의실|공간|건물|장소)|몇호(?:실)?|어디(?:에서|서|에)?(?:열|개최|진행|실시|모이|시작|했|해|하나요)/.test(q);
  const where=/어디(?:에서|서|에|야|였|인가|인지|지)|어느곳/.test(q);
  const venue=explicitVenue||(!destination&&where&&!/어디(?:에서|에|서)?(?:문의|전화|연락|물어|확인|다운|참여)/.test(q));
  const participants=/몇명|정원|(?:모집|참가|참여|선발)?인원/.test(q);
  const eventTime=/(?:행사|강연|공연|특강|세미나|설명회|워크숍|축제|교육|대회|면접|시험|개최|진행|열리|열려|열렸)/.test(q)&&
    /언제|어느날|일시|며칠|날짜/.test(q)&&!/신청|접수|모집기간|제출|납부|등록|운영시간|언제까지|마감/.test(q);
  const current=/최신|현재|지금|오늘|내일|모레|요즘|이번|최근|다음|지난|올해|작년|개정|변경|바뀌|바뀐|바뀌었|정정|개편|갱신|새로|수정|취소|폐지|연장(?:운영|공고|공지|신청|기간)|중단|재개|휴관|방학|시험기간|공휴일|예정|마감|접수(?:중|날짜|기간|일정)|(?:신청|모집|발표)(?:날짜|기간|일정)|운영시간|개관|폐관|몇시|언제까지|기한/.test(q);
  const snapshot=/(?:(?:(?:미리\s*)?(?:저장|보관)(?:해\s*(?:놓은|둔)|된|한)\s*(?:공식\s*)?(?:원문|안내|자료|본문|페이지|공지(?:사항)?)|(?:저장|보관)본|캐시)(?:\s*(?:에서만|만(?:으로)?|기준(?:으로)?|에서))(?=$|[^가-힣]|보고|으로|사용|확인|참고|알려|검색|찾아)|(?:오프라인(?:으로|에서|만)(?![가-힣])|(?:실시간|외부|인터넷|웹)\s*(?:조회|검색|접속|연결)\s*(?:없이|하지\s*말고)))/g;
  const storedOnly=snapshot.test(text);
  const topic=text.replace(snapshot," ").replace(/^\s*(?:보고|참고해서|확인해서|사용해서|검색해서)\s+/,"").trim();
  return {venue,destination,participants,eventTime,current,storedOnly,topic:storedOnly?topic:text.trim()};
});
