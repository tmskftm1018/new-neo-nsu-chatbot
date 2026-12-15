import type { CampusCatalog } from "./campus-catalog.ts";
import { htmlBoards } from "./campus-html-boards.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { admissionTypesIn, officialCampusUrl } from "./campus-info-sources.ts";
import type { CampusInfoResult, Evidence } from "./contracts.ts";
import type { Bundle, Passage } from "./documents.ts";
import type { Investigation } from "./investigation.ts";

const plan=/시행\s*계획|전형\s*계획|기본\s*계획|모집\s*계획/;
const finalGuide=/모집\s*요강|최종\s*요강/;
const statusQuestion=/공개\s*(?:여부|일(?:자|정)?|돼|됐|되었|되나|될|했|하나|한다|예정|인지)|게시\s*(?:됐|되었|했|일|예정)|출간|(?:언제|아직|이미).{0,10}(?:나왔|나와|올라왔|발표|게시|공개)|(?:발표|나왔).{0,10}(?:했|됐|언제|예정)/;
const materialQuestion=/원서\s*접수|시험일|접수\s*(?:기간|시작|마감)|제출\s*(?:서류|기간)|지원\s*자격|전형\s*방법|합격자|면접|반영|선발\s*인원|지원\s*조건|수수료/;
const postedSignal=/공개(?!\s*(?:예정|여부|할|일정))|게시(?!\s*(?:예정|할))|배포(?!\s*예정)/;
const revision=/정정|수정|변경|재공고|개정/;
const pending=/미공개|공개되지\s*않|공개하지\s*않|게시되지\s*않|공개할\s*예정|공개\s*예정|추후.{0,24}(?:공개|게시)|별도.{0,24}(?:공개|게시)/;
const falseScope=/박람회|설명회|상담|서식|양식|입시\s*결과|경쟁률|학부모|시행계획.{0,12}변경\s*의견/;
const admissionBoard=htmlBoards.find(b=>b.format==="admission")!;
const years=(t:string)=>[...new Set([...t.matchAll(/(?<!\d)(20\d{2})\s*(?:학년도|년도|년(?![가-힣]))/g)].map(m=>m[1]))];

export function admissionArchiveScope(question:string){
  const explicitYears=years(question);
  const types=admissionTypesIn(question);
  if(explicitYears.length!==1||types.length>1||/비교|뭐가\s*달라|차이/.test(question))return;
  const preliminary=plan.test(question);
  const final=finalGuide.test(question);
  if(preliminary===final||(!types.length&&final))return;
  const year=explicitYears[0];
  const track=types[0];
  const kind=preliminary?"시행계획":"모집요강";
  const asksStatus=statusQuestion.test(question)&&!materialQuestion.test(question);
  const asksOriginalDate=/언제|공개일|게시일|며칠|날짜/.test(question)&&!revision.test(question);
  const acceptsTitle=(title:string)=>{
    if(!years(title).includes(year)||falseScope.test(title))return false;
    const titleYears=years(title);
    if(titleYears.length!==1)return false;
    const actual=admissionTypesIn(title);
    if(track && (actual.length!==1||actual[0]!==track))return false;
    if(preliminary)return plan.test(title)&&!finalGuide.test(title);
    return finalGuide.test(title)&&!plan.test(title);
  };
  return {year,track,kind,asksStatus,asksOriginalDate,acceptsTitle,
    label:[year+"학년도",track,kind].filter(Boolean).join(" ")};
}
export type AdmissionArchiveScope=NonNullable<ReturnType<typeof admissionArchiveScope>>;

function officialRows(bundle:Bundle){
  return bundle.passages.filter(row=>row.kind==="official"&&!row.extraction&&row.url&&officialCampusUrl(row.url)&&
    (row.url===bundle.url||Boolean(row.publisherUrl===bundle.url&&row.page)));
}
export async function archivedAdmissionNotices(
  scope:AdmissionArchiveScope,catalog:Pick<CampusCatalog,"search">,signal:AbortSignal,checkedAt:string,run?:Investigation,
){
  const cutoff=Date.parse(checkedAt);
  const accepts=({title,posted}:{title:string;posted:string})=>scope.acceptsTitle(title)&&campusPostingTime(posted)<=cutoff;
  const query="입학처 "+scope.label;
  const options={boardIds:[admissionBoard.id],accepts,listCandidates:true,run};
  const found=await catalog.search(query,signal,query,{...options,keyword:scope.kind});
  const scoped=(b:Bundle)=>officialCampusUrl(b.url)&&scope.acceptsTitle(b.title)&&officialRows(b).length;
  const regular=found.bundles.filter(scoped);
  if(regular.length||found.more||(run&&!run.reserve("공지",["입학처 보관 공지"])))return regular;
  signal.throwIfAborted();
  const previous=await catalog.search(query,signal,query,{...options,keyword:scope.year+"학년도"});
  return previous.bundles.filter(scoped);
}

function quoteOf(row:Passage,title:string,postedAt?:string,quote?:string):Evidence{
  return {kind:"official",title,url:row.url,publisherUrl:row.publisherUrl,fileName:row.fileName,page:row.page,
    externalPdf:row.externalPdf,postedAt,quote:quote??title};
}
const display=(date:string)=>date.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1년 $2월 $3일");

export function admissionPublicationAnswer(scope:AdmissionArchiveScope,question:string,checkedAt:string,archives:Bundle[],guides:Bundle[]):CampusInfoResult{
  const result:CampusInfoResult={kind:"campus-info",title:scope.label,question,checkedAt,format:"list",sections:[],notes:[],sources:[]};
  const cutoff=Date.parse(checkedAt);
  const statusRecords=archives.flatMap(bundle=>{
    if(!scope.acceptsTitle(bundle.title)||!officialCampusUrl(bundle.url))return [];
    const body=officialRows(bundle).find(p=>p.url===bundle.url&&!p.fileName);
    const date=body?.postedAt?.slice(0,10);
    if(!body||!date||!(/^\d{4}-\d\d-\d\d$/.test(date))||!(campusPostingTime(body.postedAt!)<=cutoff))return [];
    const lines=officialRows(bundle).filter(p=>p.url===bundle.url&&!p.fileName).flatMap(p=>
      p.text.split(/\n+|(?<=[.!?])\s+/).map(s=>s.trim()).filter(s=>s.length>=12&&s.length<=230&&pending.test(s)&&
        (scope.kind==="모집요강"?finalGuide:plan).test(s)&&years(s).every(y=>y===scope.year)&&
        admissionTypesIn(s).every(t=>!scope.track||t===scope.track)).map(text=>({row:p,text})));
    // Generic "detailed interview schedules will follow" is not a statement
    // that the guide itself is unpublished. Require the named document in
    // the same whole line; when given both signals, prefer the explicit state.
    const none=lines.length===1?lines[0]:undefined;
    if(pending.test(bundle.title)||none){
      if(!none)return [];
      return [{bundle,date,posted:false,proof:quoteOf(none.row,bundle.title,body.postedAt,none.text)}];
    }
    const explicitRelease=postedSignal.test(bundle.title)||
      (scope.kind==="시행계획"&&/안내/.test(bundle.title))||
      (finalGuide.test(body.text)&&postedSignal.test(body.text)&&!pending.test(body.text));
    if(!explicitRelease)return [];
    return [{bundle,date,posted:true,proof:quoteOf(body,bundle.title,body.postedAt)}];
  });
  const positives=statusRecords.filter(x=>x.posted&&(!scope.asksOriginalDate||!revision.test(x.bundle.title)))
    .sort((a,b)=>b.date.localeCompare(a.date));
  const [verified]=positives;
  const newestPending=statusRecords.filter(x=>!x.posted).sort((a,b)=>b.date.localeCompare(a.date))[0];
  if(verified&&(!newestPending||newestPending.date<verified.date)){
    result.sections.push({heading:"공식 공개 공지",text:"입학처 공개 공지의 게시일은 "+display(verified.date)+"입니다.",evidence:[verified.proof]});
    result.sources.push({url:verified.bundle.url,label:verified.bundle.title});
    return result;
  }
  if(!verified&&newestPending){
    result.sections.push({heading:"공식 공지의 공개 안내",text:newestPending.proof.quote,evidence:[newestPending.proof]});
    result.sources.push({url:newestPending.bundle.url,label:newestPending.bundle.title});
    return result;
  }
  if(!scope.asksOriginalDate&&!newestPending){
    // A same-scope readable PDF can establish that a document is accessible,
    // but it cannot by itself tell when it was published.
    const available=guides.find(g=>scope.acceptsTitle(g.title)&&officialCampusUrl(g.url)&&
      officialRows(g).some(p=>p.page&&p.publisherUrl===g.url));
    if(available){
      const p=officialRows(available).find(p=>p.page&&p.publisherUrl===available.url)!;
      result.sections.push({heading:"공식 자료 열람",text:"요청하신 공식 자료를 열람할 수 있어요. 처음 공개한 날짜는 확인하지 못했어요.",
        evidence:[quoteOf(p,available.title,undefined,p.text.slice(0,180).trimEnd())]});
      result.sources.push({url:available.url,label:available.title});
      return result;
    }
  }
  result.notes.push("지정된 학년도와 전형의 공식 공개 여부를 확인하지 못했어요.");
  return result;
}
