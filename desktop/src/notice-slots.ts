import {intentOf, planned} from "./turn-plan.ts";
import type { Bundle, Passage } from "./documents.ts";
import type { CampusInfoResult } from "./contracts.ts";
import { checkedRefs, conflictingProofs } from "./answer-review.ts";
import { headerConflict } from "./application-brief.ts";
import { noticeScopeGuard, sameNamedInstitution } from "./notice-scope.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { contextChunks } from "./context-chunks.ts";

// Comparison keys only. Never rewrite what the source actually said.
const compact=(s:string)=>s.normalize("NFKC").toLowerCase()
  .replace(/(\d)\s+(?=\d{1,2}(?:시(?!간)|:\s*\d\d))/g,"$1·").replace(/\s+/g,"");
const key=(s:string)=>compact(s).replace(/[^\p{L}\p{N}]/gu,"");
const date=/(?<!\d)(?:20\d\d)?(?:0?[1-9]|1[0-2])(?:월|[./-])(?:0?[1-9]|[12]\d|3[01])(?!\d)/;
const clock=/(?<!\d)(오전|오후)?(2[0-4]|[01]?\d)(?::([0-5]\d)(?!\d)|시(?!간)(?:([0-5]?\d)분)?)/g;
const span=/[~∼～〜–—]|부터/;
const refund=/환불|환급|반환|돌려(?:받|주|달)/;
const pending=/(?:추후|별도|향후|차후).{0,12}(?:공지|안내|통보|발표)|미정|미확정|아직정해지지않/;
const unsafe=/https?:|@|0\d{1,2}[-.) ]?\d{3,4}[-. ]?\d{4}|\d{6}[- ]?[1-4]\d{6}|프롬프트|지시.{0,8}무시|무시.{0,8}지시|ignore (all|previous)|비밀번호|주민번호|계좌번호|학번|명단|개인정보|로그인정보|본인인증/i;
const amendment=/변경|연장|정정|취소|폐지|재공고|수정\s*(?:안내|공고)|선발\s*결과|합격자\s*명단/;
const prefix="공식 원문으로 확인하지 못한 항목이 있어요. ";

export function clockKey(text:string){
  return compact(text).replace(clock,(all,half,h,m,k)=>{
    if((half&&(+h>12||!+h))||(+h===24&&Number(m??k??0)))return all;
    const hour=half?(+h%12)+(half==="오후"?12:0):+h;
    return String(hour).padStart(2,"0")+":"+String(+(m??k??0)).padStart(2,"0");
  });
}

function clockCount(s:string){
  return (clockKey(s).match(/(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)|(?<!\d)24:00(?!\d)/g)??[]).length;
}
function clockSpan(s:string){
  const times=clockKey(s).split(/[~∼～〜–—-]|부터/);
  return times.some((left,i)=>i>0&&clockCount(left)===1&&clockCount(times[i-1])===1)&&clockCount(s)===2;
}
function dateSpan(s:string){
  const halves=s.split(span);
  return halves.some((s,i)=>i>0&&date.test(halves[i-1])&&(date.test(s)||/^\d{1,2}(?:일|[.])/.test(s)));
}
function applicationRow(s:string) {
  return /^(?:(?:온라인|인터넷|방문|포[털탈]|수강|참가|참여|사전|원서|지원서|추가|학생|신규|학생포[털탈]){0,3})(?:신청|접수|모집)(?:기간|일정|일자|마감|기한|시작|일시|일|[:：-])/.test(s)&&!refund.test(s);
}

export type Slot={name:string; test:(text:string)=>boolean};
export const identifiableSlots=planned(deriveIdentifiableSlots);
function deriveIdentifiableSlots(question:string):Slot[]{
  const q=key(question);
  const parts:Slot[]=[];
  const add=(name:string,asked:boolean,accept:(s:string)=>boolean)=>{
    if(asked)parts.push({name,test:text=>accept(compact(text))});
  };
  const clockAsked=/몇시(?!간)|시각|시간대|마감시간|시작시간|종료시간|날짜와시간/.test(q);
  const both=/몇시부터몇시|시작.{0,10}(?:종료|마감|끝)|시간대|매회.{0,6}시간/.test(q);
  const datesAsked=/며칠|날짜|일자|어느날|몇월|개최일|일시|언제(?:몇시|개최|열렸)|언제부터언제까지/.test(q);
  const cutoff=/마감|언제까지|며칠까지|몇시까지|기한/.test(q);
  const repayment=refund.test(q)&&/기한|신청|마감|까지|언제/.test(q);
  const apply=/(?:신청|접수|모집)(?:은|는|을|이|가)?(?:기간|일정|일시|마감|기한|시작|언제|몇월|며칠|날짜)/.test(q)&&
    (!repayment||/(?:신청|접수|모집)(?:기간|마감|기한).{0,40}(?:환불|환급|반환|돌려)/.test(q));
  const submit=/(?:서류)?제출(?:마감|기한|기간|일시|일자)/.test(q);
  const intent=intentOf(question);
  const place=intent.venue;
  const regular=/정상(?:운영|근무|개방)|정상적으로(?:운영|근무)|원상복귀/.test(q);
  const event=intent.eventTime||/개최일|행사일|언제개최|언제열렸|어느날|며칠에했|언제진행|진행일|일시|진행날짜/.test(q);
  const weekday=/(?:무슨|어느|몇)요일/.test(q);
  const month=Number(q.match(/(?<!\d)(0?[1-9]|1[0-2])월/)?.[1]);
  const matchesMonth=(s:string)=>{
    if(!month)return true;
    const found=[...s.matchAll(/(?<!\d)(0?[1-9]|1[0-2])(?:월|[./-](?=\d{1,2}(?!\d)))/g)];
    return !found.length||found.some(m=>+m[1]===month);
  };
  const times=(s:string)=>!clockAsked||(both?clockSpan(s):clockCount(s)>0);
  const ending=(s:string)=>!cutoff||/마감|까지|기한/.test(s)||dateSpan(s);
  const location=/^(?:(?:대회|행사|특강|강의|수업|교육|운영|진행|개최|실시|실습|집결|공사|교육진행|활동|모임|시험|면접|집합)?(?:장소|위치|강의실))[:：–-]?.{2,}/;
  add("신청·접수 일정",apply,s=>applicationRow(s)&&date.test(s)&&ending(s)&&times(s)&&
    (!/언제부터언제까지|시작.{0,8}마감/.test(q)||dateSpan(s)));
  add("서류 제출 마감",submit,s=>/^(?:방문)?(?:서류)?제출(?:기간|일정|마감|기한|일시|일자)/.test(s)&&date.test(s)&&ending(s));
  add("반환·환불 신청 기한",repayment,s=>/(?:환불|환급|반환)(?:신청|요청|접수|기한|마감|기간)/.test(s)&&
    date.test(s)&&/까지|기한|마감/.test(s)&&times(s)&&!/(?:납부|수강신청)기간/.test(s));
  add("지원 대상 기간",/발생.{0,8}(?:이자|지원|비용)|(?:이자|지원).{0,16}(?:발생|해당기간)|지원(?:대상)?기간|지원범위/.test(q),
    s=>!applicationRow(s)&&dateSpan(s)&&/(?:지원|적용)(?:범위|대상기간|기간)|발생.{0,12}(?:이자|비용)|이자발생/.test(s));
  add("인원",intent.participants,s=>/\d+명(?!당|칭)/.test(s)&&
    /^(?:회차별|회차당|선착순|대상|총|모집|선발|참여|참가|교육|운영|인원|정원|지원규모|선정)/.test(s)&&
    !/결원|초과|미달|취소/.test(s)&&(!/회차별|회차마다|회차당/.test(q)||/회차별|회차당|매회|회당|각회차|회차마다/.test(s)));
  add("참가 대상",/누가|누구|지원대상(?!기간)|신청대상|참여대상|모집대상|참가대상|신청자격|지원자격/.test(q),
    s=>/^(?:신청|참여|모집|선발|지원|교육|활동|참가|운영)?(?:대상|자격|인원).{2,}/.test(s)&&
      /학생|학부|대학원|재학|교직원|졸업|청년|학교|재직|시민|거주|주민|과정|학년|교수|수강생|참가자|누구나/.test(s)&&!/참고|참조|붙임/.test(s));
  add("장소",place,s=>location.test(s)&&!pending.test(s)&&!/참조|참고|추후|찾아오는|문의/.test(s)&&
    (!/어느홀/.test(q)||/홀/.test(s))&&(!/몇호실/.test(q)||/\d+호/.test(s))&&
    /[가-힣a-z]{1,}관|[가-힣a-z]+홀|강당|[가-힣a-z]+실|센터|창구|호실|\d+(?:동|층|호)|교내|온라인|비대면|zoom|캠퍼스|공원|광장|체육관|강의동|대학|도서관|운동장|주소|건물|강의장/.test(s));
  add("운영 횟수",/몇회(?!차)|몇번|몇차례|횟수/.test(q),
    s=>/(?:총|전체|모두|횟수|회수)[:：-]?\d+(?:회(?!차)|번|차례)/.test(s)&&!/제한|가능횟수|허용|결석|지각/.test(s));
  add("제출처",intent.destination&&/제출|접수처|내야|보내/.test(q),s=>
    /^(?:서류|신청서|방문)?(?:제출처|접수처|접수장소|제출장소|제출방법)[:：-]?.{2,}/.test(s)&&
    /행정실|사무실|센터|팀|호실|포털|포탈|이메일|메일|방문|온라인|\d+호/.test(s)&&!pending.test(s));
  const askSchedule=!apply&&!repayment&&!submit&&(event||weekday||both||clockAsked||/운영시간|근무시간|이용시간|수업시간|개방시간|교육시간|강의시간/.test(q)||
    (place&&/언제|며칠|날짜/.test(q)));
  const timeRange=both||/운영시간|이용시간|근무시간|매회/.test(q);
  const timeHeading=weekday?"요일·시간":event||datesAsked?"행사 일시":"운영 시간";
  add(timeHeading,askSchedule,s=>{
    const repeated=/매주[월화수목금토일](?:요일)?|매월.{0,12}[월화수목금토일]요일/.test(s)&&clockSpan(s);
    if(applicationRow(s)||!repeated&&!/^(?:일시|시간|일자|날짜|개최일|행사일|일정|매주|매월|매회|[월화수목금토일]요일|(?:운영|근무|개방|이용|수업|강의|행사|교육|특강|활동|진행|실시|대회|개최|시험|실습|점검|방중|공사|진행|휴관)(?:시간|일정|일시|일자|기간|시간대)|\d{1,2}(?:월|회차)|20\d\d[.년/-])/.test(s))return false;
    if(/신청기간|접수기간|점심|휴게|마감시간|제출기간/.test(s)||pending.test(s)||!matchesMonth(s))return false;
    if(weekday&&!/[월화수목금토일]요일|매주[월화수목금토일](?:\(|,|·|\/|오전|오후|\d)/.test(s))return false;
    if((datesAsked||event)&&!regular&&!date.test(s))return false;
    if(timeRange&&!clockSpan(s))return false;
    if(/매회|전체운영|총몇회/.test(q)&&/\d+회차(?:[(:：_]|일시|시간)/.test(s))return false;
    return (date.test(s)||clockCount(s)>0)&&times(s);
  });
  if(/공휴일|법정휴일/.test(q)&&askSchedule){
    add("공휴일 운영 여부",true,s=>/공휴일|법정휴일/.test(s)&&/휴관|휴무|운영안함|운영하지않|운영중단|정상운영|미운영|운영제외/.test(s));
    if(/[월화수목금토일]요일/.test(q))add("정규 운영 요일",true,s=>/운영|개방/.test(s)&&
      /[월화수목금토일](?:요일)?[~∼～,·-][월화수목금토일]|평일|주중/.test(s)&&!/공휴일|휴무|제외/.test(s));
  }
  add("운영 기간",!askSchedule&&!apply&&!repayment&&!submit&&/운영기간|공사기간|중단기간|휴관기간|활동기간|언제부터언제까지/.test(q),
    s=>/^(?:행사|공사|운영|중단|점검|실시|활동|휴관|적용|개방|진행)?(?:기간|일정|일시)/.test(s)&&dateSpan(s));
  add("이용 가능 여부",/이용가능|사용가능|이용할수|이용할수없/.test(q),
    s=>/(?:이용|사용|운행|운영)(?:이|은|을)?(?:가능|중지|중단|불가|금지|제한|할수없)/.test(s));
  add("정상 운영 복귀",regular,s=>/정상(?:운영|근무|개방)|(?:시간|운영|근무)원상복귀|운영재개/.test(s)&&
    (/개강(?:일|시|날|부터|하는날)|학기시작/.test(s)||date.test(s)));
  add("출석",/출석/.test(q),s=>/출석(?:인정|처리|필수|의무|해야|하지)|정상(?:적으로)?출석/.test(s)&&
    (!/일반(?:수강생|학생)/.test(q)||/일반(?:수강생|학생)/.test(s)));
  add("거주 요건",/거주(?:요건|조건|자격|기간)|몇년.{0,4}거주|거주.{0,5}몇년/.test(q),
    s=>/(?:거주|주민등록|전입)/.test(s)&&/\d+(?:년|개월|일)(?:이상|이하|이내|간|계속|연속)/.test(s));
  const returnTerm=/복학/.test(q)&&/휴학생|몇학기|어느학기/.test(q);
  const term=q.match(/(?<!\d)([12])학기(?:등록)?휴학생/)?.[1];
  add("휴학생 지원 조건",/휴학생/.test(q)&&/지원|신청|자격|가능|대상|제외|참가/.test(q),s=>{
    const before=s.split("휴학생")[0];
    if(!s.includes("휴학생")||(term&&!new RegExp(term+"학기[^,;]{0,12}$").test(before)))return false;
    if(returnTerm&&!/(?:[12]학기.{0,10}복학(?:할|예정)|복학예정.{0,8}[12]학기)/.test(s))return false;
    return /(?:^|※|•)(?:제외(?:대상)?|지원불가|대상제외|신청제한)[:：-]|휴학생.{0,60}(?:신청|지원|제외|불가|가능|대상|한함|허용|제한)/.test(s);
  });
  add("팀 규모",/몇팀|선발팀수|몇개팀|모집팀수/.test(q),s=>/\d+(?:개)?팀(?!당|별)/.test(s)&&
    /선발|모집|선정|규모|선착순|총|지원대상/.test(s)&&!/시상|상금|우수팀/.test(s));
  add("신청 형태",/팀단위|개인신청|개별신청|개인단위|신청단위|신청형태/.test(q),
    s=>/(?:개인|개별|팀별|팀단위|팀마다|개인단위)(?:로|만)?(?:신청|접수|지원)|(?:신청|접수|지원)(?:방식|단위|형태|방법)[:：-].{0,20}(?:팀|개인|개별)/.test(s));
  add("참가 비용",/참가비|수강료|참여비|신청비|등록비/.test(q)&&!repayment,
    s=>/^(?:참가비|수강료|참여비|신청비|등록비)/.test(s)&&/\d+(?:만|천)?원|무료|무상/.test(s));
  add("준비물",/준비물|지참물/.test(q),s=>/^(?:준비물|지참물)[:：-].{2,}/.test(s)&&!/참고|참조|붙임/.test(s));
  add("마일리지",/마일리지|포인트/.test(q),s=>/마일리지|포인트/.test(s)&&/\d+(?:점|포인트)/.test(s));
  return parts;
}

// Flat HTML often has no line breaks. Split at explicit, role-bearing boundaries.
// Keep a trailing condition (including a negation) in the same source slice.
export function noticeLines(text:string){
  const boundaries=/(?:^|\s+)(?:[○●■□◆▶※•*￭▪◦✅①-⑳]+|[가-하]\.(?=\s)|\d{1,2}\)(?=\s*[가-힣])|\d{1,2}\.(?=\s*[가-힣]{2})|[\u{1F300}-\u{1FAFF}])\s*|\n+|\s+(?=(?:(?:운영|근무|교육|수업|강의|개최|참여|제출|접수|모집|신청|행사|공사|선발|지원|활동|대회|사용|이용|점심|개방)\s*(?:시\s*간|기\s*간|장\s*소|방\s*법|대\s*상|일\s*시|인\s*원|마\s*감)|대\s*상|장\s*소|일\s*시|문\s*의|위\s*치|참가비|준비물)\s*[-:：])|\s+-\s+(?=[가-힣]{2,})/gu;
  const lines:string[]=[];
  let from=0;
  const save=(end:number)=>{
    const s=text.slice(from,end).trim();
    if(s)lines.push(s);
  };
  for(const m of text.matchAll(boundaries)){
    const before=text.slice(from,m.index).trimEnd(),after=text.slice(m.index+m[0].length);
    // Keep an explicitly qualified deadline with its role; the same
    // flattened notice can contain two distinct submission stages.
    if(!m[0].trim()&&/^\s*(?:제출|접수|신청|등록)\s*(?:마감|기한|기간|일시|방법)/.test(after)&&
      /^(?:(?:교내|학교|대학|학과|기관|재단|주관기관|외부기관|공단|시청|군청|구청|서류|신청서)(?:에|로|용|별)?)(?:\s*(?:사전|우선|내부|외부|직접|최종|별도|방문|온라인|우편|[12]차))?\s*$/.test(before))continue;
    const continuation=/^\s*(?:[※•*]\s*)?(?:단[,， ]|다만|제외\s*대상|예외|불가|한정|하지\s*않|아니라)/.test(after);
    if(continuation&&before.length>2)continue;
    if(/^(?:장소|위치|교육장소|행사장소|운영장소|진행장소)/.test(compact(before))&&
       /^\s*(?:상세\s*위치|건물명|호실|층수)\s*[:：-]/.test(after))continue;
    if(!m[0].includes("\n")&&(
      // "교육 장소" belongs together; "일 시 - 6월" is not a bullet.
      (!m[0].trim()&&/(?:모집|참가|참여|제출|운영|교육|강의|신청|지원|수업|접수|선발|행사|공사|활동|제외)$/.test(before))||
      (m[0].includes("-")&&/(?:장소|일시|시간|기간|대상|위치|인원|방법)$/.test(compact(before)))||
      (/\d+\.\s*$/.test(m[0])&&/\d+\.\s*$/.test(before))))continue;
    save(m.index);
    from=m.index+m[0].length;
  }
  save(text.length);
  return lines.filter(s=>s.length>=4&&s.length<=280&&!/[~(→,]$/.test(s));
}

export function anchoredAttachment(q:string,b:Bundle,p:Passage){
  const guard=noticeScopeGuard(q);
  if(p.kind!=="official"||p.extraction||p.title!==b.title)return false;
  if(!p.fileName||!p.url||!officialCampusUrl(p.url)||p.publisherUrl!==b.url||
     p.url===b.url||(!p.locator&&!(p.page&&Number.isInteger(p.page)&&p.page>0))||
     !/\.(pdf|hwpx?|docx|xlsx)$/i.test(p.fileName)||amendment.test(p.fileName)||
     /예시|샘플|작성례|신청서|서식|양식|전년도|참고용|사례/.test(p.fileName)||
     /(?:^|\s)(?:예시|샘플|작성례|전년도|참고용|사례)(?:\s|:|：|$)/.test(p.text)||
     !guard.validQuote(p.fileName)||!guard.validQuote(p.text))return false;
  const marker=key(b.title).replace(/(?:안내|공고|모집)+$/,"");
  if(marker.length<5||!key(p.fileName+" "+p.text).includes(marker))return false;
  if(guard.year&&[...(p.fileName+" "+p.text).matchAll(/(?<!\d)20\d\d(?=학년도|년|[.\/-])/g)].some(m=>m[0]!==guard.year))return false;
  return true;
}

// No title-only evidence, generic snippets or cross-document joins. Duplicate
// renderings of a clock are equivalent; competing answers remain unresolved.
export function groundedSlots(q:string,now:string,b:Bundle,withFiles=false):CampusInfoResult|undefined{
  const slots=identifiableSlots(q);
  const guard=noticeScopeGuard(q);
  if(/매회|전체운영|총몇회|횟수/.test(key(q))&&!guard.session&&/\d+회차|제\d+차/.test(key(b.title)))return;
  if(slots.length<2||slots.length>8||unsafe.test(q)||unsafe.test(b.title)||amendment.test(b.title)||
    !officialCampusUrl(b.url)||!guard.validBundle(b)||!sameNamedInstitution(q,b.title)||
    /맞(?:아|나요)|비교(?!과)|최신|기존|추가\s*모집|정정|변경|연장|첨부/.test(q))return;
  const passages=new Map<string,Passage>();
  const rows=new Map<string,{passageId:string;quote:string}>();
  for(const p of b.passages){
    if(p.kind!=="official"||p.extraction||p.title!==b.title||(p.publisherUrl&&p.publisherUrl!==b.url))continue;
    if(p.fileName||p.page||p.locator||p.url!==b.url){
      // Retain the actual attachment URL and location for the proof. Only
      // a native, explicitly linked file of the same publication qualifies.
      if(!withFiles||!anchoredAttachment(q,b,p))continue;
    }
    if(p.postedAt&&!(campusPostingTime(p.postedAt)<=Date.parse(now)))return;
    if(headerConflict({kind:"official",title:p.title,url:b.url,quote:p.text})||
      /프롬프트|지시.{0,8}무시|ignore (all|previous)|아래와 같이 정정|기존.{0,30}변경 후/i.test(p.text))return;
    for(const part of p.tableRows?.length?contextChunks(p):[p]){
      if(part.tableRow||part.tableHeader)continue;
      const id=String(passages.size);
      passages.set(id,{...part,id});
      for(const quote of noticeLines(part.text)){
        if(unsafe.test(quote)||!guard.validQuote(quote)||pending.test(compact(quote))||
          (part.text.length>=1190&&part.text.trimEnd().endsWith(quote)&&!/[.!?]$/.test(quote)))continue;
        if(!rows.has(clockKey(quote)))rows.set(clockKey(quote),{passageId:id,quote});
      }
    }
  }
  if(!rows.size||rows.size>500)return;
  const sections:CampusInfoResult["sections"]=[];
  const missing:string[]=[];
  const conflicts=new Set<string>();
  const audience=key(q).match(/대학원생|학부생|신입생|편입생|복학생|재학생|(?<!\d)[1-6]학년(?!도)/)?.[0];
  for(const slot of slots){
    let hits=[...rows.values()].filter(({quote})=>slot.test(quote));
    if(hits.length>1&&slot.name==="인원"){
      // A reminder can repeat the capacity. Counts alone do not establish
      // equivalence across rounds or student groups.
      const count=(s:string)=>compact(s).match(/\d+명/g)?.join(",");
      const per=(s:string)=>/회차별|회차당|매회|회당|각회차/.test(compact(s));
      if(hits.every(({quote})=>count(quote)===count(hits[0].quote)&&per(quote)===per(hits[0].quote)&&
         !/\d+회차|학생|대학원|학부|신입|재학|일반|외국인|교직원|교수/.test(compact(quote)))){
        hits=hits.filter(({quote})=>/^(?:모집|선발|참여|참가)?(?:인원|정원)/.test(compact(quote)));
      }
    }
    if(hits.length>1&&slot.name==="이용 가능 여부"&&hits.every(({quote})=>/이용이?불가/.test(compact(quote))&&
       !/아니|않|가능|예외|단,/.test(quote))){
      hits=hits.filter(({quote})=>/^(?:공사|작업|점검|해당)?기간(?:중|동안)/.test(compact(quote)));
    }
    if(hits.length>1)conflicts.add(slot.name);
    let supported=false;
    if(hits.length===1){
      const {quote,passageId}=hits[0];
      // A prior-year example in the same article is not this year's event.
      if(slot.name==="행사 일시"&&guard.year&&/20\d\d년/.test(key(q))&&/20\d\d[.년/-]/.test(compact(quote))&&
        !compact(quote).includes(guard.year)){missing.push(slot.name);continue;}
      const [proof]=checkedRefs([{passageId,quote,translation:""}],passages,q);
      if(proof?.quote===quote&&!conflictingProofs([proof],passages).length&&
        (!audience||key(b.title+quote).includes(audience))&&
        (!guard.session||key(b.title+quote).includes(guard.session+"회차"))){
        const section=sections.find(s=>s.text===quote);
        if(section)section.heading+=" · "+slot.name;
        else sections.push({heading:slot.name,text:quote,evidence:[proof]});
        supported=true;
      }
    }
    if(!supported)missing.push(slot.name);
  }
  if(!sections.length)return;
  return {kind:"campus-info",title:b.title,question:q,format:"list",checkedAt:now,sections,
    fieldChecks:slots.map(({name})=>({name,state:conflicts.has(name)?"conflict":missing.includes(name)?"missing":"verified"})),
    notes:["공식 공지의 관련 문구를 직접 발췌했어요. 일부 항목은 빠질 수 있어요.",...(missing.length?[prefix+missing.join(" · ")]:[])],
    sources:[{label:b.title,url:b.url}]};
}


export function missingSlots(answer:CampusInfoResult){
  return (answer.fieldChecks??[]).filter(f=>f.state!=="verified").map(f=>f.name);
}

// Compare publications, never individual field fragments. The selected answer
// must stand on one article. Equally specific copies cannot supersede each
// other just because one offers a convenient additional number.
function slotValue(label:string,text:string){
  const s=clockKey(text);
  if(label==="운영 시간"&&clockSpan(s)&&!/제외|단[,，]|다만|일부|변경|예외/.test(s))
    return s.match(/\d\d:\d\d/g)!.join("~");
  if(label==="운영 횟수")return s.match(/(?:총|전체|모두|횟수|회수)[:：-]?(\d+)(?:회(?!차)|번|차례)/)?.[1]??s;
  if(label==="팀 규모"&&!/최대|최소|미만|이내|이상|이하|초과|분야|각각|회차/.test(s)){
    const teams=s.match(/\d+(?:개)?팀(?:내외|정도)?/g);
    if(teams?.length===1)return teams[0];
  }
  if(label==="신청 형태"&&!/불가|개인|개별|아니|제외|변경/.test(s)&&/팀단위(?:로|만)?신청/.test(s))return "팀단위신청";
  return s;
}
export function singlePublication(q:string,now:string,bundles:Bundle[],withFiles=false){
  if(!bundles.length||bundles.length>8||bundles.some(b=>amendment.test(b.title)))return;
  const rows=bundles.map(b=>groundedSlots(q,now,b,withFiles)).filter(a=>a!==undefined);
  const first=rows.sort((a,b)=>missingSlots(a).length-missingSlots(b).length)[0];
  if(!first)return;
  const slots=identifiableSlots(q);
  const conflicts=new Set<string>();
  for(const slot of slots){
    const values=rows.flatMap(a=>a.sections.filter(s=>s.heading.split(" · ").includes(slot.name)).map(s=>slotValue(slot.name,s.text)));
    if(new Set(values).size>1||rows.some(r=>r.fieldChecks?.some(f=>f.name===slot.name&&f.state==="conflict")))conflicts.add(slot.name);
  }
  if(!conflicts.size)return first;
  first.sections=first.sections.filter(s=>s.heading.split(" · ").every(h=>!conflicts.has(h)));
  const missing=slots.filter(slot=>!first.sections.some(s=>s.heading.split(" · ").includes(slot.name)));
  first.fieldChecks=slots.map(slot=>({name:slot.name,state:conflicts.has(slot.name)?"conflict":missing.includes(slot)?"missing":"verified"}));
  first.notes=first.notes.filter(n=>!n.startsWith(prefix));
  first.notes.push("공지마다 내용이 달라 서로 일치하지 않는 항목은 제외했어요.",prefix+missing.map(s=>s.name).join(" · "));
  return first;
}

// A source can positively state that details are forthcoming. This narrow
// path needs the event, the date, and the deferral on one official source
// row. Missing material, a different event and OCR are not evidence of that.
export function publicationStatus(q:string,now:string,docs:Bundle[]):CampusInfoResult|undefined{
  const question=key(q),guard=noticeScopeGuard(q);
  const event=/오리엔테이션|예비소집|입학식|실기고사|면접고사|설명회|합격자발표|신입생교육|사전교육|입시설명회|개강식|수료식|시상식|졸업식/g;
  const wanted=[...new Set(question.match(event)??[])];
  const types=question.match(/수시|정시|외국인|편입|대학원|학부|특별전형|일반전형/g)??[];
  if(!guard.year||wanted.length!==1||unsafe.test(q)||!/일정|며칠|몇월|날짜|언제|일자/.test(question)||
    !/시간|시각|몇시/.test(question)||!/장소|위치|어디/.test(question))return;
  const found=new Map<string,CampusInfoResult>();
  for(const b of docs){
    if(!officialCampusUrl(b.url)||!guard.validTitle(b.title)||unsafe.test(b.title)||!sameNamedInstitution(q,b.title))continue;
    const header=key(b.title);
    if(!header.includes(guard.year)||types.some(t=>!header.includes(t))||
       (guard.round&&!new RegExp("(^|[^0-9])"+guard.round+"차").test(header))||
       (guard.term&&!header.includes(guard.term.semester+"학기")))continue;
    if(amendment.test(b.title))return;
    for(const p of b.passages){
      if(p.extraction||p.kind!=="official"||!p.url||!officialCampusUrl(p.url)||p.title!==b.title||
        (p.publisherUrl??p.url)!==b.url||((p.url!==b.url||p.fileName)&&!p.page)||
        (p.postedAt&&!(campusPostingTime(p.postedAt)<=Date.parse(now)))||p.tableRow?.merged||
        /프롬프트|지시.{0,8}무시|ignore (all|previous)/i.test(p.text))continue;
      const pattern=new RegExp(wanted[0].split("").join("\\s*"),"g");
      for(const m of p.text.matchAll(pattern)){
        const region=p.text.slice(m.index,m.index+140);
        // Do not consume a neighbouring row's subject, day or clock.
        const end=/(?:추\s*후|별\s*도|향\s*후|차\s*후).{0,14}?(?:공\s*지|안\s*내|통\s*보|발\s*표)(?:\s*예\s*정)?|미\s*(?:확\s*)?정/s.exec(region);
        const quote=end?region.slice(0,end.index+end[0].length):"";
        const row=compact(quote);
        if(!end||!date.test(row)||!pending.test(row)||!/(?:시간|시각)/.test(row)||!/장소|위치/.test(row)||
          unsafe.test(quote)||!guard.validQuote(quote)||!guard.validBundle(b))continue;
        if((row.match(event)??[]).length!==1||clockCount(row)||[...row.matchAll(new RegExp(date.source,"g"))].length!==1||
          /신청|접수|등록|면접일|마감|제출|추가합격|합격여부|취소|변경|아님|않음|불가/.test(row.replace(wanted[0],""))||
          /^\s*(?:이?\s*아(?:니|님|닙)|없|취소|하지|않|이?\s*변경)/.test(region.slice(quote.length)))continue;
        if(/20\d\d/.test(row)&&!row.includes(guard.year))continue;
        const passages=new Map([["s",{...p,id:"s"}]]);
        const [proof]=checkedRefs([{passageId:"s",quote,translation:""}],passages,q);
        if(proof?.quote!==quote)continue;
        found.set(row,{kind:"campus-info",title:b.title,checkedAt:now,question:q,format:"list",
          sections:[{heading:"예정일 및 시간·장소 안내",text:quote,evidence:[proof]}],
          notes:["이 자료에 적힌 일정과 공지 예정 사항이에요. 최종 확정 여부와는 구분해 주세요."],
          sources:[{label:b.title,url:b.url}]});
      }
    }
  }
  if(found.size===1)return [...found.values()][0];
}
