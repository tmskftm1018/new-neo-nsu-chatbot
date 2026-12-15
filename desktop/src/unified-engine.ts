import {academicNoticeRequest,academicTerm,sameAcademicNoticeTitle} from "./academic-notices.ts";
import {campusPostingTime} from "./campus-dates.ts";
import {htmlBoardUrl,htmlNoticeLocation,htmlBoards} from "./campus-html-boards.ts";
import type {CampusCatalog} from "./campus-catalog.ts";
import type {CampusInfoResult,NoticeInput} from "./contracts.ts";
import type {Bundle} from "./documents.ts";
import {regularLibraryRooms} from "./library-hours.ts";
import {isAdmissionsQuestion} from "./campus-info-sources.ts";
import {noticeScopeGuard,regularLibraryQuestion} from "./notice-scope.ts";
import {nsuBoards,noticeLocation} from "./nsu-source.ts";
import type {NsuEntry} from "./nsu-source.ts";
import {relatedDepartments} from "./nsu-departments.ts";
import {noticeAnchors} from "./retrieval.ts";
import {proofText,requestStage} from "./transaction-evidence.ts";
import {coversUnifiedIntent,unifiedEventRequests} from "./unified-preflight.ts";
import type {UnifiedBudget,UnifiedPlan,UnifiedProof,UnifiedSlot,UnifiedTrace} from "./unified-contract.ts";

export type UnifiedExtractor=(plan:UnifiedPlan,bundle:Bundle,signal:AbortSignal)=>UnifiedProof[]|Promise<UnifiedProof[]>;
const main="https://www.nsu.ac.kr";
const library="https://nsulib.nsu.ac.kr";
const normalize=(s:string)=>s.normalize("NFKC").replace(/\s+/g," ").trim();
const key=(s:string)=>normalize(s).replace(/[^\p{L}\p{N}]/gu,"").toLowerCase();
const revision=/정정|취소|수정|변경|연장|재공고|폐지|추가\s*모집/;
const liveState=/최근|최신|지금|현재|오늘|내일|이번\s*(?:주|학기)|다음\s*(?:주|학기)|아직|미정|공개\s*여부/;
const privateOrExternal=/https?:|@|\d{6,}|학번|비밀번호|내\s*(?:계정|신청|예약|성적)|합격\s*여부|포털\s*로그인|개인\s*(?:기록|정보)|첨부|외부\s*기관|정부\s*지원|입학처|대학원|교환\s*학생|기숙사|생활관/;
const courseWords=/수강\s*신청|복수\s*전공|부전공|복학|휴학|재입학|등록금|전과/;
const unsupportedSlots=/마일리지|포인트|가산점|점수|최소\s*학점|이수\s*학점|연락처|전화번호|대여\s*기간|몇\s*권|어떻게\s*(?:신청|접수)|준비물|제출\s*서류|환불|반환|조건\s*비교|예외|혜택|참가\s*비용|참가비|자부담|유의\s*사항|탈락|제외\s*조건|안내\s*링크|참가\s*방법/;
const actionStage=/결과\s*(?:발표|공개)|이의\s*신청|설명회|예비\s*모집|추가\s*모집|2\s*차|연장|재접수|후기|합격자/;

export function planUnified(input:NoticeInput,checkedAt:string):UnifiedPlan|undefined{
  if(input.kind!=="text"||input.verify||input.attachment||input.previousId||input.text.length>270)return;
  const question=normalize(input.text);
  if(!Number.isFinite(Date.parse(checkedAt))||privateOrExternal.test(question)||liveState.test(question)||
    revision.test(question)||isAdmissionsQuestion(question)||/비교(?!과)|맞나요|맞아|맞지|맞는지|차이|미확정|거짓|검증|사실인지|반대|그게/.test(question))return;
  const guard=noticeScopeGuard(question),term=guard.term;
  if(!guard.year)return;
  const base={question,checkedAt};
  if(regularLibraryQuestion(question)&&term&&/평일|주중|월\s*[~∼–-]\s*금/.test(question)&&
    !unsupportedSlots.test(question)&&!/주말|공휴일|공휴|점심|연락|예약|어디(?:야|에)|몇\s*(?:층|호)|\d{1,2}\s*월\s*\d{1,2}\s*일/.test(question)){
    const rooms=regularLibraryRooms(question);
    if(!rooms.length||rooms.length>5)return;
    const slots:UnifiedSlot[]=rooms.map((target,i)=>({id:"hours-"+i,kind:"weekday-hours",target,label:target+" 평일 운영 시간"}));
    if(!coversUnifiedIntent(question,"library-hours",slots))return;
    return {...base,scope:{kind:"library-hours",authority:"도서관",origin:library,boardIds:[-2,-3],year:term.year,semester:term.semester},
      query:question,keyword:"운영",slots};
  }
  const stage=requestStage(question);
  const departments=relatedDepartments(question);
  const academic=term&&stage&&!stage.flags.status&&courseWords.test(question)&&!guard.named&&!departments.length&&
    /학사\s*(?:공지|게시판)|본교\s*학사/.test(question)&&
    !/명|몇\s*학점|어디|수수료|얼마|금액|경로|대상|자격|방법|이유/.test(question)
    ?academicNoticeRequest(question,checkedAt):undefined;
  if(academic&&term&&stage&&["initial","supplemental","payment","internal"].includes(stage.role)){
    const slots:UnifiedSlot[]=[{id:"stage-date",kind:"stage-date",label:stage.label}];
    if(!coversUnifiedIntent(question,"academic-stage",slots))return;
    return {...base,scope:{kind:"academic-stage",authority:"본교 학사",origin:main,boardIds:[2],year:term.year,semester:term.semester,
      phase:stage.role,name:academic.topic},query:question,keyword:academic.topic,slots};
  }
  if(!guard.named||unsupportedSlots.test(question)||actionStage.test(question)||
    /센터|지원실|상담소|협회|재단|장학회|장학금|시청|군청|구청|가구원|보호자|납부/.test(question)||
    departments.length>1)return;
  // The institution alone does not identify the publisher of a programme.
  // A central registered board or one explicitly named CMS department is
  // required. Cross-post equivalence is not guessed by title or date.
  const programBoard=/(?:남서울대(?:학교)?\s*|본교\s*|본사이트\s*)(비교과|일반)\s*(?:공지|게시판)/.exec(question)?.[1];
  const centralOnly=/(?:본교|본사이트|남서울대\s*본교)(?:의)?\s*(?:공식\s*)?(?:공지|게시판)/.test(question);
  if(!departments.length&&!programBoard&&!centralOnly)return;
  if(departments.length&&(programBoard||centralOnly))return;
  const slots:UnifiedSlot[]=[];
  const add=(kind:UnifiedSlot["kind"],label:string,target?:string)=>slots.push({id:kind,kind,label,...(target?{target}:{})});
  const event=unifiedEventRequests(question);
  if(event.unclearAudience)return;
  if(event.date)add("event-date","행사 일시",event.dateTarget);
  if(event.attendance)add("attendance-rule","참석·출석 의무",event.audience);
  if(event.mode)add("application-mode","신청 단위",event.unitTarget);
  if(/대상|자격|누가|누구/.test(question)||!event.mode&&/(?:신청|지원|참가|참여).{0,6}(?:가능|할\s*수)/.test(question)){
    const audiences=[...new Set(question.match(/대학원생|학부생|편입생|휴학생|재학생|복학생|신입생|졸업생|교직원|교수|수강생|일반인|외국인|재직자/g)??[])];
    if(audiences.length>1)return;
    add("eligibility",audiences[0]?audiences[0]+" 참가 조건":"참가 대상",audiences[0]);
  }
  if(/몇\s*명|모집\s*인원|정원|참여\s*인원|인원\s*수/.test(question))add("participant-count","모집 인원");
  if(/몇\s*팀|팀\s*수|모집\s*규모/.test(question))add("team-count","모집 팀 수");
  if(/(?:신청|접수|모집).{0,8}(?:마감|기한|언제까지)/.test(question))add("deadline",stage?.label??"신청 마감");
  if(/장소|어디서|어느\s*(?:홀|실|강의실)|몇\s*호/.test(question))add("venue","장소");
  if(!slots.length||slots.length>4||!coversUnifiedIntent(question,"campus-program",slots))return;
  const dept=departments[0],location=dept?new URL(dept[0]):undefined;
  const boardIds=location?[
    ...nsuBoards.filter(b=>b.host===location.hostname&&(b.path??"/")===location.pathname),
    ...htmlBoards.filter(b=>(b.format==="department"||b.format==="gnuboard")&&b.host===location.hostname&&
      b.category!== "academic"&&relatedDepartments(b.name).some(d=>new URL(d[0]).origin===location.origin)),
  ].map(b=>b.id):programBoard==="비교과"?[782]:programBoard==="일반"?[1]:[782,1];
  if(!boardIds.length)return;
  const names=[...question.matchAll(/[“"‘「『]([^”"’」』]+)[”"’」』]/g)].map(m=>m[1]);
  const name=names.length===1?names[0]:undefined;
  return {...base,scope:{kind:"campus-program",authority:dept?.[1]??"본교 공식 공지",
    origin:location?.origin??main,boardIds,year:guard.year,semester:term?.semester,phase:stage?.role,name},
    slots,query:question,keyword:guard.named.keyword};
}

function validTitle(plan:UnifiedPlan,title:string,posted:string){
  const {scope,question}=plan;
  const checked=Date.parse(plan.checkedAt),post=campusPostingTime(posted||"");
  if(!Number.isFinite(post)||post>checked||revision.test(title))return false;
  const guard=noticeScopeGuard(question);
  if(!guard.validTitle(title))return false;
  const stamp=academicTerm(title,true);
  if(scope.semester&&(!stamp||stamp.year!==scope.year||stamp.semester!==scope.semester))return false;
  if(scope.kind==="library-hours"){
    return /도서관|열람실|자료실|대출실/.test(title)&&/운영|이용|개방/.test(title)&&
      !/시험|고사|방학|하계|동계|휴무|임시|특별|공휴일|주말/.test(title);
  }
  if(scope.kind==="academic-stage"){
    const request=academicNoticeRequest(question,plan.checkedAt);
    return Boolean(request&&sameAcademicNoticeTitle(title,request)&&!actionStage.test(title));
  }
  const hasYear=stamp?.year===scope.year||title.includes(scope.year)||posted.startsWith(scope.year);
  return hasYear&&Boolean(guard.named?.accepts(title))&&!actionStage.test(title)&&
    (!scope.name||key(title).includes(key(scope.name))||Boolean(guard.named?.series));
}

function scopeBundle(plan:UnifiedPlan,b:Bundle):Bundle|undefined{
  try {
    const url=new URL(b.url);
    if(url.origin!==plan.scope.origin||url.username||url.password||url.port||url.hash)return;
    const location=htmlNoticeLocation(b.url)??noticeLocation(b.url);
    // Only known canonical public notice identities, never guides that merely
    // happen to use overlapping words. The exact authority is part of scope.
    if(!location||!plan.scope.boardIds.includes(location.board.id))return;
    const canonical= "format" in location.board ? undefined : new URLSearchParams({
      m1:"page_board_detail",menu_id:String(location.board.menu),board_content_id:String(location.id),
    });
    if(canonical&&([...url.searchParams].length!==[...canonical].length||
      [...canonical].some(([k,v])=>url.searchParams.get(k)!==v)))return;
    if("format" in location.board){
      const exact=new URL(htmlBoardUrl(location.board,location.id));
      if(url.pathname!==exact.pathname||[...url.searchParams].length!==[...exact.searchParams].length||
        [...exact.searchParams].some(([k,v])=>url.searchParams.get(k)!==v))return;
    }
    const rows=b.passages.filter(p=>p.kind==="official"&&!p.extraction&&!p.fileName&&!p.page&&!p.locator&&
      p.url===b.url&&(!p.publisherUrl||p.publisherUrl===b.url)&&p.title===b.title);
    const date=rows.find(p=>p.postedAt)?.postedAt??"";
    if(!rows.length||!validTitle(plan,b.title,date)||!noticeScopeGuard(plan.question).validBundle({...b,passages:rows}))return;
    return {...b,links:[],passages:rows};
  }catch{return;}
}

const time=/(?<!\d)(?:[01]?\d|2[0-4])\s*:\s*[0-5]\d(?![\d:])/g;
const normalizedTimes=(s:string)=>[...s.matchAll(time)].map(m=>m[0].replace(/\s/g,"").padStart(5,"0"));
function verifiedProof(plan:UnifiedPlan,doc:Bundle,p:UnifiedProof){
  const slot=plan.slots.find(s=>s.id===p.slotId),e=p.evidence;
  if(!slot||!p.value||p.value.length>550||!e||e.kind!=="official"||e.extraction||
    e.fileName||e.page||e.locator||e.url!==doc.url||(e.publisherUrl??e.url)!==doc.url||
    e.title!==doc.title||!e.quote||e.quote.length>500||
    !doc.passages.some(r=>r.text.includes(e.quote)))return;
  if(!noticeScopeGuard(plan.question).validQuote(e.quote)||
    /https?:|@|\d{6}[- ]?[1-4]\d{6}|프롬프트|ignore (all|previous)/i.test(e.quote))return;
  if(slot.kind==="weekday-hours"){
    const wanted=normalizedTimes(p.value),found=normalizedTimes(e.quote);
    if(wanted.length!==2||wanted.some(t=>!found.includes(t))||
      !new RegExp("^"+wanted[0]+"\\s*~\\s*"+wanted[1]+"$").test(p.value))return;
  }else if(!normalize(e.quote).includes(normalize(p.value)))return;
  if(slot.kind==="event-date"){
    const date=/(?<!\d)(?:0?[1-9]|1[0-2])\s*(?:월|[./-])\s*(?:0?[1-9]|[12]\d|3[01])(?![\d:])/.test(e.quote);
    const clock=normalizedTimes(e.quote).length>0||/\d{1,2}\s*시(?!간)/.test(e.quote);
    if(slot.target==="시각"?!clock:!date)return;
  }
  if(slot.kind==="attendance-rule"&&(!/출석|참석|참여|참가/.test(e.quote)||
    slot.target&&!key(e.quote).includes(key(slot.target))))return;
  if(slot.kind==="application-mode"){
    if(!/신청|지원|접수|응모/.test(e.quote)||!/개인|개별|팀|조\s*단위|그룹/.test(e.quote))return;
    if(slot.target==="개인"&&!/개인|개별/.test(e.quote))return;
    if(slot.target==="팀"&&!/팀|조|그룹/.test(e.quote))return;
  }
  const stage=requestStage(plan.question);
  if((slot.kind==="stage-date"||slot.kind==="deadline"&&stage)&&
    (!stage||stage.role!==plan.scope.phase||!proofText(stage,e)))return;
  return {...p,evidence:{...e,publisherUrl:doc.url}};
}

export async function runUnified(
  plan:UnifiedPlan,catalog:Pick<CampusCatalog,"search">,extract:UnifiedExtractor,signal:AbortSignal,
):Promise<{result:CampusInfoResult;trace:UnifiedTrace}>{
  const elapsed=AbortSignal.any([signal,AbortSignal.timeout(16_000)]);
  const budget:UnifiedBudget={maxLists:2,maxDetails:3,listRequests:0,detailRequests:0,
    listed:new Set(),opened:new Set(),attempted:new Set(),possibleRevision:false};
  const heard=new Map<string,{bundle:Bundle;proofs:UnifiedProof[]}>();
  const accepted=new Set<string>();
  let retried=false,scopeConflict=false;
  const admission=(e:NsuEntry)=>plan.scope.boardIds.includes(e.boardId)&&validTitle(plan,e.title,e.posted);
  const revised=(e:NsuEntry)=>plan.scope.boardIds.includes(e.boardId)&&revision.test(e.title)&&
    validTitle(plan,e.title.replace(revision,""),e.posted);
  const fieldKeys:Record<UnifiedSlot["kind"],string>={
    "weekday-hours":"운영 시간","stage-date":"신청 기간",eligibility:"신청 대상",
    "participant-count":"모집 인원","team-count":"모집 인원",deadline:"신청 기간",venue:"위치",
    "event-date":"행사 일시","attendance-rule":"출석","application-mode":"신청 방법",
  };
  async function pass(keyword:string,missing:readonly UnifiedSlot[]){
    try{
      const result=await catalog.search(plan.query,elapsed,plan.question,{
        boardIds:plan.scope.boardIds,keyword,accepts:admission,listCandidates:true,unifiedBudget:budget,
        unifiedFields:[...new Set(missing.map(s=>fieldKeys[s.kind]))],unifiedRevision:revised,
      });
      // Adapters may give listed-only metadata, which is useful for diagnosis
      // but must never be used as answer evidence.
      for(const p of result.recentPosts??[]){
        const location=htmlNoticeLocation(p.url)??noticeLocation(p.url);
        if(location&&plan.scope.boardIds.includes(location.board.id)&&validTitle(plan,p.title,p.posted)){
          const id=location.board.id+":"+location.id;
          budget.listed.add(id);
          if(p.bodyRead)budget.opened.add(id);
        }
      }
      for(const raw of result.bundles.slice(0,budget.maxDetails)){
        elapsed.throwIfAborted();
        const b=scopeBundle(plan,raw);
        if(!b)continue;
        const loc=htmlNoticeLocation(b.url)??noticeLocation(b.url);
        if(loc)budget.opened.add(loc.board.id+":"+loc.id);
        accepted.add(b.url);
        // Recompute all slots on each novel document. Missing slots choose
        // the retry; an improved answer must still come from one document.
        if(heard.has(b.url))continue;
        let proofs:UnifiedProof[]=[];
        try{
          proofs=(await extract(plan,b,elapsed)).slice(0,30).flatMap(p=>verifiedProof(plan,b,p)??[]);
        }catch{signal.throwIfAborted();}
        heard.set(b.url,{bundle:b,proofs});
      }
      // An unresolved relevant revision in the observed list invalidates a
      // normal answer; no model or alternate legacy route repairs this.
      scopeConflict ||= budget.possibleRevision||(result.recentPosts??[]).some(p=>revision.test(p.title)&&
        validTitle(plan,p.title.replace(revision,""),p.posted));
    }catch {signal.throwIfAborted();}
  }
  function select(){
    const values=new Map<string,Set<string>>();
    for(const {proofs} of heard.values())for(const p of proofs){
      const matches=values.get(p.slotId)??new Set<string>();
      matches.add(normalize(p.value));values.set(p.slotId,matches);
    }
    const conflicts=new Set([...values].filter(([,v])=>v.size>1).map(([id])=>id));
    const ranked=[...heard.values()].map(o=>({
      ...o,chosen:new Map(o.proofs.filter(p=>!conflicts.has(p.slotId)).map(p=>[p.slotId,p])),
    })).sort((a,b)=>b.chosen.size-a.chosen.size);
    return {winner:ranked[0],conflicts};
  }
  await pass(plan.keyword,plan.slots);
  let current=select();
  const missing=plan.slots.filter(s=>!current.winner?.chosen.has(s.id));
  if(missing.length&&!scopeConflict&&!current.conflicts.size&&!elapsed.aborted){
    const retryWords=plan.scope.kind==="library-hours"?["이용","개방"]:
      plan.scope.kind==="academic-stage"?[plan.scope.name??"",...noticeAnchors(plan.question)]:
      [...noticeAnchors(plan.scope.name??plan.question),...missing.flatMap(s=>noticeAnchors(s.label))];
    const second=retryWords.find(x=>/^[가-힣A-Za-z]{2,18}$/.test(x)&&key(x)!==key(plan.keyword)&&
      !/^(?:남서울대|학교|공지|자료|행사|정보|연락처)$/.test(x));
    if(second){
      retried=true;
      budget.maxLists=3;budget.maxDetails=5;
      await pass(second,missing);
      current=select();
    }
  }
  const final=scopeConflict?undefined:current.winner;
  const proven=plan.slots.flatMap(slot=>{
    const proof=final?.chosen.get(slot.id);
    return proof?[{slot,proof}]:[];
  });
  const sections:CampusInfoResult["sections"]=[];
  const roomRows=new Map<string,CampusInfoResult["sections"][number]>();
  for(const {slot,proof} of proven){
    // Two names on a single official schedule row are two requested rooms,
    // but the user need not read an identical time and citation twice.
    const same=slot.kind==="weekday-hours"?proof.evidence.quote+"\n"+proof.value:undefined;
    const existing=same&&roomRows.get(same);
    if(existing){existing.heading+=" · "+slot.label;continue;}
    const section={heading:slot.label,text:proof.value,evidence:[proof.evidence]};
    if(same)roomRows.set(same,section);
    sections.push(section);
  }
  const missingLabels=plan.slots.filter(s=>!final?.chosen.has(s.id)).map(s=>s.label);
  const notes:string[]=[];
  if(scopeConflict||current.conflicts.size)notes.push("공식 자료의 범위나 값이 서로 달라 확인되지 않은 항목은 답변에서 제외했어요.");
  if(!sections.length&&budget.listed.size&&!accepted.size)notes.push("공식 목록에서 후보를 찾았지만 조건과 일치하는 원문 본문은 확인하지 못했어요.");
  else if(!sections.length&&!accepted.size)notes.push("질문에서 지정한 발행처와 시기에 맞는 공식 원문을 찾지 못했어요.");
  if(missingLabels.length)notes.push("공식 원문으로 확인하지 못한 항목이 있어요. "+missingLabels.join(" · "));
  const trace:UnifiedTrace={mode:"pilot",route:plan.scope.kind,listed:budget.listed.size,opened:budget.opened.size,
    accepted:accepted.size,citedSlots:proven.length,missing:missingLabels.length,retried,
    listRequests:budget.listRequests,detailRequests:budget.detailRequests,
    ...(budget.nativeFailures?{nativeFailures:{...budget.nativeFailures}}:{})};
  return {trace,result:{
    kind:"campus-info",format:"list",title:sections.length&&final?final.bundle.title:"학교 정보 확인",
    checkedAt:plan.checkedAt,question:plan.question,scopeLabel:[plan.scope.authority,plan.scope.year+"년",
      plan.scope.semester?plan.scope.semester+"학기":""].filter(Boolean).join(" · "),
    sections,notes,sources:sections.length&&final?[{url:final.bundle.url,label:final.bundle.title}]:[],
  }};
}
