import type {UnifiedKind,UnifiedSlot} from "./unified-contract.ts";

const quote=/[“"‘「『][^”"’」』]{2,75}[”"’」』]/g;
const eventName=/(?:부트\s*캠프|워크\s*숍|특강|세미나|공모전|아카데미|해커톤|경진\s*대회|캠프|대회)(?![가-힣])/;
// These are separate semantic fields. In particular amending a deadline,
// asking when the event was held, and asking who had to attend are not one
// another's qualifiers.
const calendar=/(?:행사|개최|진행|실시)(?:의|는|도)?\s*(?:일시|일정|날짜|시간|일자|일)|(?:언제|몇\s*월\s*며칠|며칠)\s*(?:열렸|열었|했었|했|개최|열리|진행|실시)|(?:행사|개최|진행|실시)(?:는|은|가|이)?\s*(?:언제|며칠|몇\s*(?:월|일|시))|개최일/;
const calendarUnsupported=/(?:운영|행사|진행|실시)\s*기간|프로그램\s*(?:전체|운영)\s*일정|전체\s*(?:일정|시간표)|매주|몇\s*회차|시작\s*(?:과|이랑)\s*종료|종료\s*(?:시간|시각)|몇\s*시\s*(?:부터|까지)/;
const unsupportedMode=/신청\s*(?:방법|경로|절차|사이트)|(?:접수|참가|참여)\s*(?:방법|경로|절차|사이트)|(?:대면|비대면|온라인|오프라인)\s*(?:인지|인가|이었|이야|여부)|(?:팀|조|그룹)\s*(?:당|별로)\s*\d*\s*몇\s*명/;
const individual=/(?:개인|개별)\s*(?:도|만|으로|적으로|은|이|인가|인지|이냐|신청|지원|접수)/;
const team=/(?:팀|조|그룹)\s*(?:단위|형태|신청|지원|접수|으로|인가|인지|이냐)/;
const unit=/(?:신청|지원|접수|모집)\s*(?:단위|형태|방식)|(?:개인|개별)\s*(?:도|만|으로|적으로|은|이|인가|인지|이냐)?\s*(?:신청|지원|접수)|(?:팀|조|그룹)\s*(?:단위로?|형태로?|으로|만)?\s*(?:신청|지원|접수)/;
const explicitUnitChoice=/(?:개인|개별)\s*(?:신청|지원|접수)?\s*(?:인지|인가|이냐|이었(?:어|는지|나요)\s*(?:아니면|혹은|또는)|이랑|또는|혹은|아니면|과|[·/])\s*(?:팀|조|그룹)|(?:팀|조|그룹)\s*(?:단위|형태|신청|지원|접수)?\s*(?:인지|인가|이냐|이랑|또는|혹은|아니면|과|[·/])\s*(?:개인|개별)/;
const unsupportedCounts=/(?:한\s*팀|팀(?:당|별)|팀원|팀\s*구성).{0,15}(?:몇\s*명|인원|정원|구성)|몇\s*명씩|(?:몇\s*(?:명|팀)|인원|팀\s*수).{0,10}(?:지원했|접수했|신청했|참석했|실제로\s*참여했)|(?:지원자|신청자|접수자|참석자)\s*(?:인원|팀\s*수|숫자)/;
const conduct=/(?:출석|참석|참여|참가)\s*(?:의무|여부|해야|해야만|필수|안\s*해도|하나|해야만|[은는]\s*필수)|(?:의무|필수|반드시)\s*(?:출석|참석|참가|참여)|(?:출석|참석)(?:을|는|도)?\s*(?:해야|해야만|했어야|해야\s*했|필수|해야돼)/;
const conductUnsupported=/결석|불참|출석\s*(?:인정|대체|처리|기준)|빠졌|빠져도|안\s*가도|안\s*가면|결과|점수|제재|처벌|패널티/;
const audiences=/일반\s*(?:수강생|학생|참가자)|비\s*(?:참가자|참여자|출전팀)|출전팀|수강생|참가자|참여자|선발자|모든\s*학생|재학생|휴학생|학생|교직원/g;
const specialAsk=/마일리지|포인트|평점|학점|연락처|전화|비용|금액|무료|수수료|준비물|혜택|제출물|활동\s*내용|지원\s*내용|평가\s*기준|우대|선발\s*(?:방식|기준)|예외|유의\s*사항|홈페이지|링크|준비|문의|주소|이유|소요\s*시간|몇\s*(?:회|번|개월|주|권|원|과목|점)|환불|반환/;
const disjunctive=/아니면|또는|혹은|둘\s*중|중\s*에서\s*어느|인지\s*아닌지|(?:오전|오후|필수|선택|대면|비대면|개인|팀)\s*(?:인지|인가|이냐)/;
const marker=/몇|얼마|언제|어디|어떤|어느|무슨|누가|누구|어떻게|뭘|뭐|무엇|할\s*수|가능|필요|해야|했나요|했어|했는지|여부|대상|자격|기준|제한|요건|조건|일시|일정|날짜|시각|시간|마감|기한|기간|개시|시작|종료|정원|인원|인원수|규모|장소|위치|호실|단위|방식|절차|방법|항목/;
const filler=/^(?:\s|[·:：.?!？~]|각각|알려\s*(?:줘|주세요|줄래)|설명해\s*(?:줘|주세요)|궁금(?:해|합니다)|부탁해|말해\s*(?:줘|주세요)|인가요|이었나요)+$/;
const hinge=/(누구고|어디고|언제고|이고|이며|였고|했으며|했고|됐고|되고|였으며|인지와|일지와|인지랑|이랑\s*같이|하며|하고\s+또)(?=\s|[가-힣])/g;

const patterns:Record<UnifiedSlot["kind"],RegExp>={
  "weekday-hours":/(?:평일|주중)?\s*(?:(?:운영|이용|개방|열람)\s*시간(?:은|는|이|이랑|하고)?|몇\s*시(?:부터|까지|야|에)?|(?:여는|닫는|문을\s*여는|문을\s*닫는)\s*(?:시각|시간)|(?:몇\s*시(?:부터|까지)?)\s*(?:여는지|닫는지))/g,
  "stage-date":/(?:마감|기한|기간|종료|개시|시작|시각|날짜|일시|일정|언제(?:부터|까지)?|며칠(?:부터|까지)?|몇\s*(?:시|월|일)(?:부터|까지)?)/g,
  "eligibility":/(?:(?:모집|신청|지원|참가|참여|교육|선발)?\s*(?:대상(?:자)?|자격)(?:\s*(?:조건|기준|요건))?(?:은|는|이|이랑)?|누구(?:였|였는지|고|야|인가)?|누가|(?:신청|지원|참가|참여)\s*(?:할\s*수\s*있(?:었)?|가능)(?:었어|해|했어|여부)?)/g,
  "participant-count":/(?:모집\s*인원(?:수)?|참가\s*인원(?:수)?|참여\s*인원(?:수)?|(?:지원|선발)\s*인원|정원|인원\s*수|몇\s*명)(?:은|는|이|이가|이랑)?/g,
  "team-count":/(?:몇\s*팀|팀\s*수|모집\s*규모)(?:은|는|이|이랑)?/g,
  "deadline":/(?:신청|접수|모집)\s*(?:은|는|이|을|의)?\s*(?:마감|기한|언제\s*까지)(?:일|시각|시간|시점|날짜)?(?:은|는|이|이냐|이라고|이면)?|(?:마감|기한)\s*(?:언제|몇\s*(?:시|월|일)|며칠)(?:까지)?/g,
  "venue":/(?:(?:행사|진행|개최|실시)\s*)?(?:장소|위치)(?:는|은|이|랑)?|어디(?:서|였|였는지|고|야)|어느\s*(?:홀|실|강의실)|몇\s*호(?:실)?/g,
  "event-date":new RegExp(calendar.source,"g"),
  "attendance-rule":new RegExp(conduct.source,"g"),
  "application-mode":new RegExp("(?:"+unit.source+"|"+explicitUnitChoice.source+")","g"),
};

function meaningfulClauses(q:string,kind:UnifiedKind) {
  let text=q.replace(quote," ");
  if(kind==="campus-program"){
    // If the name is not quoted, discard only its prefix up to a supported
    // title type, never a prefix that already contains a separate question.
    const stopped=eventName.exec(text);
    if(stopped&&stopped.index<104&&!/[?？!;]|누가|언제|어디|어떻게|몇\s*(?:명|팀|시)|였고|하고\s+또/.test(text.slice(0,stopped.index)))
      text=text.slice(stopped.index+stopped[0].length);
  }
  return text.replace(hinge,"$1\n").split(/[?？!;,\n]|(?:\s|^)(?:그리고|또한|아울러|추가로|별도로)\s+/)
    .map(s=>s.trim()).filter(s=>s&&!filler.test(s));
}

export function unifiedEventRequests(question:string){
  const clauses=meaningfulClauses(question,"campus-program");
  const date=clauses.filter(clause=>calendar.test(clause)&&!calendarUnsupported.test(clause));
  const attendance=clauses.filter(clause=>conduct.test(clause)&&!conductUnsupported.test(clause));
  const mode=clauses.filter(clause=>unit.test(clause)||explicitUnitChoice.test(clause)||
    (individual.test(clause)||team.test(clause))&&/신청|지원|접수/.test(clause));
  const roles=[...new Set(attendance.flatMap(c=>[...c.matchAll(audiences)].map(m=>m[0].replace(/\s+/g," "))))];
  const choice=mode.some(c=>explicitUnitChoice.test(c)||individual.test(c)&&team.test(c));
  const variants=[...new Set(mode.flatMap(c=>[individual.test(c)?"개인":"",team.test(c)?"팀":""].filter(Boolean)))];
  return {date:date.length>0,attendance:attendance.length>0,mode:mode.length>0,
    dateTarget:date.some(c=>/시각|몇\s*시|일시|행사\s*시간/.test(c))?"시각":
      date.some(c=>/날짜|개최일|며칠|몇\s*월/.test(c))?"날짜":undefined,
    audience:roles.length===1?roles[0]:undefined,unclearAudience:roles.length>1,
    unitTarget:!choice&&variants.length===1?variants[0]:undefined,
  };
}

// Opt-in only: every meaningful part must have a supported expression, and
// no remaining date/actor/action/choice cue may be silently discarded.
// Declining this detector is not an answer and happens before any pilot IO.
export function coversUnifiedIntent(question:string,kind:UnifiedKind,slots:readonly UnifiedSlot[]){
  const clauses=meaningfulClauses(question,kind);
  if(!clauses.length||clauses.length>6)return false;
  if(kind==="academic-stage"&&[
    /최초|처음|첫\s*(?:신청|접수)/,/보완|추가\s*서류|증빙\s*제출/,/납부|결제|입금/,/동의|동의서/,
    /교내\s*(?:사전|내부|먼저)|학교\s*(?:사전|내부)/,/재단\s*직접|외부\s*기관/,
  ].filter(cue=>cue.test(question)).length>1)return false;
  const enabled=new Set(slots.map(s=>s.kind)),matched=new Set<UnifiedSlot["kind"]>();
  for(const clause of clauses){
    const dateField=enabled.has("event-date")&&calendar.test(clause)&&!calendarUnsupported.test(clause);
    const attendanceField=enabled.has("attendance-rule")&&conduct.test(clause)&&!conductUnsupported.test(clause);
    const unitField=enabled.has("application-mode")&&(unit.test(clause)||explicitUnitChoice.test(clause)||
      (individual.test(clause)||team.test(clause))&&/신청|지원|접수/.test(clause));
    const representedChoice=unitField&&explicitUnitChoice.test(clause)&&
      !/둘\s*중\s*어느|오전|오후|대면|비대면|온라인|오프라인/.test(clause);
    if(disjunctive.test(clause)&&!representedChoice||unsupportedMode.test(clause)||specialAsk.test(clause)||
      unsupportedCounts.test(clause)||conductUnsupported.test(clause)||conduct.test(clause)&&!attendanceField)return false;
    if(kind!=="library-hours"&&(calendarUnsupported.test(clause)||calendar.test(clause)&&!dateField))return false;
    if(kind==="campus-program"&&!unitField&&(individual.test(clause)||team.test(clause)))return false;
    if(kind==="campus-program"&&/(?:처음|최초|접수)\s*(?:개시|시작)|언제\s*부터|몇\s*시\s*부터|시작\s*(?:일|시각)|(?:신청|지원|접수).{0,9}(?:장소|어디서|어디로)/.test(clause))return false;
    let recognized=false;
    const locallyMatched=new Set<UnifiedSlot["kind"]>();
    let remaining=clause.replace(/(?<!\d)20\d{2}\s*(?:학년도|년도|년)?\s*(?:[-.]?\s*[12]\s*학기)?|\b[12]\s*학기|학사\s*공지|일반\s*공지|비교과\s*공지|운영\s*안내/g," ");
    // Stage-date and deadline can carry clock endpoints, but only after a
    // request for that transaction appears in this same meaningful clause.
    const transaction=/(?:신청|접수|모집|서류\s*제출|납부|동의|마감|기한|종료|개시)/.test(clause);
    // Atom consumption is independent of plan output order. Detect a team
    // count before cleaning the applicant-unit vocabulary around it.
    const priority:UnifiedSlot["kind"][]=["weekday-hours","stage-date","attendance-rule","participant-count","team-count",
      "eligibility","event-date","deadline","venue","application-mode"];
    for(const k of priority){
      if(!enabled.has(k))continue;
      if((k==="stage-date"||k==="deadline")&&!transaction||
        k==="event-date"&&!dateField||k==="attendance-rule"&&!attendanceField||k==="application-mode"&&!unitField)continue;
      remaining=remaining.replace(patterns[k],()=>{
        recognized=true;
        matched.add(k);
        locallyMatched.add(k);
        return " ";
      });
      if(k==="deadline"&&locallyMatched.has("deadline")&&transaction)
        remaining=remaining.replace(/언제(?:까지)?|몇\s*(?:시|월|일)(?:까지)?|며칠(?:까지)?|시각|마감\s*날짜|날짜/g," ");
      if(k==="event-date"&&locallyMatched.has(k)&&dateField)
        remaining=remaining.replace(/언제|몇\s*(?:월|일|시)|며칠|시각|날짜|일시|했(?:나요|는지|어)|열렸(?:는지|나요)?/g," ");
      if(k==="attendance-rule"&&locallyMatched.has(k)&&attendanceField)
        remaining=remaining.replace(/했(?:나요|는지|어)|의무|필수|여부/g," ");
      if(k==="application-mode"&&unitField){
        if(!locallyMatched.has(k)) {recognized=true;matched.add(k);locallyMatched.add(k);}
        remaining=remaining.replace(new RegExp(unit.source+"|"+explicitUnitChoice.source,"g")," ")
          .replace(/(?:개인|개별|팀|조|그룹)\s*(?:도|만|으로|적으로|은|이|인가|인지|이냐|단위)?|(?:신청|지원|접수)(?:은|는|이|을|를)?\s*(?:할\s*수\s*있(?:었)?|가능)(?:했)?(?:는지|나요|어)?|단위(?:가|는|는지|였는지)?|뭐야|무엇(?:이야|인지)|했(?:는지|나요|어)|여부/g," ");
      }
    }
    if(!recognized||marker.test(remaining))return false;
  }
  return enabled.size>0&&[...enabled].every(k=>matched.has(k));
}
