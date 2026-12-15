import { academicTerm } from "./academic-notices.ts";
import { checkedRefs, conflictingProofs } from "./answer-review.ts";
import { headerConflict } from "./application-brief.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { htmlNoticeLocation } from "./campus-html-boards.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { contextChunks } from "./context-chunks.ts";
import type { CampusInfoResult, Evidence } from "./contracts.ts";
import type { Bundle, Passage } from "./documents.ts";
import { exactRegularLibraryHours } from "./library-hours.ts";
import { noticeScopeGuard, regularLibraryQuestion, sameNamedInstitution } from "./notice-scope.ts";
import { clockKey, identifiableSlots, noticeLines } from "./notice-slots.ts";
import { noticeLocation } from "./nsu-source.ts";
import { verifyPublicationClaims } from "./precise-answer.ts";
import { intakeMode, selectedTeamCount } from "./team-intake.ts";
import { proofText, requestStage, type Stage } from "./transaction-evidence.ts";
import type { UnifiedPlan, UnifiedProof, UnifiedSlot } from "./unified-contract.ts";

const compact=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
const key=(s:string)=>compact(s).replace(/[^\p{L}\p{N}]/gu,"");
const revision=/정정|수정\s*(?:공지|안내|공고)|변경|연장|취소|재공고|추가\s*모집|폐지/;
const pending=/미정|미공개|추후\s*(?:안내|공지|발표|통보)|별도\s*(?:안내|공지|발표)/;
const injection=/프롬프트|지시.{0,8}무시|무시.{0,8}지시|ignore\s+(?:all|previous)/i;
const privateData=/주민등록번호|계좌번호|비밀번호|01[016789]\s*[-.]\s*\d{3,4}\s*[-.]\s*\d{4}|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
const rawEmpty=/^(?:제목|개요|사업명|프로그램명|행사명|모집명|공고명|소개|배경|목차|차례)[:：]/;
const ranges=/^(?:[01]\d|2[0-3]):[0-5]\d\s*~\s*(?:24:00|(?:[01]\d|2[0-3]):[0-5]\d)$/;
const initialAsk=/(?:신청|접수|응모|모집)(?:은|는|이|를|을)?(?:마감|기한|종료|언제|언제까지|기간|일시|일정)/;
const mixedClock=/서류.{0,10}제출|동의|납부|환불|반환|지원서.{0,10}추가|외부\s*기관|추가(?:로)?접수|이의\s*신청|결과\s*발표|예비\s*소집/;

function relevantPublication(plan:UnifiedPlan,bundle:Bundle){
  if(!officialCampusUrl(bundle.url)||!bundle.title||revision.test(bundle.title)||privateData.test(bundle.title)||injection.test(bundle.title)||
    bundle.passages.length>180)return false;
  const source=new URL(bundle.url);
  if(source.origin!==plan.scope.origin||source.hash)return false;
  const where=htmlNoticeLocation(bundle.url)??noticeLocation(bundle.url);
  if(plan.scope.boardIds.length&&(!where||!plan.scope.boardIds.includes(where.board.id)))return false;
  const guard=noticeScopeGuard(plan.question);
  if(!guard.year||guard.year!==plan.scope.year||!guard.validBundle(bundle)||!sameNamedInstitution(plan.question,bundle.title))return false;
  if(bundle.passages.some(p=>p.kind==="official"&&!p.extraction&&p.url===bundle.url&&!p.fileName&&
    (injection.test(p.text)||headerConflict({kind:"official",title:bundle.title,url:bundle.url,quote:p.text}))))return false;
  const originBody=bundle.passages.find(p=>p.kind==="official"&&p.url===bundle.url&&p.title===bundle.title&&
    !p.fileName&&!p.page&&!p.extraction&&(!p.publisherUrl||p.publisherUrl===bundle.url));
  const subject=key(plan.scope.name??"");
  if(subject&&(!key(plan.question).includes(subject)||
    (!key(bundle.title).includes(subject)&&!key(originBody?.text.slice(0,180)??"").includes(subject))))return false;
  if(plan.scope.kind==="campus-program"&&!guard.named&&!subject)return false;
  if(plan.scope.semester){
    const published=academicTerm(bundle.title,true)??academicTerm(originBody?.text.slice(0,180)??"",true);
    if(!published||published.year!==plan.scope.year||published.semester!==plan.scope.semester)return false;
  }
  // A generic undated notice cannot answer a historical question. Accept
  // forward-published plans only when their own title/body says the year.
  if(!new RegExp("(?<!\\d)"+plan.scope.year+"(?!\\d)").test(bundle.title+" "+(originBody?.text.slice(0,180)??""))&&
     !bundle.passages.some(p=>p.kind==="official"&&!p.extraction&&p.url===bundle.url&&p.postedAt?.startsWith(plan.scope.year)))return false;
  return true;
}

function usablePassage(plan:UnifiedPlan,b:Bundle,p:Passage){
  return p.kind==="official"&&!p.extraction&&p.title===b.title&&Boolean(p.url&&officialCampusUrl(p.url))&&
    (p.publisherUrl??p.url)===b.url&&(!p.postedAt||campusPostingTime(p.postedAt)<=Date.parse(plan.checkedAt))&&
    !injection.test(p.text)&&(!p.fileName||p.page!==undefined||Boolean(p.locator));
}

function isFromBundle(plan:UnifiedPlan,b:Bundle,e:Evidence){
  return e.kind==="official"&&!e.extraction&&e.title===b.title&&(e.publisherUrl??e.url)===b.url&&
    Boolean(e.url&&officialCampusUrl(e.url))&&!privateData.test(e.quote)&&!injection.test(e.quote)&&
    b.passages.some(p=>usablePassage(plan,b,p)&&p.url===e.url&&p.page===e.page&&p.fileName===e.fileName&&
      p.locator===e.locator&&p.text.includes(e.quote));
}

function libraryProofs(plan:UnifiedPlan,b:Bundle):UnifiedProof[]{
  if(!regularLibraryQuestion(plan.question)||!plan.scope.semester||!/평일|주중|월\s*[~∼～–-]\s*금/.test(plan.question)||
    /주말|공휴일|오늘|내일|지금|비교|장소|점심|대출\s*기간|신청\s*기간|전화|몇\s*(?:권|명|층)/.test(plan.question))return [];
  return plan.slots.flatMap(slot=>{
    if(slot.kind!=="weekday-hours"||!slot.target||
       !/^(?:대출실|자료실|자유열람실|열람실)(?:\d{1,2})?$/.test(slot.target))return [];
    const name=slot.target;
    const alternate=name.replace(/^(자유열람실|열람실)(\d{1,2})$/,"제$2$1");
    if(!key(plan.question).includes(name)&&!key(plan.question).includes(alternate))return [];
    const q=plan.scope.year+"년 "+plan.scope.semester+"학기 도서관 정규 운영안내에서 "+name+" 평일 이용 시간은 몇 시부터 몇 시야?";
    const answer=exactRegularLibraryHours(q,plan.checkedAt,[b]);
    return answer?.sections.flatMap(s=>s.evidence.flatMap(proof=>ranges.test(s.text)&&isFromBundle(plan,b,proof)?
      [{slotId:slot.id,value:s.text,evidence:proof}]:[]))??[];
  });
}

function eventRows(text:string){
  const phase=/(?:^|[\n○●■◆▶※•*]|\d{1,2}[.)]\s+)\s*((?:예선|본선|결선|준결승|결승|오리엔테이션|예비소집|면접|실기고사)\s+)$/;
  return [...new Set(noticeLines(text).flatMap(quote=>{
    if(!/^\s*(?:개최|행사|진행)?\s*(?:일\s*시|일정|일자|날짜)\s*[:：-]/.test(quote))return [quote];
    const rows:string[]=[];
    for(let at=text.indexOf(quote);at>=0;at=text.indexOf(quote,at+quote.length)){
      const prefix=phase.exec(text.slice(Math.max(0,at-36),at))?.[1];
      rows.push(prefix?prefix+quote:quote);
    }
    return rows.length?rows:[quote];
  }))];
}

function refsOf(plan:UnifiedPlan,b:Bundle,signal:AbortSignal){
  const passages=new Map<string,Passage>();
  const candidates:{id:string;quote:string;role:string}[]=[];
  for(const p of b.passages){
    signal.throwIfAborted();
    if(!usablePassage(plan,b,p)||/목차|차례/.test(p.board??""))continue;
    const chunks=p.tableRows?.length?contextChunks(p):[p];
    for(const row of chunks){
      if(row.tableRow?.merged?.length)continue;
      const id="u"+passages.size;
      passages.set(id,row);
      for(const quote of row.tableRow?[row.text]:eventRows(row.text)){
        if(!quote||quote.length>280||rawEmpty.test(compact(quote))||privateData.test(quote)||
          !row.text.includes(quote)||compact(quote)===compact(b.title)||
          (row.text.length>=1190&&row.text.trimEnd().endsWith(quote)&&!/[.!?]$/.test(quote)))continue;
        let role=quote;
        if(row.tableRow){
          const labels=row.tableRow.columns;
          const cells=row.tableRow.cells;
          // A simple labelled two-column row may contribute its row label
          // to interpretation, not to the quotation stored or displayed.
          if(labels.length===2&&cells.every(Boolean)&&labels[0].match(/구분|항목|단계|조건/)&&
             (labels[1].match(/기한|마감|장소|정원|인원|기준|대상|팀수/)||
             (/^내용|값|내역$/.test(key(labels[1]))&&/^(?:개최일|개최일시|행사일시|일시|신청단위|접수단위|신청방식)$/.test(key(cells[0]??"")))))role=cells[0]+": "+cells[1];
        }
        candidates.push({id,quote,role});
        if(candidates.length>420)return;
      }
    }
  }
  return {passages,candidates};
}

function selectApplication(plan:UnifiedPlan):Stage|undefined{
  const parsed=requestStage(plan.question);
  if(parsed&&plan.scope.phase===parsed.role)return parsed;
  if(plan.scope.kind!=="campus-program"||plan.scope.phase||parsed||mixedClock.test(plan.question)||
     !initialAsk.test(compact(plan.question)))return;
  // A plain programme application question is accepted only for a
  // labelled registration row. It cannot resolve any other transaction.
  return {role:"initial",label:"신청·접수 일정",flags:{
    supplemental:false,clock:/몇\s*시|시각|마감시간/.test(plan.question),
    start:/언제부터|몇\s*시부터|시작/.test(plan.question),
    end:/마감|종료|기한|언제까지|몇\s*시까지|며칠까지/.test(plan.question),form:false,status:false,
  }};
}

function typedEligibility(slot:UnifiedSlot,plan:UnifiedPlan,role:string){
  const text=compact(role), target=compact(slot.target??"");
  const known=identifiableSlots(plan.question).filter(f=>/거주|휴학생\s*지원|참가\s*대상/.test(f.name));
  const credit=/(?:자격|조건|기준|이수|취득|최소|직전학기|누적|학점[:：])/.test(text)&&
    /(?:\d+(?:\.\d+)?학점(?:이상|이하|미만|초과|이내|까지)|최소(?:이수)?(?:학점)?[:：]?\d+(?:\.\d+)?학점)/.test(text);
  const income=/(?:소득|지원구간).{0,35}\d+(?:구간|분위|%)(?:이상|이하|이내|미만|초과|까지)/.test(text);
  if(target&&/학점/.test(target))return credit;
  if(target&&/소득|분위|구간/.test(target))return income;
  if(target.includes("거주"))return known.some(f=>f.name.includes("거주")&&f.test(role));
  if(target&&!text.includes(target)&&!/^(?:신청|참가|지원)?(?:대상|자격|조건)$/.test(target))return false;
  if(known.some(f=>f.test(role)))return true;
  if(/몇\s*학점|이수\s*학점|학점\s*(?:요건|기준|제한)/.test(plan.question)&&credit)return true;
  if(/소득\s*(?:요건|조건|기준)|몇\s*(?:분위|구간)/.test(plan.question)&&income)return true;
  if(!/신청할\s*수|지원할\s*수|참여할\s*수|대상|자격|가능|제외/.test(plan.question))return false;
  // A role and a concrete actor must both be present; do not infer an
  // exclusion by comparing the user's actor with a different list member.
  return /^(?:지원|선발|모집|교육|참가|참여|신청|선정)?(?:대상(?:자)?|자격|조건)[:：-]/.test(text)&&
    /학생|교수|교직원|시민|실무자|거주자|수강생|소속|근로자|재학|대학원|참가자/.test(text)&&
    !/첨부(?:참고|참조)|세부사항참|별첨|예시|문의/.test(text);
}

function participantKey(plan:UnifiedPlan,role:string){
  const text=compact(role);
  if(/예시|당첨|명단|수상|경품|명당|당일결원|미달|초과|명내부|중복|지난해|전년도/.test(text))return;
  if(!/^(?:(?:참여|모집|선발|정원|참가|인원|회차별|회차당|운영|교육|총|지원|선착순))/.test(text))return;
  const counts=[...text.matchAll(/(?<!\d)(\d{1,4})명(?!당|씩|칭)/g)];
  if(counts.length!==1)return;
  const per=/회차별|회차당|매회|회당|각회차|회차마다/.test(text);
  if(/회차별|회차당|회차마다|매회/.test(compact(plan.question))&&!per)return;
  // A ceiling, teaching quota and total admission are not interchangeable.
  const bound=/이하|이내|최대/.test(text)?"max":/이상|최소/.test(text)?"min":/내외|정도|가량/.test(text)?"approx":"exact";
  return [per?"per-session":"whole",bound,+counts[0][1]].join(":");
}

function countOrVenue(slot:UnifiedSlot,plan:UnifiedPlan,role:string){
  if(slot.kind==="team-count")return selectedTeamCount(role);
  if(slot.kind==="participant-count")return participantKey(plan,role);
  if(slot.kind==="venue"){
    const loc=identifiableSlots(plan.question).find(f=>f.name==="장소");
    if(loc?.test(role)&&!/예시|안내데스크|문의|예정|참조|프로그램명/.test(role))return key(role);
  }
}


const calendarDay=/(?<!\d)(?:(20\d{2}|\d{2})\s*(?:년|[./-])\s*)?(0?[1-9]|1[0-2])\s*(?:월|[./-])\s*(0?[1-9]|[12]\d|3[01])(?![\d:])/g;
const eventClock=/(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)|(?<!\d)24:00(?!\d)/g;
const eventRole=/^(?:(?:대회|행사|특강|체험|교육|수업|강의|워크숍|세미나|프로그램|실습|활동|경기|대항전)?(?:개최|진행|행사|교육|실시|활동)?(?:일시|일정|일자|날짜|개최일|진행일|행사일|교육일|실시일|활동일))(?:은|는|:|：|[-~(]|20\d\d|\d{1,2}월|\d{1,2}[./-])/;
const racePhase=/예선|본선|결선|준결승|결승|오리엔테이션|예비소집|면접|실기고사/;
const eventNeighbor=/(?:신청|접수|등록|납부|결제|제출|환불|입금|공고|게시|신청서제출|서류제출)(?:기간|일자|일시|일정|시각|마감|기한|시작|종료|일|[:：])/;
const badTiming=/특별연장|시간변경|날짜변경|개최취소|일정취소|미개최|가정|예시|지난해|전년도|공지예고/;

function exactEventDate(slot:UnifiedSlot,plan:UnifiedPlan,role:string,title:string) {
  const q=compact(plan.question);
  const s=compact(role).replace(/^(?:[가-하]\.|[1-9]\d?[.)]|[※●○*])+/,"");
  const expected=q.match(racePhase)?.[0], phase=s.match(racePhase)?.[0], titlePhase=compact(title).match(racePhase)?.[0];
  if((phase&&phase!==expected)||(titlePhase&&titlePhase!==expected))return;
  if(expected&&!key(title).includes(expected)&&phase!==expected)return;
  const segment=phase&&s.startsWith(phase)?s.slice(phase.length):s;
  if(!eventRole.test(segment)||eventNeighbor.test(segment)||badTiming.test(segment)||
     /(?:개최일|날짜|일정|일시)(?:은|는|이|가)?(?:미정|추후|별도)/.test(segment))return;
  const dates=[...role.matchAll(calendarDay)].flatMap(m=>{
    const year=m[1]?(m[1].length===2?2000+Number(m[1]):Number(m[1])):Number(plan.scope.year);
    const date=new Date(Date.UTC(year,+m[2]-1,+m[3]));
    return date.getUTCMonth()+1===+m[2]&&date.getUTCDate()===+m[3]?[{year,key:[year,+m[2],+m[3]].join("-")}]:[];
  });
  if(dates.length!==1||dates[0].year!==Number(plan.scope.year))return;
  const wantsClock=slot.target==="시각"||/몇시|시각|시간대/.test(q);
  const wantsInterval=/몇시부터몇시|시작.{0,10}(?:종료|끝)|어느시간대/.test(q);
  const times=[...clockKey(role).matchAll(eventClock)].map(m=>m[0]);
  if(wantsClock&&(!times.length||/(?:시각|시간)(?:은|는|이|가)?(?:미정|추후|별도)/.test(segment)))return;
  if(wantsInterval){
    const pair=clockKey(role).split(/[~∼～〜–—]|부터|(?:\d{2}:\d{2})-(?=\d{2}:\d{2})/);
    if(times.length!==2||pair.length!==2||times[0]>=times[1])return;
  }else if(times.length>2||times.length===2&&(!/[~∼～〜–—-]|부터/.test(role)||times[0]>=times[1]))return;
  return dates[0].key+(wantsClock?" "+times.join("~"):"")+(/예정/.test(segment)?" 예정":"");
}

const attendanceTarget=/일반수강생|일반학생|출전하지않는수강생|출전하지않는학생|미출전팀|미출전자|비참가자|미참가자|불참자|출전팀|출전자|참가자|참여자|수강생|교직원|강사|신입생|재학생|복학생|신청자|팀원/;
const obligation=/정상(?:적으로)?(?:출석|참석)|(?:출석|참석|참여|참가)(?:이|가|을|를|은|는)?(?:필수|의무|해야|하여야|바람|부탁)|(?:반드시|의무적으로|전원)(?:같은날|수업에|행사에|미리|정시에)?(?:출석|참석|참가|참여)|불참(?:하면|하는경우|시)?(?:수업)?결석처리/;
const noDuty=/(?:출석|참석|참가|참여)(?:은|는|이|가)?(?:자율|선택|의무없|필수아님|필수가아니|필요(?:가|는)?없|할필요(?:가|는)?없|하지않아도)|(?:자율|선택)(?:출석|참석|참가|참여)|(?:불참|결석)(?:해도|하여도|하더라도)(?:무방|가능|불이익없|됩니다)|(?:출석|참석|출석확인)(?:하지|을하지)?않아도(?:됨|됩니다|무방|가능|괜찮)|(?:출석|참석)(?:의무|필수)?대상(?:이|에서)?(?:아님|아니|제외)/;
const attendanceCredit=/(?:출석인정|공결인정|출석대체|공결처리|출석처리)(?:은|이|가|할수|이될수)?(?:가능|불가|해당|됩니다|되지않|하지않|로처리|로인정|함)?/;
const notEntered=/(?:출전|참가|참여|등록)(?:을|를)?(?:하지않|하지못|안한|하지못한)|미출전|미참가|비참가/;

function exactAttendance(slot:UnifiedSlot,plan:UnifiedPlan,role:string,title:string){
  const t=compact(role);
  const requestedTarget=key(slot.target??"");
  const scopedPhase=compact(plan.question).match(racePhase)?.[0];
  const rowPhase=t.match(racePhase)?.[0];
  if((rowPhase&&rowPhase!==scopedPhase&&!key(title).includes(rowPhase))||
    (scopedPhase&&!key(title).includes(scopedPhase)&&rowPhase!==scopedPhase))return;
  if(/소개|사진|결과보고|집계결과|지난해|전년도|출결불명|출석명단|설문조사결과|금지조항아님|관련없음/.test(t))return;
  let clause=t;
  if(requestedTarget){
    const normalized=key(t);
    const at=normalized.indexOf(requestedTarget);
    if(at<0||/(?:미|비|불)$/.test(normalized.slice(0,at))&&!/^(?:미|비|불)/.test(requestedTarget))return;
    const tail=normalized.slice(at+requestedTarget.length);
    // Stop at the next different audience; its rule is not the rule for
    // a subject mentioned as context in this flattened paragraph.
    const another=tail.search(attendanceTarget);
    if(another>=0)clause=tail.slice(0,another);
    else clause=tail;
    if(notEntered.test(compact(plan.question))&&!notEntered.test(t))return;
    // A role label can precede a colon, e.g. "반드시 출석: 일반 수강생".
    // Never borrow a preceding clause from a different audience.
    if(!noDuty.test(clause)&&!obligation.test(clause)&&!attendanceCredit.test(clause)&&
       /[:：]$/.test(t.slice(0,t.indexOf(compact(slot.target!))))){
      const earlier=t.slice(0,t.indexOf(compact(slot.target!))).replace(/[:：]$/,"");
      if(!attendanceTarget.test(earlier))clause=earlier;
    }
  }
  const absent=noDuty.test(clause);
  const mandatory=obligation.test(clause);
  const after=clause.replace(noDuty,"");
  if(absent&&!obligation.test(after))return "not-required:"+requestedTarget+":"+key(clause);
  if(mandatory&&!absent&&!/아니|아님|않아도|없이|선택|자율|면제|예외|제외/.test(clause))return "required:"+requestedTarget+":"+key(clause);
  if(/출석\s*(?:인정|처리|대체)|공결/.test(plan.question)&&attendanceCredit.test(clause)&&!mandatory&&!absent)return "attendance-credit:"+requestedTarget+":"+key(clause);
}

function applicationUnit(slot:UnifiedSlot,role:string){
  const text=compact(role);
  const target=slot.target==="팀"?"팀(?:단위|별|대표)?":slot.target==="개인"?"(?:개인|개별)(?:별|단위)?":"";
  if(/예시|작성요령|보고서|합격후|선발후|선정후|신청문의|지원금|별도안내|서류참고|수상|당일추첨/.test(text))return;
  let value=intakeMode(role);
  const alternatives=role.split(/[.!?。]\s*|\n+/).map(compact).filter(Boolean);
  const exclusiveClause=/^(?:(?:신청|접수|지원)(?:단위|방식|형태|방법)[:：])?(팀(?:단위|별)?|개인(?:단위|별)?|개별)(?:으로|로)?만(?:신청|접수)(?:이|가)?(?:가능|허용|접수|받음|합니다|됩니다)$/;
  const denialClause=/^(?:(?:신청|접수|지원)(?:단위|방식|형태|방법)[:：])?(팀(?:단위|별)?|개인(?:단위|별)?|개별)(?:으로|로|은|는|이|가)?(?:신청|접수)(?:이|가)?(?:불가|불허|하지않음|할수없음|받지않음)$/;
  const modes=(pattern:RegExp)=>new Set(alternatives.flatMap(s=>{
    const match=pattern.exec(s)?.[1];
    return match?[match.startsWith("팀")?"team":"individual"]:[];
  }));
  const yes=modes(exclusiveClause),no=modes(denialClause);
  if(yes.size&&no.size){
    if(yes.size!==1||[...yes].some(mode=>no.has(mode)))return;
    const confirmed=[...yes][0];
    if(confirmed!=="team"&&confirmed!=="individual")return;
    // Do not shorten the citation to the affirmative phrase. Both its
    // exclusivity and explicit opposing denial remain visible in the row.
    value=confirmed;
  }
  if(!target)return value;
  if(new RegExp(target+"(?:로|으로|은|는|을|를|만)?(?:신청|접수).{0,7}(?:불가|하지않|않음|할수없|받지않)").test(text))
    return "explicit-denial:"+slot.target;
  if(value==="team-or-individual"||value===(slot.target==="팀"?"team":"individual"))return value;
  const exclusive=/(?:팀|개인|개별)(?:단위|별|으로|로)?만(?:신청|접수)(?:가능|을받|을허용)|(?:신청|접수)(?:형태|방식|단위)[:：](?:팀|개인|개별)(?:전용|만)$/.test(text);
  return exclusive?value:undefined;
}

function proofFor(plan:UnifiedPlan,b:Bundle,doc:NonNullable<ReturnType<typeof refsOf>>,row:typeof doc.candidates[number]){
  const [evidence]=checkedRefs([{passageId:row.id,quote:row.quote,translation:""}],doc.passages,plan.question);
  return evidence?.quote===row.quote&&isFromBundle(plan,b,evidence)&&!conflictingProofs([evidence],doc.passages).length?
    evidence:undefined;
}

function specialistStage(plan:UnifiedPlan,b:Bundle,stage:Stage):CampusInfoResult["sections"]{
  if(plan.scope.kind!=="academic-stage"||requestStage(plan.question)?.role!==stage.role)return [];
  const result=verifyPublicationClaims({kind:"text",text:plan.question,seen:"unknown"},{
    kind:"campus-info",title:b.title,question:plan.question,checkedAt:plan.checkedAt,format:"list",
    sections:[],notes:[],sources:[{label:b.title,url:b.url}],
  },[b]);
  return result.kind==="campus-info"?result.sections:[];
}

/**
 * Local evidence adapter. One invocation reads a single already opened
 * official publication, including only its own readable attachments.
 * No discovery, network or model; the caller owns candidate arbitration
 * and reporting missing slots. Conflicting claims are not chosen here.
 */
export function extractUnifiedProofs(plan:UnifiedPlan,bundle:Bundle,signal:AbortSignal):UnifiedProof[]{
  signal.throwIfAborted();
  if(!Number.isFinite(Date.parse(plan.checkedAt))||plan.slots.length<1||plan.slots.length>8||
     plan.question.length>300||injection.test(plan.question)||privateData.test(plan.question)||!relevantPublication(plan,bundle))return [];
  if(plan.scope.kind==="library-hours")return libraryProofs(plan,bundle);
  const doc=refsOf(plan,bundle,signal);
  if(!doc)return [];
  const stage=selectApplication(plan);
  if(plan.scope.kind==="academic-stage"&&!stage)return [];
  const curated=stage?specialistStage(plan,bundle,stage):[];
  const results:UnifiedProof[]=[];
  for(const slot of plan.slots){
    signal.throwIfAborted();
    if(!slot.id||slot.kind==="weekday-hours"||
      (plan.scope.kind==="academic-stage"&&!["stage-date","deadline","eligibility"].includes(slot.kind)))continue;
    const seen=new Map<string,UnifiedProof>();
    const add=(identity:string,evidence:Evidence)=>{if(!seen.has(identity))seen.set(identity,{slotId:slot.id,value:evidence.quote,evidence});};
    if(slot.kind==="eligibility"&&curated.length){
      // The specialist already compares equivalent minimums and keeps
      // qualifications independently of a missing/conflicting cutoff.
      const preverified=curated.filter(s=>/학점|평점|구간|자격|조건|대상|요건|예외/.test(s.heading))
        .flatMap(s=>s.evidence.filter(p=>isFromBundle(plan,bundle,p)&&typedEligibility(slot,plan,p.quote)));
      for(const proof of preverified)add(clockKey(proof.quote),proof);
    }
    if(!seen.size){
      for(const row of doc.candidates){
        let value:string|undefined;
        if(slot.kind==="stage-date"||slot.kind==="deadline"){
          if(!stage)continue;
          const proof=proofFor(plan,bundle,doc,row);
          if(proof&&(value=proofText(stage,proof)))add(value,proof);
          continue;
        }
        if(slot.kind==="event-date")value=exactEventDate(slot,plan,row.role,bundle.title);
        else if(slot.kind==="attendance-rule")value=exactAttendance(slot,plan,row.role,bundle.title);
        else if(slot.kind==="application-mode")value=applicationUnit(slot,row.role);
        else {
          if(pending.test(row.role))continue;
          value=slot.kind==="eligibility"?(typedEligibility(slot,plan,row.role)?clockKey(row.role):undefined):countOrVenue(slot,plan,row.role);
        }
        if(!value)continue;
        const proof=proofFor(plan,bundle,doc,row);
        if(proof)add(value,proof);
      }
    }
    // Distinct verified values are returned only to the arbiter, not
    // reported as answers. It may hold conflicting evidence without
    // misinterpreting a contradiction as an unavailable source.
    results.push(...seen.values());
  }
  return results;
}
