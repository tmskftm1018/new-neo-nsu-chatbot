import {intentOf, planned} from "./turn-plan.ts";
import { singlePublication, missingSlots } from "./notice-slots.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import { contextChunks } from "./context-chunks.ts";
import type { Bundle } from "./documents.ts";
import type { CampusInfoResult, NoticeInput } from "./contracts.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { noticeScopeGuard, sameNamedInstitution } from "./notice-scope.ts";
import { isAdmissionsQuestion, officialCampusUrl } from "./campus-info-sources.ts";
import { headerConflict } from "./application-brief.ts";
import { relatedDepartments } from "./nsu-departments.ts";
import { queryTerms } from "./retrieval.ts";
import { academicTerm } from "./academic-notices.ts";
import { sourceFields,sourceLines } from "./source-fields.ts";
import { checkedRefs,conflictingProofs } from "./answer-review.ts";

const key = (s:string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const ignored = /^(?:\d+(?:학년도|년|월|일|년도|학기|차|회차)?|제\d+회|교내|학교|사업|학생|교수|대학생|재학생|대학원생|도서관|학기|시간|기간|시작|마감|장소|대상|방법|본문|내용|서류|시간대|작업|프로그램|신청|모집|안내|공지|발표|결과|수업|대회|운영|접수|온라인|참가|일정|때문|총몇|했어|있어|합격자|오전|오후|관련|처리|최소|최대|무엇|뭐야|알려줘|학생지원|포스터|분야|대학|교육|지원|행사|이용|가져|마지막|강의|전체|등록|추가|선발|몇시|며칠|정규학기)$/;
const changed = /정정|변경|취소|수정|연장|재공고|폐지|추가모집/;
const risky = /개인정보|회원번호|학번|생년월일|주민번호|비밀번호|로그인정보|계좌번호|명단|당첨자|합격자|합격여부|추첨결과|선발결과|비교(?!과)|맞아|맞나요|예외|본인|모집요강|입시결과|제외대상|학적상태|원서접수|국가근로|졸업요건/;
const monthIn=(s:string)=>s.match(/(?<!\d)(1[0-2]|0?[1-9])\s*월/)?.[1];
const eventDate=/(?:\d{1,2}\s*월\s*\d{1,2}|\d{1,2}\s*[./-]\s*\d{1,2})/;
const time=/\d{1,2}\s*(?::\s*\d{2}|시(?!간))/;
const clockRange=/\d{1,2}:\d{2}\s*(?:~|∼|～|–|-|부터)\s*\d{1,2}:\d{2}/;
const labelTime=/일시|일정|시간|기간|기한|날짜|시작|마감|출력|등록|개방|신청|부터|종료|까지/;
const safety=/01[016789][- ]?\d{3,4}[- ]?\d{4}|\d{6}[- ]?[1-4]\d{6}|@|https?:|프롬프트|지시를?\s*무시|ignore (all|previous)|미정|추후\s*공지/i;

type Section=CampusInfoResult["sections"][number];
type Match={heading:string; test:(text:string)=>boolean};

function words(q:string){
  const clean=relatedDepartments(q).flatMap(([, ...names])=>names).sort((a,b)=>b.length-a.length)
    .reduce((s,n)=>s.replaceAll(n," "),q);
  const tokens=queryTerms(clean).map(key).filter(w=>w.length>=2 && !ignored.test(w) && !/^(?:학교|남서울|학년도)|학과$|학부$/.test(w));
  return [...new Set(tokens)].sort((a,b)=>b.length-a.length);
}

function distinct(words:string[],text:string){
  const found:string[]=[];
  for(const w of words)if(text.includes(w)&&!found.some(t=>t.includes(w)))found.push(w);
  return found;
}

// Prefer an exact event identity to a generic date or semester hit. An
// explicit department is handled by the catalog, not by title similarity.
export function eventSearch(q:string, now:string, named=false) {
  const guard=noticeScopeGuard(q);
  if(!named && !guard.year && !guard.edition && !guard.cohort && !relatedDepartments(q).length)return;
  if(relatedDepartments(q).length>1)return;
  const tokens=words(q).filter(t=>!/^20\d\d/.test(t));
  const month=Number(monthIn(q));
  const season=(s:string)=>/여름방학|여름학기|하계/.test(key(s))?"summer":/겨울방학|겨울학기|동계/.test(key(s))?"winter":"";
  const wanted=season(q);
  const score=(title:string, posted:string)=>{
    const age=Date.parse(now)-campusPostingTime(posted);
    if(!guard.validTitle(title) || !sameNamedInstitution(q,title) || !(age>=0) || (!guard.year&&!guard.edition && age>366*86400000))return 0;
    if(/명단|진출자|선발결과|합격자|수상자|당첨자/.test(key(title)))return 0;
    const t=key(title);
    if(/매회|전체운영|총몇회|횟수/.test(key(q))&&!guard.session&&/\d+회차|제\d+차/.test(t))return 0;
    if(wanted&&season(title)&&wanted!==season(title))return 0;
    // The enrolling student's university and the university offering a
    // course can be different. Resolve the destination, not the applicant.
    if(/본(?:교|대학)(?:에서|의)?(?:수업|강의|수강|개설)/.test(key(q))&&
      /타(?:교|대학)(?:에서|의)?(?:수업|강의|수강|개설)/.test(t))return 0;
    if(/타(?:교|대학)(?:에서|의)?(?:수업|강의|수강|개설)/.test(key(q))&&
      /본(?:교|대학)(?:에서|의)?(?:수업|강의|수강|개설)/.test(t))return 0;
    const year=title.match(/(?<!\d)20\d{2}(?!\d)/)?.[0];
    if(guard.year && year!==guard.year && (year || posted.slice(0,4)!==guard.year))return 0;
    if(guard.term && academicTerm(title,true)?.semester!==guard.term.semester &&
       !new RegExp("^"+guard.term.year+"\\s*-\\s*"+guard.term.semester+"\\s+").test(title))return 0;
    if(guard.edition && !new RegExp("제"+guard.edition+"회").test(t))return 0;
    if(month && monthIn(title) && month!==Number(monthIn(title)))return 0;
    if(guard.named?.series&&t.includes(guard.named.series))return guard.named.series.length+4;
    const hits=distinct(tokens,t.replace(/수강과목/g,"수강")).filter(h=>!season(h));
    if(guard.cohort && !hits.some(w=>w.length>=4))return 0;
    if(!guard.date && !hits.some(w=>w.length>=3&&!/^(?:비교과|교육과정|장학생|장학금|신청서|온라인|테스트|모집인원)$/.test(w))
      && hits.length<2)return 0;
    const weight=hits.reduce((sum,w)=>sum+Math.min(w.length,10),0);
    if(weight<4 && !(guard.date && weight>=2))return 0;
    if(guard.date && weight<4 && !/\d{4}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}/.test(title))return 0;
    // Preserve amendments for the revision resolver. Distinguish a second
    // intake from the regular one, even when both have the same subject.
    const qualifiers=["추가","재접수","특별","예비","신입생","편입생","재학생","복학생","정규"];
    const bonus=qualifiers.filter(t=>key(q).includes(t)&&key(title).includes(t)).length*2;
    return weight+bonus+(wanted&&season(title)===wanted?2:0)+(guard.date && /\d{4}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}/.test(title)?20:0);
  };
  return {guard,tokens,score};
}

// Use unit-bearing text and role labels rather than fixed values, school
// program names, article IDs or one selector for each question.
export const requestedFacts=planned(deriveRequestedFacts);
function deriveRequestedFacts(question:string){
  const q=key(question);
  const fields:Match[]=[];
  const add=(heading:string,test:Match["test"])=>fields.push({heading,test});
  const intent=intentOf(question);
  if(intent.participants)add("인원",s=>/\d+\s*명(?!칭)/.test(s)&&!/명단|문의|명당/.test(s));
  if(/몇회(?!차)|몇번|횟수/.test(q))add("횟수",s=>/(?:총|전체|매주|모두)\s*\d+\s*회(?!차)/.test(s));
  if(intent.venue||/호실/.test(q))add("장소",s=>/장소|위치|강의실|호실|\d+(?:-\d+)?호(?!선|관)/.test(s) && (!/몇호|호실/.test(q)||/\d+(?:-\d+)?호/.test(s)));
  if(/마일리지|몇점|포인트|백분율|성적기준/.test(q))add("점수",s=>/\d+(?:\.\d+)?\s*(?:점|포인트|%)/.test(s)&&(!/마일리지/.test(q)||/마일리지/.test(s)));
  if(/이수학점|몇학점|최소학점|학점기준/.test(q))add("학점",s=>/\d+\s*학점/.test(s));
  if(/몇과목|과목수/.test(q))add("과목 수",s=>/\d+\s*과목/.test(s));
  if(/영향|증상|불편/.test(q))add("영향",s=>/증상|영향|접속\s*불가|이용\s*불가|서비스\s*중단/.test(s));
  if(/장비|원인|사유|이유|작업내용/.test(q))add("작업 내용",s=>/교체|사유|원인|이유|작업\s*내용|작업.{0,40}(?:고려|필요|소요)/.test(s));
  if(/며칠전|몇일전|사전신청기한/.test(q))add("신청 기한",s=>/\d+\s*일\s*전/.test(s));
  if(intent.destination&&!/어디(?:에|서|에서)?신청|신청은?어디/.test(q))add(/제출|내야|보내/.test(q)?"제출처":"접수처",s=>/(?:센터|처|부|팀|실|과)(?:를|에|으로|\s*방문)/.test(s)&&/신청|제출|방문|접수/.test(s));
  if(/고지서|출력/.test(q)&&/언제|출력일|몇시/.test(q))add("출력 가능 시점",s=>/출력/.test(s)&&eventDate.test(s));
  if(/심사/.test(q)&&/시작|언제|기간/.test(q))add("심사 시점",s=>/심사/.test(s)&&/부터|시작|기간/.test(s));
  if(/며칠부터|언제부터언제|마지막날|운영기간|개방기간|납부기간/.test(q))add("기간",s=>labelTime.test(s)&&eventDate.test(s)&&/[~∼～]|부터/.test(s)&&!/출력/.test(s));
  else if(/시각|몇시|시간대|몇월|언제|일시|개최일|마감|며칠(?!전)|강의시간|수업시간|중단시간/.test(q))add("일시",s=>{
    if(/시간대|몇시부터몇시까지/.test(q))return clockRange.test(s);
    return (/시각|몇시/.test(q)?time.test(s):eventDate.test(s)) && (labelTime.test(s)||time.test(s));
  });
  const structured=sourceFields(question);
  if(structured.length){
    const unique=fields.filter(f=>
      !(f.heading==="일시"&&structured.some(v=>/신청 기간|참여 기간/.test(v.heading)))&&
      !(f.heading==="장소"&&structured.some(v=>v.heading==="참여 방법"))&&
      !(/^(접수처|제출처)$/.test(f.heading)&&structured.some(v=>v.heading==="제출처")));
    // For a single field, leave the existing specialist route in charge.
    if(unique.length+structured.length>=2)return [...unique,...structured];
  }
  return fields;
}
function rows(b:Bundle) {
  const lines=new Set<string>();
  for(const p of b.passages){
    if(p.kind!=="official"||p.extraction||p.fileName||p.page||p.url!==b.url||p.title!==b.title||
      (p.publisherUrl&&p.publisherUrl!==b.url))continue;
    // Keep each source row intact, including conditions, negation and units.
    const parts = p.tableRows?.length ? contextChunks(p).filter(c => !c.tableRow) : [p];
    for(const text of parts.flatMap(c => sourceLines(c.text))){
      if(safety.test(text)||(p.text.length>=1190 && p.text.trimEnd().endsWith(text) && !/[.!?]$/.test(text)))continue;
      lines.add(text);
    }
  }
  return [...lines];
}

function matchedSections(q:string,b:Bundle,fields:Match[],tokens:string[]){
  const guard=noticeScopeGuard(q);
  const lines=rows(b).filter(guard.validQuote);
  const structured=new Set(sourceFields(q).map(f=>f.heading));
  const bodyWords=tokens.filter(t=>!key(b.title).includes(t) && !/^(?:며칠|몇시|언제|시작|기간|신청|시간|가능)/.test(t));
  const event=key(q).match(/본선|예선|결승|예비고사|면접|실기고사/)?.[0];
  const group=key(q).match(/대학원생|대학생(?!활)|학부생|졸업생/)?.[0];
  const round=key(q).match(/(?<!\d)(\d+)회차/)?.[1];
  const selected=new Map<string,string>();
  const missing:string[]=[];
  for(const field of fields){
    let matches=lines.filter(field.test);
    if(field.heading==="일시"&&intentOf(q).eventTime)
      matches=matches.filter(s=>!/신청|접수|마감|제출|납부/.test(s));
    if(event && !key(b.title).includes(event) && /장소|일시|기간/.test(field.heading))
      matches=matches.filter(s=>key(s).includes(event));
    if(group && !key(b.title).includes(group))
      matches=matches.filter(s=>key(s).includes(group));
    const audience=key(q).match(/(?<!\d)[1-6]학년(?!도)|신입생|편입생|복학생|재학생/)?.[0];
    if(audience && !key(b.title).includes(audience))
      matches=matches.filter(s=>key(s).includes(audience));
    if(guard.round && !key(b.title).includes(guard.round+"차") && lines.some(s=>/\d+\s*차/.test(s)))
      matches=matches.filter(s=>new RegExp("(^|[^0-9])"+guard.round+"차").test(key(s)));
    if(round && (!new RegExp("(^|[^0-9])"+round+"회차").test(key(b.title)) ||
       lines.some(s=>[...s.matchAll(/(?<!\d)(\d+)\s*회차/g)].some(m=>m[1]!==round)))){
      matches=matches.filter(s=>new RegExp("(^|[^0-9])"+round+"회차").test(key(s)));
      const first=key(q).match(/첫(대면|온라인|비대면)/)?.[1];
      if(first && field.heading==="일시"){
        const other=lines.filter(s=>new RegExp("회차\\s*\\(?"+first+"\\s*1(?![0-9])").test(s)&&time.test(s));
        if(other.length===1)selected.set(other[0],"첫 "+first+" 일시");
      }
    }
    if(field.heading==="일시" && /각각/.test(q) && !round)
      matches=matches.filter(s=>distinct(bodyWords,key(s)).length>=2 && (s.match(/\d{1,2}:\d{2}/g)??[]).length>=2);
    if(field.heading==="인원" && matches.some(s=>/선착순|회차별|정원/.test(s)))
      matches=matches.filter(s=>/선착순|회차별|정원/.test(s));
    if(field.heading==="작업 내용" && matches.some(s=>/장비|기기/.test(s) && /교체/.test(s)))
      matches=matches.filter(s=>/장비|기기/.test(s) && /교체/.test(s) && !/안내드|참조|바랍니다/.test(s));
    if(matches.length>1 && field.heading!=="인원" && !structured.has(field.heading)){
      const scored=matches.map(s=>({s,n:distinct(bodyWords,key(s)).reduce((sum,w)=>sum+w.length,0)}));
      const best=Math.max(...scored.map(x=>x.n));
      if(best>=3)matches=scored.filter(x=>x.n===best).map(x=>x.s);
    }
    if(matches.length!==1){missing.push(field.heading);continue;}
    const text=matches[0];
    selected.set(text,[selected.get(text),field.heading].filter(Boolean).join(" · "));
  }
  const sections:Section[]=[];
  const passages=new Map(b.passages.map((p,i)=>[String(i),{...p,id:String(i)}]));
  for(const [quote,heading] of selected){
    const p=b.passages.find(p=>p.kind==="official" && p.url===b.url && !p.extraction && !p.fileName && p.text.includes(quote));
    if(!p)continue;
    const [proof]=checkedRefs([{passageId:String(b.passages.indexOf(p)),quote,translation:""}],passages,q);
    if(!proof||proof.quote!==quote||conflictingProofs([proof],passages).length){
      missing.push(heading);
      continue;
    }
    sections.push({heading,text:quote,evidence:[proof]});
  }
  return {sections,missing};
}

// Use the same amendment scope before downloading attachments and when
// rechecking a cached answer. Short incidental matches must not crowd out
// an exact programme title. Keep all revisions if the title is ambiguous.
function relevantChange(q:string,tokens:string[],titles:string[]){
  const anchors=tokens.filter(t=>t.length>=3 && titles.every(title=>key(title).includes(t)));
  const phrases=[...q.matchAll(/[가-힣A-Za-z]{2,}(?:\s+[가-힣A-Za-z]+){0,3}/g)]
    .flatMap(m=>m[0].split(/\s+/).map((_,i,a)=>key(a.slice(0,i+1).join(""))));
  const named=phrases.some(p=>p.length>=5 && anchors.some(a=>p.includes(a)) &&
    titles.every(title=>key(title).includes(p)));
  return (title:string)=>changed.test(title)&&(!named||anchors.some(a=>key(title).includes(a)));
}

export async function readEventFacts(campus:Pick<CampusCatalog,"search">,input:NoticeInput,signal:AbortSignal,
  checkedAt=new Date().toISOString(), select?: (b:Bundle, prior?:CampusInfoResult)=>Promise<CampusInfoResult|undefined>,
  verifyBody?: (b:Bundle)=>Promise<CampusInfoResult|undefined>):Promise<CampusInfoResult|undefined>{
  if(input.kind!=="text"||input.verify||input.attachment)return;
  const q=input.text;
  if(q.length>240||isAdmissionsQuestion(q)||risky.test(key(q))||changed.test(q)||safety.test(q)||/\d{6,}|메일|연락처|공개자료|제출서류|신청방법|지원자격|신청자격|통과기준|운영시간표|지원가능|최종마감|예정자/.test(key(q)))return;
  const fields=requestedFacts(q);
  if(!fields.length&&!select)return;
  const target=eventSearch(q,checkedAt,!!select);
  if(!target)return;
  const {score}=target;
  const accepts=({title,posted}:{title:string;posted:string})=>score(title,posted)>0;
  function exact(b:Bundle){
    if(target!.guard.named?.series&&target!.guard.validBundle(b))return score(b.title,b.passages.find(p=>p.postedAt)?.postedAt??"")>0;
    const hits=distinct(target!.tokens,key(b.title)).filter(w=>!/^(?:하반기|상반기|장학생|장학금|모집인원|비교과|이벤트|교육과정|프로그램)$/.test(w));
    return score(b.title,b.passages.find(p=>p.postedAt)?.postedAt??"")>0 &&
      hits.join("").length>=4 && (hits.some(h=>h.length>=3)||hits.length>=2);
  }
  let preview:CampusInfoResult|undefined;
  const acceptComplete = select&&verifyBody?async (b:Bundle)=>{
    if(!exact(b))return false;
    preview=await verifyBody(b);
    return !!preview;
  }:undefined;
  const found=await campus.search(q,signal,q,{
    accepts,discoverTitles:accepts,discoveryScore:e=>score(e.title,e.posted),listCandidates:true,methodOnly:!!select,
    acceptsBody:acceptComplete,verifyCachedBody:acceptComplete,
    narrowTitles:entries=>{
      // Prefer the publishing institution to departmental cross-posts when tied.
      const priority=(e:typeof entries[number])=>score(e.title,e.posted)*10+
        ([-2,-3,1,2,3,4].includes(e.boardId)?1:0);
      const max=Math.max(...entries.map(priority));
      const revision=relevantChange(q,target.tokens,entries.filter(e=>priority(e)===max).map(e=>e.title));
      return e=>priority(e)===max||revision(e.title);
    },
  });
  signal.throwIfAborted();
  if(found.more||found.recentPosts?.some(p=>!p.bodyRead||
    (changed.test(p.title)&&!found.bundles.some(b=>b.url===p.url && b.title===p.title))))return;
  const direct=extractEventFacts(q,checkedAt,found.bundles,found.note);
  if(select&&found.bundles.length>1){
    const eligible=found.bundles.filter(exact);
    const max=Math.max(...eligible.map(b=>score(b.title,b.passages.find(p=>p.postedAt)?.postedAt??"")));
    const candidates=eligible.filter(b=>score(b.title,b.passages.find(p=>p.postedAt)?.postedAt??"")===max);
    const revision=relevantChange(q,target.tokens,candidates.map(b=>b.title));
    if(candidates.length&&!found.bundles.some(b=>revision(b.title))){
      const answer=singlePublication(q,checkedAt,candidates);
      if(answer&&(!missingSlots(answer).length||!direct||missingSlots(direct).length)){
        if(found.note?.includes("실시간 검색 응답"))answer.notes.push("일부 게시판은 저장된 자료를 사용했어요.");
        return answer;
      }
    }
  }
  if(select&&found.bundles.length===1&&found.recentPosts?.length===1&&
     found.recentPosts[0].url===found.bundles[0].url&&found.recentPosts[0].title===found.bundles[0].title){
    const b=found.bundles[0];
    if(exact(b)){
      const picked=preview?.sources[0]?.url===b.url&&preview.title===b.title?preview:await select(b,direct);
      if(picked){
        if(found.cacheOnly)picked.notes.push("최근 확인한 학교 목록과 저장된 공식 본문을 사용했어요.");
        else if(found.note?.includes("실시간 검색 응답"))picked.notes.push("일부 게시판은 저장된 자료를 사용했어요.");
        return picked;
      }
    }
  }
  return direct;
}

// Reusable when an agent has no usable answer. Limit extraction to the
// strongest matching title(s) and require agreement across equal matches.
export function extractEventFacts(q:string,checkedAt:string,bundles:Bundle[],note?:string):CampusInfoResult|undefined {
  const target=eventSearch(q,checkedAt);
  if(!target||risky.test(key(q))||changed.test(q)||isAdmissionsQuestion(q))return;
  const {score,guard,tokens}=target;
  const fields=requestedFacts(q);
  if(!fields.length)return;
  const scored=bundles.filter(b=>officialCampusUrl(b.url)&&guard.validBundle(b))
    .map(b=>({b,rank:score(b.title,b.passages[0]?.postedAt??"")})).filter(r=>r.rank>0);
  const best=Math.max(...scored.map(r=>r.rank));
  const candidates=scored.filter(r=>r.rank===best).map(r=>r.b).sort((a,b)=>
    campusPostingTime(b.passages[0].postedAt!)-campusPostingTime(a.passages[0].postedAt!));
  if(!candidates.length || candidates.some(b=>changed.test(b.title)))return;
  // An amendment elsewhere on the same board can share a short word.
  // Only discount that hit when a longer title phrase identifies the event
  // and the amendment has no distinctive word in common with it.
  const revision=relevantChange(q,tokens,candidates.map(b=>b.title));
  if(scored.some(r=>revision(r.b.title)))return;
  const answers=candidates.map(b=>{
    const first=b.passages.find(p=>p.kind==="official"&&!p.fileName&&!p.extraction&&p.url===b.url);
    if(!first || headerConflict({kind:"official",title:b.title,url:b.url,quote:first.text}))return;
    return matchedSections(q,b,fields,tokens);
  });
  const first=answers[0];
  if(!first?.sections.length || answers.some(a=>!a||JSON.stringify(a.sections.map(s=>s.text))!==JSON.stringify(first.sections.map(s=>s.text))))return;
  const b=candidates[0];
  const notes=["질문과 관련된 공식 공지의 문구를 그대로 보여드려요."];
  if(note?.includes("실시간 검색 응답"))notes.push("일부 게시판은 저장된 자료를 사용했어요.");
  if(first.missing.length)notes.push("공식 원문으로 확인하지 못한 항목이 있어요. "+first.missing.join(" · "));
  return {kind:"campus-info",title:b.title,question:q,format:"list",checkedAt,
    fieldChecks:fields.map(f=>({name:f.heading,state:first.sections.some(s=>s.heading.split(" · ").includes(f.heading))?"verified":"missing"})),
    sections:first.sections,notes,sources:[{label:b.title,url:b.url}]};
}
