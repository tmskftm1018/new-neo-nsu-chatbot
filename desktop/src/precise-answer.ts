import { asksTeamIntake, selectedTeamCount, intakeMode } from "./team-intake.ts";
import {exactRegularLibraryHours} from "./library-hours.ts";
import { proofText, requestStage, type Stage } from "./transaction-evidence.ts";
import type { CampusInfoResult, Evidence, HistoryItem, NoticeInput } from "./contracts.ts";
import type { Bundle, Passage } from "./documents.ts";
import { checkedRefs, conflictingProofs } from "./answer-review.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { noticeScopeGuard, sameNamedInstitution } from "./notice-scope.ts";
import { anchoredAttachment, clockKey, identifiableSlots, noticeLines } from "./notice-slots.ts";
import { programScope } from "./program-scope.ts";
import { queryTerms } from "./retrieval.ts";
import { makeRetrievalProfile } from "./retrieval-evidence.ts";
import { relatedDepartments } from "./nsu-departments.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { contextChunks } from "./context-chunks.ts";

const compact=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
const key=(s:string)=>compact(s).replace(/[^\p{L}\p{N}]/gu,"");
const hold="공식 원문으로 확인하지 못한 항목이 있어요. ";
const date=/(?<!\d)(?:20\d\d\s*(?:년|[./-])\s*)?(?:0?[1-9]|1[0-2])\s*(?:월|[./-])\s*(?:0?[1-9]|[12]\d|3[01])(?![\d:])/;
const clock=/(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)|(?<!\d)24:00(?!\d)/;
const pending=/(?:추후|별도|향후|차후).{0,14}(?:공지|안내|통보|발표|공개)|미(?:공개|확정|정)|공개하지않|명시하지않|제공하지않|이공지에(?:는)?(?:없|미기재)/;
const release=/(?:공개|발표|공지|나와|기재|명시|공시|정해|확정|적혀|알려).{0,8}(?:있|됐|되었|났|나|었|업로드)|언제(?:공개|발표)|(?:공개|발표|확정)(?:여부|일정|예정)|미정|미공개|추후(?:에)?(?:공개|발표|공지|안내)/;
const revisions=/정정|변경|취소|연장|폐지|재공고|정오표|수정\s*공고/;
const unsafe=/https?:|@|\d{6}[- ]?[1-4]\d{6}|01[016789][ -.]?\d{3,4}[ -.]?\d{4}|프롬프트|ignore (all|previous)|지시.{0,8}무시|무시.{0,8}지시|비밀번호|계좌번호|주민등록번호/i;
const personal=/내가|제가|개인|나의|내\s+(?:성적|로그인|신청|예약)|학번|로그인정보|개인정보|아냐|맞아|맞는지|사실이야/;
const titleOnly=/(?:소개|공고명|프로그램명|행사명|제목|배경|개요|목적)[:：]/;
const conflicting=/반대로|취소|연장|변경|정정|예시|가정|안\s*할|했으나|아니며|아닙|아님/;


const noClaim="질문한 값을 공식 원문에서 확인하지 못했어요.";
const scopeLimit="질문에서 지정한 기관·사업·시기와 일치하는 답변 근거를 확인하지 못했어요.";
const partialScope="질문에서 지정한 범위와 다른 자료는 답변에서 제외했어요.";
const partialAnswer="요청한 항목 중 아래 원문으로 확인할 수 있는 내용만 표시했어요.";
const excerptHeading=/^(?:공식\s*)?원문(?:\s*(?:발췌|인용)|\s*\d+)?$/;
const caution=/Gemini|사용\s*한도|실시간\s*검색|저장된\s*자료|본문.{0,14}(?:미확인|읽지 못)|첨부.{0,22}(?:미확인|못했|열지 않았)|이미지.{0,14}(?:미확인|정확|인식)|글자.{0,12}확인|개별.{0,12}확인|추가 검증|서로 달라|서로 일치하지|충돌|상충|같은 항목|공식 공지 링크|원문에서|아래에서|자료 확보/;
const limitation=(notes:string[],note:string)=>[...new Set([...notes.filter(n=>caution.test(n)&&!/^AI 요약을 확정하지|^공식 공지의 관련 문구를 직접 발췌/.test(n)),note])];
const clockRange=(s:string)=>{
  const normalized=clockKey(s);
  return /(?:[01]\d|2[0-3]):[0-5]\d(?:.{0,12})[~∼～〜—–-](?:.{0,10})(?:[01]\d|2[0-4]):[0-5]\d/.test(normalized)||
    /(?:[01]\d|2[0-3]):[0-5]\d부터.{0,12}(?:[01]\d|2[0-4]):[0-5]\d/.test(normalized);
};

// Time and closure are scoped answers, even if the same number occurs in
// multiple periods. Evaluate the quote (or its verified table row), not a
// model-generated heading. A qualified hours question may include an
// explicitly requested exception, but never silently import that exception.
function serviceCondition(q:string){
  const asks=compact(q);
  if(!/운영|개방|근무|이용시간|열람시간|열었|닫았|문을열|문을닫|개관|폐관|몇시(?:에|부터|까지)/.test(asks)||
    !/몇시|열람시간|이용시간|운영시간|개방시간|근무시간|시간대|휴무|휴관|운영했|운영안|열었|닫았|문을열|문을닫/.test(asks))return;
  const ordinary=/평소|정규|통상|일반(?:학기|이용|운영|근무)|학기중|정상(?:운영|근무|개방)|상시|평일|주중/.test(asks);
  const holiday=/공휴일|법정휴일|대체휴일/;
  const summer=/하계|여름방학|여름휴가/;
  const winter=/동계|겨울방학|겨울휴가/;
  const exam=/(?:중간|기말)(?:고사|시험|평가)|시험기간|고사기간|시험대비/;
  const closure=/임시휴관|임시휴무|휴관|휴무|휴점|폐쇄|운영중단|이용중단|미운영|운영하지않/;
  const special=/임시운영|단축운영|연장운영|특별운영|임시개방|단축근무|연장개방|한시운영/;
  const weekday=/평일|주중|월[~∼～–-]금|월요일부터금요일/;
  const weekend=/주말|토요일과일요일|토[~∼～–-]일/;
  const constraints=[holiday,summer,winter,exam,closure,special,weekday,weekend];
  const relative=/(?:아닌|아니고|제외|빼고|말고|이외|외에|비교|각각|하고|이랑)/.test(asks);
  const wants=(re:RegExp)=>re.test(asks);
  const season=wants(summer)!==wants(winter)?(wants(summer)?summer:winter):undefined;
  const reset=/(?:정상|정규)(?:적인)?(?:운영|근무|개방|이용)|원상복귀|운영재개|근무재개/;
  const returnAsked=Boolean(season&&reset.test(asks)&&/돌아|되돌|복귀|복원|재개|언제부터(?:다시|정상|정규)/.test(asks));
  const role=(s:Section)=>/운영|근무|시간|휴무|휴관|휴점|개방|이용|요일|발췌|정규|평일|주말/.test(compact(s.heading))||
    (clockRange(s.text)&&s.evidence.some(e=>clockRange(e.quote)));
  if(!ordinary&&!constraints.some(wants))return;
  function accepts(e:Evidence,s:Section){
    if(e.kind!=="official")return false;
    const quote=compact(e.quote);
    const heading=compact(s.heading);
    const title=compact(e.title);
    // Lack of a positive qualifier is not evidence for the opposite
    // qualifier. Parsed term-wide hours on an ordinary notice are allowed
    // if no competing row or title says the hours are temporary.
    const explicitlyOrdinary=/^(?:정규|정상|평소|일반)(?:운영|근무|개방|이용)|^학기중(?:일반|정상|정규|평일|주중)/.test(quote);
    // A question about break hours and the date ordinary hours resume
    // asks for two phases, not only the ordinary hours. Bind each answer
    // to its own evidence in the requested seasonal announcement.
    if(returnAsked&&season&&season.test(title+" "+quote)){
      const opposite=season===summer?winter:summer;
      if(opposite.test(title+" "+quote)||[exam,holiday,closure].some(re=>re.test(title+" "+quote)&&!wants(re)))return false;
      const returns=reset.test(quote)&&/복귀|복원|돌아|되돌|재개|부터|다시|전환/.test(quote)&&
        (/개강(?:일|날|시|부터|하는날)|학기(?:가)?시작|수업(?:이)?시작/.test(quote)||date.test(e.quote));
      if(returns)return !clockRange(quote)||/정상|정규|원상|재개/.test(heading);
      if(clockRange(quote)&&!explicitlyOrdinary&&
         /^(?:방중|동계|하계|여름방학|겨울방학|단축|임시)?(?:운영|근무|개방|이용)(?:기간|시간|시간대)[:：]/.test(quote))return true;
    }
    if(ordinary&&!explicitlyOrdinary&&[exam,closure,special,summer,winter,holiday].some(re=>re.test(title)&&!wants(re)))return false;
    if(ordinary&&[exam,closure,special,summer,winter].some(re=>re.test(quote)&&!wants(re)&&
      !(re===closure&&holiday.test(quote)&&wants(holiday))))return false;
    for(const [a,b] of [[summer,winter],[weekday,weekend],[weekend,weekday]] as const){
      if(wants(a)&&!wants(b)&&b.test(title+" "+quote)&&!a.test(quote))return false;
    }
    if(wants(weekday)&&!wants(weekend)&&weekend.test(quote)&&!weekday.test(quote))return false;
    // Do not present a holiday-only or exam-only range as the unqualified
    // operating schedule when the student asked about regular conditions.
    if(ordinary&&relative&&(holiday.test(quote)||exam.test(quote))&&clockRange(quote)&&
       !/평소|정규|학기중|평일|일반/.test(quote)&&!holiday.test(heading)&&!exam.test(heading))return false;
    return true;
  }
  return {role,accepts};
}

function filterService(q:string,r:HistoryItem["result"]):HistoryItem["result"]{
  const scope=serviceCondition(q);
  if(!scope||r.kind!=="campus-info"||r.format==="comparison"||r.followUp)return r;
  const sections=r.sections.filter(s=>!scope.role(s)||s.evidence.length>0&&s.evidence.every(e=>scope.accepts(e,s)));
  if(sections.length===r.sections.length)return r;
  const hasTime=sections.some(s=>scope.role(s)&&s.evidence.some(e=>clockRange(e.quote)));
  const annotations=hasTime?[]:[hold+"질문한 조건의 운영 시간"];
  const wrong=new Set(r.sections.filter(s=>!sections.includes(s)).flatMap(s=>s.evidence.map(e=>e.publisherUrl??e.url)));
  const right=new Set(sections.flatMap(s=>s.evidence.map(e=>e.publisherUrl??e.url)));
  return {...r,title:sections.length?r.title:"학교 정보 확인",sections,
    sources:r.sources.filter(source=>!wrong.has(source.url)||right.has(source.url)),
    notes:[...limitation(r.notes,partialScope),...annotations]};
}

function newAnswerNotes(notes:string[],answered:Iterable<string>,missing:string[]){
  const names=new Set([...answered].map(key));
  const previous=notes.filter(n=>n.startsWith(hold)).flatMap(n=>n.slice(hold.length).split(" · "));
  const remaining=[...new Set([...previous.filter(n=>!names.has(key(n))),...missing])];
  const keep=notes.filter(n=>!n.startsWith(hold)&&!/^질문과 관련된 공식 원문을 발췌|^공식 자료에서 인용으로 확인된 답변|^질문과 관련된 공식 원문 구절을 확정|^AI 요약을 확정하지|^공식 공지의 관련 문구를 직접 발췌/.test(n));
  return [...new Set(keep),...(remaining.length?[hold+remaining.join(" · ")]:[])];
}


function readScope(q:string){
  const guard=noticeScopeGuard(q);
  const programme=programScope(q);
  const areas=[...new Set([...q.normalize("NFKC").matchAll(/(?:^|\s)([가-힣]{2,8}(?:광역시|특별시|특별자치시|도|시|군|구))(?:의|에서|이|가|는|은)?\s*(?=장학|지원사업|청년지원|공고|구청|시청|군청|거주자|주민|지자체)/gu)]
    .map(m=>m[1]).filter(t=>!/신청시|접수시|마감시|당시|제출시|다음날|지원시|등록시|남서울/.test(t)))];
  const sponsor=!sameNamedInstitution(q,"");
  const dept=relatedDepartments(q).map(([name])=>name);
  const explicit=Boolean(guard.named||sponsor||programme||areas.length===1);
  const profile=makeRetrievalProfile(q,guard,[]);
  function title(title:string){
    if(!guard.validTitle(title)||!sameNamedInstitution(q,title)||!profile.acceptsTitle(title))return false;
    if(programme&&!programme.accepts(title))return false;
    if(areas.length===1&&!key(title).includes(areas[0]))return false;
    const depts=relatedDepartments(title).map(([name])=>name);
    if(dept.length===1&&depts.length&&!depts.includes(dept[0]))return false;
    return true;
  }
  return {guard,title,explicit};
}

type Field={label:string; fits:(row:string)=>boolean; negative?:(row:string)=>boolean};
type Section=CampusInfoResult["sections"][number];

function fieldsFor(q:string):Field[]{
  const fields:Field[]=[];
  const t=compact(q);
  const askedPublication=release.test(t)||/공지(?:됐|되었|했|되어|에나와)|나와(?:있|있었)|나왔|공개[야지?]|발표[야지?]/.test(t);
  function add(label:string,fits:Field["fits"],negative?:Field["negative"]){
    fields.push({label,fits:s=>!pending.test(compact(s))&&fits(s),negative});
  }
  // A role-labelled absence is evidence. A missing label, a table of
  // contents, and "see the attachment" never prove non-publication.
  function negative(role:RegExp){
    return (row:string)=>{
      const s=compact(row);
      const at=s.search(role);
      if(at<0||conflicting.test(s)||/공지예정이?아니|안내하지않(?:는다|음)는아|미정이?아니|미공개이?아니/.test(s))return false;
      const tail=s.slice(at);
      return tail.length<=120&&pending.test(tail)&&!date.test(tail)&&!clock.test(clockKey(tail));
    };
  }
  const school=/(?:교내|학교|대학|학과)(?:에|의|용|에서|가|로|별|내)?(?:사전|1차|먼저|우선|선등록|접수|제출|추천|내부|낼)/;
  const external=/(?:외부|재단|기관|본재단|재단직접|주관기관|시청|군청|구청|교외|공단)(?:에|의|에서|이|로|누리집|온라인|시스템|쪽|웹사이트){0,3}(?:별도|최종|온라인|직접|접수|제출|신청|등록|이메일|방문)/;
  const staged=school.test(t)&&external.test(t)&&/마감|언제|기한|기간/.test(t);
  const standardDays:[string,RegExp][]=[
    ["평일",/평일|주중|월[~∼～–-]금/],
    ["주말",/주말|토[~∼～–-]일/],
    ["토요일",/토요일/],
    ["일요일",/일요일/],
  ];
  const daySlots=serviceCondition(q)?standardDays.filter(([,pattern])=>pattern.test(t)):[];
  for(const old of identifiableSlots(q)){
    if(daySlots.length>=2&&old.name==="운영 시간")continue;
    if(old.name==="정상 운영 복귀"&&!/복귀|재개|돌아|원상|되돌|언제부터정상/.test(t))continue;
    if(staged&&/^(?:신청·접수 일정|서류 제출 마감|접수 일정)$/.test(old.name))continue;
    add(old.name,old.test,
      askedPublication ? negative(new RegExp(key(old.name).replace(/(?:운영|행사|참가|지원|신청접수|정상운영|반환환불|여부|조건|기한)$/,"") )) : undefined);
  }
  if(daySlots.length>=2){
    for(const [label,days] of daySlots)add(label+" 운영 시간",row=>{
      const s=compact(row);
      const match=s.search(days);
      if(match<0||match>36||!/운영|개방|근무|시간|이용|[:：]/.test(s)||/휴무|휴관|미운영|운영안함|임시|시험대비/.test(s))return false;
      const rest=s.slice(match+(s.match(days)?.[0].length??0));
      const adjacent=daySlots.filter(([,other])=>other!==days).reduce((first,[,other])=>{
        const index=rest.search(other);
        return index<0?first:Math.min(first,index);
      },rest.length);
      return clockRange(rest.slice(0,adjacent));
    },askedPublication?negative(days):undefined);
  }
  const actions:[string, RegExp, RegExp][]=[
    ["서류 제출",/서류(?:를|는|을)?제출|방문제출|우편제출|제출마감|서류마감/,/^(?:(?:방문|우편|등기|현장|온라인)?(?:추가|신청|증빙)?서류(?:제출)?|(?:방문|우편|등기|현장|온라인)제출)(?:일시|기간|일정|일|마감|기한|시각|시간|[:：])/],
    ["반환 신청",/환불|반환|돌려(?:받|받을|달|주)/,/^(?:등록금(?:납부후)?|수강료|참가비)?(?:환불|반환)(?:신청|접수|기한|마감|기간|일|[:：])/],
    ["납부",/등록금납부|납부|납입|결제|돈을내|등록기간|등록마감/,/^(?:등록금|수강료|참가비)?(?:납부|납입|결제|등록)(?:기간|일정|기한|마감|일|시간|[:：])/],
    ["이의 신청",/이의(?:신청|제기)|재심사신청/,/^(?:이의(?:신청|제기)|재심사신청)(?:기간|일|마감|기한|일정|[:：])/],
    ["결과 발표",/합격자(?:발표|공개)|선발결과|결과발표|결과공개/,/^(?:선발결과|합격자발표|결과발표|결과공개)(?:일정|일자|일시|일|예정|[:：])/],
    ["신청·접수",/(?:신청|접수|모집)(?:은|는|이|을)?(?:마감|시작|종료|기간|일정|일시|기한|언제|몇시|몇월|며칠|날짜|까지)/,/^(?:(?:온라인|정규|사전|인터넷|포털|원서|수강|참가|참여|등록|지원|사업)){0,3}(?:신청|접수|모집)(?:기간|일정|일자|일시|일|시각|시작|종료|마감|기한|[:：])/],
  ];
  const queryParts=t.split(/[?,·!;]|(?:이고|이며|였고|됐고|했고|하고|인가요)|그리고|그리고나서|또한|및/);
  if(staged){
    for(const [label,role,other] of [["학교 사전 접수·제출",school,external],["외부 기관 접수·제출",external,school]] as const){
      const wantsClock=queryParts.some(p=>role.test(p)&&/시각|몇시|몇시에|마감시간/.test(p));
      add(label,row=>{
        const s=compact(row);
        return role.test(s.slice(0,45))&&!other.test(s)&&date.test(row)&&
          /마감|기한|까지|[~∼～–—]/.test(s)&&!conflicting.test(s)&&
          (!wantsClock||clock.test(clockKey(row.split(/[~∼～–—]|부터/).at(-1)!)));
      },askedPublication?negative(role):undefined);
    }
  }
  for(const [label,wanted,describes] of actions){
    if(staged&&/서류 제출|신청·접수/.test(label))continue;
    if(fields.some(f=>f.label===label+" 일정"||label==="반환 신청"&&f.label.startsWith("반환")||label==="서류 제출"&&f.label.startsWith("서류 제출")))continue;
    const clauses=queryParts.filter(p=>wanted.test(p)&&/언제|날짜|며칠|일정|기간|부터|까지|마감|기한|공개|발표일|공시|몇시|일시/.test(p));
    if(!clauses.length)continue;
    if(label==="신청·접수"&&clauses.every(p=>(/이의신청|서류제출|반환신청|환불신청/.test(p))))continue;
    const askClock=clauses.some(s=>/시각|몇시|마감시간|일시/.test(s));
    const askStart=clauses.some(s=>/몇시부터|언제부터|시작일|시작과|접수시작/.test(s));
    const askEnd=clauses.some(s=>/마감|기한|언제까지|며칠까지|몇시까지|종료일/.test(s));
    add(label+(askEnd&&!askStart?" 마감":" 일정"),row=>{
      const s=compact(row).replace(/^(?:가\.|나\.|\d{1,2}[.)])/,"");
      if(!describes.test(s)||!date.test(row)||conflicting.test(s)||/기준일|작성일|공지일/.test(s))return false;
      if(label==="신청·접수"&&/(?:반환|환불|이의|서류|납부)(?:신청|접수|제출)/.test(s))return false;
      const ranged=/[~∼～–—]|부터/.test(s);
      if(askStart&&askEnd&&!ranged)return false;
      if(askEnd&&!/[~∼～–—]|기한|마감|까지|종료/.test(s))return false;
      if(askClock){
        const halves=row.split(/[~∼～–—]|부터/);
        if(!clock.test(clockKey(halves.at(-1)!)) || (askStart&&askEnd&&!clock.test(clockKey(halves[0]))))return false;
      }
      return true;
    },askedPublication?negative(describes):undefined);
  }
  const limits:[string,RegExp,RegExp,RegExp][]=[
    ["학점 기준",/몇학점|이수학점|최소학점|학점(?:기준|요건|제한|상한)|학점.{0,8}(?:이상|이하|돼야|필요)/,/학점|이수|취득/,/\d+(?:\.\d+)?학점(?:이상|이하|미만|초과|이내|까지|을?취득|을?이수)/],
    ["평점 기준",/평점(?:이|은|이랑|와|과)?(?:몇|기준|조건|하한|이상|이하|커트|제한)|gpa|몇점(?:이상|이하)/,/평점|gpa/,/\d(?:\.\d{1,3})?(?:점)?(?:이상|이하|미만|초과|이내|까지)/],
    ["소득 기준",/소득|지원구간|몇분위/,/소득|지원구간/,/\d+(?:구간|분위|%)(?:이상|이하|이내|초과|미만|까지)/],
    ["연령 기준",/몇살|연령(?:은|이|기준|제한|요건)|만나이|나이(?:제한|기준|조건|요건)/,/연령|만\d+세|나이/,/\d+(?:세|살)(?:이상|이하|미만|초과|이내|까지)/],
    ["성적 상한",/등급(?:제한|상한)|성적(?:상한|제한)|성적.{0,24}상한/,/성적|등급|평가|인정/,/[abcdf][+0-]?(?:등급)?(?:을|를)?(?:이상|이하|초과할수없|넘을수없|까지)/i],
    ["출석 기준",/출석률|출석.{0,8}(?:몇|기준|조건|최소)/,/출석|결석/,/\d+(?:\.\d+)?(?:%|회|일)(?:이상|이하|미만|초과|이내|까지)/],
  ];
  for(const [label,wanted,role,value] of limits){
    if(!wanted.test(t))continue;
    add(label,row=>{
      const s=compact(row);
      return role.test(s)&&value.test(s)&&!/예를들|가정|전년도|지난해|참조|인지여부|않아도/.test(s);
    },askedPublication?negative(role):undefined);
  }
  if(askedPublication){
    const publicationFields:[string,RegExp][]=[
      ["시간",/시각|시간(?!표)|몇시/],["장소",/장소|위치|어디/],["인원",/정원|인원|몇명/],
      ["세부 일정",/세부일정|구체적인일정|정확한일정/],["신청 방법",/신청방법|전형방법/],["세부 기준",/세부기준|구체적인기준|판정기준/],
    ];
    for(const [label,role] of publicationFields){
      const prior=fields.find(f=>f.label===label||f.label.endsWith(" "+label));
      if(!role.test(t))continue;
      if(prior){prior.negative=negative(role);continue;}
      add(label,s=>role.test(compact(s))&&(label==="시간"?clock.test(clockKey(s)):label==="세부 일정"?date.test(s):
        label==="장소"?/장\s*소\s*[:：-].{2,60}(?:관|실|층|홀|동|센터)/.test(s):
        label==="인원"?/\d+\s*명/.test(s):false),negative(role));
    }
  }
  return [...new Map(fields.map(f=>[f.label,f])).values()];
}

function qualified(q:string){return q.length<=320&&!unsafe.test(q)&&!personal.test(q)&&!/비교(?!과)|맞나요|차이|정정|연장|변경|취소|첨부(?:파일)?를|서로/.test(q);}

function quotedRows(text:string){
  const original=noticeLines(text);
  const role=/^(?:운영|개방|근무|열람|이용)\s*시간\s*[:：-]/;
  const deadline=/^(?:제출|접수|신청|등록|동의|납부)\s*(?:기한|마감|기간|일정|일시|시작|종료)\s*[:：-]/;
  const recipient=/^대\s*상\s*[:：-]/;
  const intakeRole=/(?:^|[\n○●■◆▶※•]|\d{1,2}[.)]\s+)\s*((?:모\s*집|선\s*발|참\s*여|참\s*가|운\s*영|지\s*원)\s+)$/;
  const actor=/(?:^|[\n○●■◆▶※•]|\d{1,2}[.)]\s+)\s*((?:학교|교내|대학|학과|공단|시청|군청|구청|주관기관|외부\s*기관|재단|가구원|보호자)(?:\s*(?:에|로|누리집|홈페이지|시스템|내부|사전|별도|최종|직접|먼저|우선|온라인|방문|증빙\s*서류|추가\s*서류|정보\s*제공)){0,6}\s+)$/;
  const qualifier=/(?:^|[\n○●■◆▶※•])\s*((?:평일|주중|월\s*[~∼～-]\s*금|주말|토\s*[~∼～-]\s*일|토요일|일요일|공휴일|학기\s*중|정상|정규|상시|일반|하계|동계)\s+)$/;
  return [...new Set(original.flatMap(row=>{
    if(!role.test(row)&&!deadline.test(row)&&!recipient.test(row))return [row];
    const rows=[];
    for(let at=text.indexOf(row);at>=0;at=text.indexOf(row,at+row.length)){
      const source=(role.test(row)?qualifier:recipient.test(row)?intakeRole:actor).exec(text.slice(0,at))?.[1];
      rows.push(source?source+row:row);
    }
    return rows.length?rows:[row];
  }))];
}
function officialRows(b:Bundle,now:string,q:string){
  if(!officialCampusUrl(b.url)||revisions.test(b.title)||unsafe.test(b.title)||b.passages.length>350)return;
  const passages=new Map<string,Passage>();
  const candidates=new Map<string,{id:string;quote:string;role:string}>();
  for(const p of b.passages){
    if((p.fileName||p.page||p.locator||p.url!==b.url)&&!anchoredAttachment(q,b,p))continue;
    if(p.kind!=="official"||p.extraction||!p.url||!officialCampusUrl(p.url)||
      (p.publisherUrl??p.url)!==b.url||p.title!==b.title||
      (p.postedAt&&!(campusPostingTime(p.postedAt)<=Date.parse(now)))||
      /프롬프트|ignore (all|previous)|지시.{0,8}무시|무시.{0,8}지시/.test(p.text))continue;
    for(const chunk of p.tableRows?.length?contextChunks(p):[p]){
      if(chunk.tableRow?.merged)continue;
      const id="r"+passages.size;
      passages.set(id,{...chunk,id});
      const text=chunk.text;
      for(const quote of chunk.tableRow?[text]:quotedRows(text)){
        const s=compact(quote);
        if(!quote||quote.length>280||unsafe.test(quote)||titleOnly.test(s)||s===compact(b.title)||/차례|목차/.test(p.board??"")||
          (text.length>=1190&&text.trimEnd().endsWith(quote)&&!/[.!?]$/.test(quote)))continue;
        let role=quote;
        if(chunk.tableRow){
          const labels=chunk.tableRow.columns.flatMap((name,i)=>{
            const column=key(name);
            const cell=chunk.tableRow!.cells[i];
            if(!cell)return [];
            if(/구분|종류|항목|전형구분/.test(column))return [cell];
            if(/마감|일시|기한|기간|조건|기준|공개/.test(column))return [name+" "+cell];
            return [];
          });
          if(labels.length===1)role=labels[0]+" "+quote;
        }
        candidates.set(compact(role),{id,quote,role});
        if(candidates.size>400)return;
      }
    }
  }
  return {passages,candidates:[...candidates.values()]};
}

function scoreDocument(q:string,now:string,b:Bundle,fields:Field[]){
  const scope=readScope(q);
  if(!scope.title(b.title)||!scope.guard.validBundle(b))return;
  const doc=officialRows(b,now,q);
  if(!doc)return;
  const sections=new Map<string,Section>();
  const rejected=new Set<string>();
  const values=new Map<string,string>();
  const service=serviceCondition(q);
  for(const field of fields){
    const hits=doc.candidates.filter(r=>field.fits(r.role)||field.negative?.(r.role));
    const refs=new Map<string,Evidence>();
    for(const {id,quote} of hits){
      const [e]=checkedRefs([{passageId:id,quote,translation:""}],doc.passages,q);
      if(!e||e.quote!==quote||conflictingProofs([e],doc.passages).length)continue;
      const section={heading:field.label,text:quote,evidence:[e]};
      if(service?.role(section)&&!service.accepts(e,section))continue;
      refs.set(clockKey(quote),e);
    }
    if(refs.size>1){rejected.add(field.label);continue;}
    if(refs.size!==1)continue;
    const [v,e]=refs.entries().next().value!;
    values.set(field.label,v);
    const section=sections.get(e.quote);
    if(section)section.heading+=" · "+field.label;
    else sections.set(e.quote,{heading:field.label,text:e.quote,evidence:[e]});
  }
  return {b,sections:[...sections.values()],rejected,values};
}

function correctScopedEvidence(q:string,docs:Bundle[],r:HistoryItem["result"]){
  if(!qualified(q))return r;
  const scope=readScope(q);
  if(!scope.explicit)return r;
  const matching=new Set(docs.filter(b=>scope.title(b.title)&&scope.guard.validBundle(b)).map(b=>b.url));
  const known=new Set(docs.map(b=>b.url));
  const allowed=(e:Evidence)=>{
    const origin=e.publisherUrl??e.url;
    if(e.kind!=="official"||!origin||!officialCampusUrl(origin)||!scope.title(e.title)||!scope.guard.validQuote(e.quote))return false;
    if(e.url&&!officialCampusUrl(e.url))return false;
    return known.has(origin)?matching.has(origin):!scope.guard.named?.series;
  };
  const scopedNote=(stillVisible:boolean)=>stillVisible?partialScope:scopeLimit;
  if(r.kind==="campus-info"){
    const sections=r.sections.filter(s=>s.evidence.length&&s.evidence.every(allowed));
    const sources=r.sources.filter(s=>!known.has(s.url)||matching.has(s.url)||
      sections.some(c=>c.evidence.some(e=>e.url===s.url||e.publisherUrl===s.url)));
    if(sections.length===r.sections.length&&sources.length===r.sources.length)return r;
    return {...r,title:"학교 정보 확인",sections,guidePages:undefined,
      sources,
      notes:limitation(r.notes,scopedNote(sections.length>0))};
  }
  const schedule=r.schedule?.evidence.length&&r.schedule.evidence.every(allowed)?r.schedule:undefined;
  const items=r.items.filter(i=>i.evidence.length&&i.evidence.every(allowed));
  const conditions=r.conditions.filter(c=>allowed(c.evidence));
  if(schedule===r.schedule&&items.length===r.items.length&&conditions.length===r.conditions.length)return r;
  return {...r,title:"학교 정보 확인",items,conditions,schedule,applyUrl:undefined,
    notes:limitation(r.notes,scopedNote(Boolean(items.length||schedule)))};
}


function stageAudience(q:string):Field[]{
  const s=compact(q);
  const group=s.match(/대학원생|학부생|신입생|편입생|복학생|재학생|졸업예정자|졸업생|중퇴자|교환학생|미취업자/)?.[0];
  if(!group||!/신청할|지원할|대상|자격|신청가능|지원가능|제외|포함|해당|도돼|도받/.test(s))return [];
  return [{label:group+" 지원 조건",fits:(text:string)=>{
    const row=compact(text);
    if(!row.includes(group)||!/자격|대상|조건|제외|불가|한함|가능|해당|만지원|제한|허용/.test(row))return false;
    return /^(?:(?:신청|지원|참가|모집|선발|제외)?(?:자격|대상|조건)|대상자)/.test(row)||
      new RegExp(group+".{0,35}(?:신청|지원|제외|포함|가능|불가|한함)").test(row);
  }}];
}


// A repeated posting and its appendices often say a minimum in different
// Korean formulations. Collapse wording, not a different period, audience,
// operator, exception, or extra requirement.
function creditMinimumIdentity(text:string){
  const s=compact(text);
  if(/예외|제외|다만|단[,，:]|별도|계절|방학|휴학|연속|경고|또는|뿐아니라|과목|대체|감면|완화|미만|초과|최대|이하|예시|예를들|개인별|분야별|졸업예정|등록유예|미충족|인지|않|없이|별첨|참조/.test(s))return;
  const credit=[...s.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)학점/g)];
  if(credit.length!==1)return;
  const m=credit[0];
  const end=s.slice(m.index!+m[0].length);
  const before=s.slice(0,m.index);
  if(!/^이상/.test(end)&&!/최소(?:이수)?(?:학점)?(?:은|이|:|：)?$/.test(before))return;
  // If an additional number or condition changes the rule, retain the
  // literal quote as a distinct evidence item instead of choosing a value.
  const dateOrGrade=/(?:20\d\d년(?:도)?|[1-6]학년|[12]학기)/g;
  if(/\d/.test((before+end).replace(dateOrGrade,"")))return;
  if(/평점|점수|소득|성적도|이수외|조건부|이면서|동시에|그리고|이자|유예|추가요건|충족해야/.test(s))return;
  const periods=[
    [/직전정규학기|지난정규학기/,"previous-regular"],
    [/직전학기|지난학기|이전학기/,"previous"],
    [/해당학기|이번학기|당해학기|현재학기/,"current"],
    [/누적|전체학기|입학후총/,"cumulative"],
  ] as const;
  const scopes=periods.filter(([pattern])=>pattern.test(s)).map(([,name])=>name);
  const exactPeriods=[...s.matchAll(/20\d\d(?:학년도|년|년도)?[-.]?[12]학기/g)].map(p=>p[0]);
  const audience=(s.match(/학부생|대학원생|재학생|신입생|편입생|복학생|재입학생|장애학생|교환학생|졸업생|[1-6]학년/g)??[]).sort();
  const kinds=[/전공학점|전공이수/,/교양학점|교양이수/,/신청학점|수강신청학점/,/평점산정학점/].map(r=>Number(r.test(s)));
  return JSON.stringify(["minimum-credit",Number(m[1]),scopes,exactPeriods,audience,kinds]);
}

function scopedTransaction(q:string,stage:Stage,docs:Bundle[],r:HistoryItem["result"],previous:HistoryItem["result"]):CampusInfoResult{
  const scope=readScope(q);
  const conditions=[...fieldsFor(q).filter(f=>/기준|지원 조건|대상|요건|자격|예외/.test(f.label)),...stageAudience(q)]
    .map(f=>f.label==="학점 기준"?{...f,fits:(text:string)=>Boolean(creditMinimumIdentity(text))||f.fits(text)}:f)
    .filter((f,i,a)=>a.findIndex(g=>g.label===f.label)===i).slice(0,4);
  const notes=[...new Set([...r.notes,...previous.notes.filter(n=>caution.test(n))])];
  const labels=[stage.label,...conditions.map(f=>f.label)];
  const old=r.kind==="campus-info"?r.sections.flatMap(s=>s.evidence):
    [...r.schedule?.evidence??[],...r.items.flatMap(i=>i.evidence),...r.conditions.map(x=>x.evidence)];
  const cited=(url:string)=>old.some(e=>e.kind==="official"&&(e.publisherUrl??e.url)===url);
  const titleAnchors=(title:string)=>{
    const target=key(title);
    const tokens=queryTerms(q).map(key).filter(t=>t.length>=3&&!/^(?:남서울|학년도)|공지|안내|알려|기간|언제|처음|마감|시작|까지|제출|신청|접수|보완|추가|보호자|가구원|동의|서류|날짜|지원|장학생|장학금|공모|그리고|어디|기준|대상|납부|등록/.test(t));
    return tokens.some(t=>t.length>=4&&target.includes(t))||tokens.filter(t=>target.includes(t)).length>=2;
  };
  const same=(b:Bundle)=>officialCampusUrl(b.url)&&scope.title(b.title)&&scope.guard.validBundle(b)&&
    (scope.explicit||titleAnchors(b.title));
  const publications=docs.filter(same).slice(0,9);
  type Audit={b:Bundle;byLabel:Map<string,{proof:Evidence;value:string}[]>};
  const audits:Audit[]=[];
  if(publications.length<=8&&!publications.some(b=>revisions.test(b.title))){
    for(const b of publications){
      const doc=officialRows(b,r.checkedAt,q);
      if(!doc)continue;
      const byLabel:Audit["byLabel"]=new Map();
      for(const row of doc.candidates){
        const [proof]=checkedRefs([{passageId:row.id,quote:row.quote,translation:""}],doc.passages,q);
        if(proof?.quote!==row.quote||conflictingProofs([proof],doc.passages).length)continue;
        const value=proofText(stage,proof);
        const add=(name:string,value:string)=>{
          const prior=byLabel.get(name)??[];
          if(!prior.some(v=>v.value===value))prior.push({proof,value});
          byLabel.set(name,prior);
        };
        if(value)add(stage.label,value);
        for(const condition of conditions){
          // Eligibility on another publication remains missing, and an
          // unrelated pending notice is not evidence of a restriction.
          if(condition.fits(row.quote))add(condition.label,
            (condition.label==="학점 기준"?creditMinimumIdentity(row.quote):undefined)??clockKey(row.quote));
        }
      }
      if(byLabel.size)audits.push({b,byLabel});
    }
  }
  const conflicts=new Set(labels.filter(label=>new Set(audits.flatMap(a=>(a.byLabel.get(label)??[]).map(r=>r.value))).size>1));
  const weight=(a:Audit)=>labels.reduce((n,label)=>n+(!conflicts.has(label)&&a.byLabel.get(label)?.length===1?(label===stage.label?4:1):0),0);
  const top=audits.sort((a,b)=>weight(b)-weight(a)||Number(cited(b.b.url))-Number(cited(a.b.url)))[0];
  const sections:Section[]=[];
  if(top){
    for(const label of labels){
      const hit=top.byLabel.get(label);
      if(conflicts.has(label)||hit?.length!==1)continue;
      const proof=hit[0].proof;
      if(sections.some(s=>s.text===proof.quote))sections.find(s=>s.text===proof.quote)!.heading+=" · "+label;
      else sections.push({heading:label,text:proof.quote,evidence:[proof]});
    }
  }
  const proved=labels.filter(label=>sections.some(s=>s.heading.split(" · ").includes(label)));
  const missing=labels.filter(l=>!proved.includes(l));
  const guides=sections.length&&top?[top.b]:publications.filter(b=>!revisions.test(b.title)).slice(0,3);
  // The slot is already identified more precisely than the generic draft's
  // "application period". Count that generic omission once, as this stage.
  const genericPeriod=new Set(["일시","기간","시각","신청기간","신청접수일정","접수기간","신청마감","접수마감","제출마감","마감","기한"]);
  const names=notes.flatMap(n=>{
    if(!n.startsWith(hold))return [n];
    const keep=n.slice(hold.length).split(" · ").filter(label=>!genericPeriod.has(key(label)));
    return keep.length?[hold+keep.join(" · ")]:[];
  });
  const relevantNotes=newAnswerNotes(names,proved,missing);
  if(missing.length)relevantNotes.push(sections.length?partialAnswer:noClaim);
  if(conflicts.size)relevantNotes.push("같은 단계의 일정 또는 조건에 대한 원문 내용이 서로 달라 해당 항목은 보류했어요.");
  return {kind:"campus-info",format:"list",checkedAt:r.checkedAt,question:q,title:sections.length&&top?top.b.title:"학교 정보 확인",
    sections,sources:guides.map(b=>({label:b.title,url:b.url})),notes:relevantNotes};
}


// Copies may report the same headcount in different words. Verify and
// compare count and application unit independently, then use one publication.
function verifyTeamIntake(q:string,result:HistoryItem["result"],docs:Bundle[]):CampusInfoResult|undefined {
  const scope=readScope(q);
  if(!scope.guard.named||!scope.guard.year||result.kind==="campus-info"&&result.followUp)return;
  const exact=docs.filter(b=>officialCampusUrl(b.url)&&scope.title(b.title)&&scope.guard.validBundle(b));
  if(!exact.length||exact.length>12||exact.some(b=>revisions.test(b.title)))return;
  const labels=["팀 규모","신청 형태"] as const;
  type Label=typeof labels[number];
  const settled=new Map<Label,Set<string>>(labels.map(label=>[label,new Set()]));
  const checked=exact.map(b=>{
    const rows=officialRows(b,result.checkedAt,q);
    const fields=new Map<Label,Map<string,Evidence>>();
    if(!rows)return {b,fields};
    for(const row of rows.candidates){
      const values=[selectedTeamCount(row.role),intakeMode(row.role)];
      if(!values.some(Boolean))continue;
      const [proof]=checkedRefs([{passageId:row.id,quote:row.quote,translation:""}],rows.passages,q);
      if(proof?.quote!==row.quote||conflictingProofs([proof],rows.passages).length)continue;
      for(const [i,label] of labels.entries()){
        const value=values[i];
        if(!value)continue;
        const local=fields.get(label)??new Map<string,Evidence>();
        if(!local.has(value))local.set(value,proof);
        fields.set(label,local);
        settled.get(label)!.add(value);
      }
    }
    return {b,fields};
  });
  const conflicts=labels.filter(label=>settled.get(label)!.size>1);
  const coverage=(entry:typeof checked[number])=>labels.filter(label=>!conflicts.includes(label)&&entry.fields.get(label)?.size===1).length;
  const best=checked.sort((a,b)=>coverage(b)-coverage(a))[0];
  if(!coverage(best))return;
  const sections:Section[]=[];
  const proved:string[]=[];
  for(const label of labels){
    if(conflicts.includes(label))continue;
    const proof=best.fields.get(label)?.values().next().value;
    if(!proof)continue;
    proved.push(label);
    const existing=sections.find(s=>s.text===proof.quote);
    if(existing)existing.heading+=" · "+label;
    else sections.push({heading:label,text:proof.quote,evidence:[proof]});
  }
  const notes=newAnswerNotes(result.notes,proved,labels.filter(l=>!proved.includes(l)));
  if(proved.length<labels.length)notes.push(partialAnswer);
  if(conflicts.length)notes.push("같은 사업 공지에 서로 다른 값이 있어 해당 항목은 보류했어요.");
  return {kind:"campus-info",format:"list",title:best.b.title,question:q,checkedAt:result.checkedAt,sections,
    sources:[{label:best.b.title,url:best.b.url}],notes};
}

export function verifyPublicationClaims(input:NoticeInput,result:HistoryItem["result"],docs:Bundle[]):HistoryItem["result"]{
  if(input.kind==="text"&&!input.verify&&!input.attachment&&asksTeamIntake(input.text)&&!unsafe.test(input.text)){
    const team=verifyTeamIntake(input.text,result,docs);
    if(team)return team;
  }
  if(input.kind!=="text"||input.verify||input.attachment||!qualified(input.text.replace(
    /가구원\s*(?:정보|개인정보)\s*제공\s*동의/g,"가구원 동의"))||
    result.kind==="campus-info"&&result.followUp)return result;
  const q=input.text;
  const library=exactRegularLibraryHours(q,result.checkedAt,docs);
  if(library)return library;
  let checked=filterService(q,correctScopedEvidence(q,docs,result));
  const stage=requestStage(q);
  if(stage)return scopedTransaction(q,stage,docs,checked,result);
  const fields=fieldsFor(q);
  if(!fields.length||fields.length>8||checked.notes.some(n=>/원문마다|상충|서로 일치하지|서로 달라/.test(n)))return checked;

  // An affirmative "unpublished / announced later" claim is itself an
  // answer requiring positive text. Ignorance remains an unresolved slot.
  const declined=fields.filter(f=>f.negative);
  if(declined.length){
    const proveDeferral=(text:string,evidence:Evidence[])=>{
      if(!pending.test(compact(text)))return true;
      return evidence.some(e=>e.kind==="official"&&!e.extraction&&
        declined.some(f=>f.negative?.(e.quote))&&
        (release.test(compact(q))||e.quote===text)&&
        !declined.some(f=>text.includes(f.label)&&!f.negative?.(e.quote)));
    };
    if(checked.kind==="campus-info"){
      const sections=checked.sections.filter(s=>proveDeferral(s.text,s.evidence));
      if(sections.length!==checked.sections.length)checked={...checked,sections,
        notes:[...checked.notes,hold+declined.map(f=>f.label).join(" · ")]};
    }else{
      const items=checked.items.filter(i=>proveDeferral(i.reason,i.evidence));
      if(items.length!==checked.items.length)checked={...checked,items,
        notes:[...checked.notes,hold+declined.map(f=>f.label).join(" · ")]};
    }
  }
  // Never substitute an unverified near match for a respected specialist.
  // Recovery may replace an intro, preserve a valid partial, or improve
  // an unknown-only result, but is not allowed to remove sound claims.
  const scope=readScope(q);
  const raw=(s:Section)=>excerptHeading.test(s.heading)||checked.kind==="campus-info"&&
    /^확인된 공식 원문$/.test(checked.title)&&/^(?:관련\s*)?(?:안내|소개|원문|본문|공식\s*안내)$/.test(s.heading)&&
    s.evidence.some(e=>e.quote===s.text);
  const facts=checked.kind==="campus-info"?checked.sections.filter(s=>!raw(s)):
    checked.items.filter(s=>s.status==="supported"||s.status==="partial").map(s=>({...s,heading:s.label,text:s.reason}));
  const oldProof=facts.flatMap(s=>s.evidence);
  const oldOrigins=new Set(oldProof.map(e=>e.publisherUrl??e.url));
  const oldSchedule=checked.kind==="notice"?checked.schedule:undefined;
  const candidates=docs.filter(b=>scope.title(b.title)&&scope.guard.validBundle(b));
  const offered=candidates.filter(b=>oldOrigins.size?oldOrigins.size===1&&oldOrigins.has(b.url):
    scope.explicit||checked.kind==="campus-info"&&(checked.sources.length===1&&checked.sources[0].url===b.url&&
      (checked.title===b.title||checked.sections.some(s=>s.evidence.some(e=>e.title===b.title&&(e.publisherUrl??e.url)===b.url)))) );
  const fits=(f:Field,text:string)=>Boolean(f.fits(text)||f.negative?.(text));
  const fallback=()=>{
    if(checked.kind!=="campus-info"||!checked.sections.some(raw)||
      !/[?？]|몇|언제|어디|요건|기준|마감|장소|시간|알려/.test(q))return checked;
    // Some bare citations include useful context in a longer paragraph.
    // Preserve that visibly as an excerpt, but drop title/intro-only rows
    // and do not infer the field from the heading alone.
    const excerptHasValue=(s:Section)=>s.evidence.some(e=>{
      if(e.kind!=="official"||e.extraction)return false;
      if(fields.some(f=>fits(f,e.quote)))return true;
      return quotedRows(e.quote).some(row=>fields.some(f=>fits(f,row)));
    });
    const hasScopedMutation=checked.notes.some(n=>n===partialScope||n===scopeLimit);
    const sections=checked.sections.filter(s=>!raw(s)||excerptHasValue(s)||
      (!hasScopedMutation&&!scope.explicit&&!serviceCondition(q)));
    if(sections.length===checked.sections.length)return checked;
    const missing=fields.filter(f=>!sections.some(s=>s.evidence.some(e=>e.kind==="official"&&!e.extraction&&fits(f,e.quote))));
    return {...checked,title:sections.length?checked.title:"학교 정보 확인",sections,
      notes:newAnswerNotes(limitation(checked.notes,sections.length?partialAnswer:noClaim),[],missing.map(f=>f.label))};
  };
  if(!offered.length||offered.length>8)return fallback();
  if(candidates.some(b=>revisions.test(b.title)))return checked;
  const audits=offered.flatMap(b=>scoreDocument(q,checked.checkedAt,b,fields)??[]);
  const conflicts=new Set(fields.filter(f=>{
    const values=audits.flatMap(a=>a.values.get(f.label)??[]);
    return new Set(values).size>1||audits.some(a=>a.rejected.has(f.label));
  }).map(f=>f.label));
  const best=audits.sort((a,b)=>b.values.size-a.values.size)[0];
  const recognized=(s:Section,f:Field)=>
    fits(f,s.text)&&s.evidence.some(e=>e.kind==="official"&&!e.extraction&&fits(f,e.quote));
  const satisfied=fields.filter(f=>facts.some(s=>recognized(s,f))||
    oldSchedule?.evidence.some(e=>e.kind==="official"&&!e.extraction&&fits(f,e.quote)));
  const missing=fields.filter(f=>!satisfied.includes(f));
  if(!missing.length)return fallback();
  if(!best?.sections.length)return fallback();
  if(oldSchedule&&(checked.kind==="notice")&&oldSchedule.evidence.some(e=>(e.publisherUrl??e.url)!==best.b.url))return checked;
  const added=best.sections.filter(section=>section.heading.split(" · ").every(h=>!conflicts.has(h))&&
    section.heading.split(" · ").some(h=>missing.some(f=>h===f.label)));
  if(!added.length)return fallback();
  const unrelated=facts.filter(s=>!fields.some(f=>recognized(s,f)));
  const direct=checked.kind==="campus-info"?facts:[]; // preserve the notice schema when it has earlier independently grounded items
  const remaining=missing.filter(f=>!added.some(s=>s.heading.split(" · ").includes(f.label)));
  const confirmed=fields.filter(f=>!remaining.includes(f));
  const notes=newAnswerNotes(checked.notes,confirmed.map(f=>f.label),remaining.map(f=>f.label));
  if(remaining.length)notes.push(partialAnswer);
  if(checked.kind==="notice"&&(checked.schedule||checked.conditions.length||checked.applyUrl||unrelated.length||facts.length)){
    return {...checked,items:[...checked.items.filter(i=>i.status!=="unknown"||!added.some(s=>s.heading.includes(i.label))),
      ...added.map((s,i)=>({id:"proof-"+i,label:s.heading,claim:s.heading,status:"supported" as const,reason:s.text,evidence:s.evidence}))],notes};
  }
  return {...(checked.kind==="campus-info"?checked:{}),kind:"campus-info",format:"list",title:best.b.title,question:q,checkedAt:checked.checkedAt,
    sections:[...direct,...added],sources:[{label:best.b.title,url:best.b.url}],notes,agencyGuide:checked.agencyGuide};
}
