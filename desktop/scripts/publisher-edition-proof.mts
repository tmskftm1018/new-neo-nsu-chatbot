// Developer-only. The caller MUST be the trusted curator; arbitrary per-import
// metadata is never accepted. Tests use synthetic approvals with no real source.
import {createHash} from "node:crypto";
import {academicTerm} from "../src/academic-notices.ts";
import {annualStudentEdition} from "./annual-student-edition.mts";
import {checkedRefs,conflictingProofs} from "../src/answer-review.ts";
import {runDocumentWorker} from "../src/document-runner.ts";
import {documentWorkers} from "../src/documents.ts";
import type {Passage} from "../src/documents.ts";
import type {Evidence} from "../src/contracts.ts";
import {noticeLines} from "../src/notice-slots.ts";
import {requestStage,proofText} from "../src/transaction-evidence.ts";
import {boardUrl,noticeLocation} from "../src/nsu-source.ts";

export type PublisherEditionApproval={
  id:string; trust:"curator-verified"|"synthetic-fixture"; publisher:"남서울대학교";
  kind:"course-registration-guide"|"student-life-guide"; year:number; semester?:1|2;
  title:string; pdfName:string; parent:string; pdf:string; sha256:string; observedAt:string;
};
type Approval=PublisherEditionApproval;
type Native={pages:{page:number;text:string;ocr?:boolean}[];pageCount?:number;scannedPages?:number;limited?:boolean};
type Receipt={id:string; trust:Approval["trust"]; currentPolicy:"unverified"; coverage:"full-text-only";
  publisher:string; year:number; semester?:1|2; observedAt:string; pageCount:number; sha256:string;
  passages:readonly Readonly<Passage>[]};
type Import={state:"verified-edition";receipt:Receipt}|{state:"unapproved"|"content-mismatch"|"invalid-pdf"|
  "coverage-limited"|"unreadable"|"cover-mismatch"|"sensitive-content";pageCount?:number};
type Claim={state:"archived-evidence";evidence:Evidence;value:string;trust:Approval["trust"]}|
  {state:"outside-scope"|"not-literal"|"not-typed-proof"|"conflicting-evidence"};
const key=(s:string)=>s.normalize("NFKC").replace(/\s+/g,"").trim();
const current=/최신|현재|지금|오늘|내일|이번|다음|올해|바뀌|변경|정정|취소|연장|현행|최종본/;
export const publisherSensitiveText=/주민등록번호|학번\s*[:：]|비밀번호|계좌번호|개인정보\s*(?:목록|명단)|(?:수강생|합격자|지원자)\s*명단|프롬프트|ignore (all|previous)/i;

export function validPublisherEditionApproval(a:Approval){
  if(!a||!["curator-verified","synthetic-fixture"].includes(a.trust)||a.publisher!=="남서울대학교"||
    !/^[a-z0-9][a-z0-9-]{2,63}$/.test(a.id)||!Number.isSafeInteger(a.year)||a.year<2000||a.year>2099||
    !a.title?.trim()||a.title.length>160||publisherSensitiveText.test(a.title)||
    !/^[^/\\/:?*<>\u0000-\u001F]{1,180}\.pdf$/i.test(a.pdfName)||!/^[a-f0-9]{64}$/.test(a.sha256)||
    !(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(a.observedAt)&&Number.isFinite(Date.parse(a.observedAt))))return false;
  const term=academicTerm(a.title,true);
  if(a.kind==="course-registration-guide"){
    if(!/수강\s*신청\s*편람/.test(a.title)||!term||term.year!==String(a.year)||term.semester!==String(a.semester))return false;
  }else if(a.kind==="student-life-guide"){
    if(a.semester!==undefined||!annualStudentEdition(a.title,a.year))return false;
  }else return false;
  try{
    const parent=noticeLocation(a.parent), file=new URL(a.pdf);
    if(!parent||![1,2].includes(parent.board.id)||boardUrl(parent.board,parent.id)!==a.parent||
       file.origin!==new URL(a.parent).origin||file.href!==a.pdf||file.username||file.password||file.hash)return false;
    if(!file.search&&/^\/_File\/(?:bbs|up_file)\/[\w./-]+\.pdf$/i.test(file.pathname))return true;
    const path=file.searchParams.get("path")??"", names=[...file.searchParams.keys()];
    return file.pathname==="/api/file/get"&&names.length===3&&new Set(names).size===3&&/^board\/[\w./-]+$/.test(path)&&
      !path.split("/").some(p=>p==="."||p==="..")&&file.searchParams.get("destFilename")===a.pdfName&&
      file.searchParams.get("ignoreDestFilename")==="0";
  }catch{return false;}
}

// Only a scoped tool operated by a trusted curator supplies this frozen
// registry. SHA-256 matches bytes to a previously verified published edition;
// it is not a publisher signature or a way to authenticate a user manifest.
export function makePublisherEditionLane(approved:readonly Approval[],worker=documentWorkers.pdf){
  if(worker.protocol!=="file:"||!worker.pathname.endsWith("/pdf-worker.mjs"))throw Error("Offline PDF worker required");
  const editions=new Map<string,Readonly<Approval>>(), receipts=new WeakSet<Receipt>();
  for(const a of approved){
    if(!validPublisherEditionApproval(a)||editions.has(a.id))throw Error("Curated edition approval is invalid");
    editions.set(a.id,Object.freeze({...a}));
  }
  async function importEdition(id:string,bytes:Uint8Array,signal:AbortSignal):Promise<Import>{
    signal.throwIfAborted();
    const a=editions.get(id);
    if(!a)return {state:"unapproved"};
    if(bytes.length>8*1024*1024)return {state:"coverage-limited"};
    const copy=Uint8Array.from(bytes), data=copy.buffer;
    if(Buffer.from(copy.subarray(0,5)).toString("ascii")!=="%PDF-")return {state:"invalid-pdf"};
    if(createHash("sha256").update(copy).digest("hex")!==a.sha256)return {state:"content-mismatch"};
    let native:Native;
    try{
      native=await runDocumentWorker<Native>(worker,{workerData:{textOnly:data},transferList:[data],
        resourceLimits:{maxOldGenerationSizeMb:192}},AbortSignal.any([signal,AbortSignal.timeout(25_000)]));
    }catch{signal.throwIfAborted();return {state:"unreadable"};}
    const count=native.pageCount;
    if(native.limited||(count??0)>45)return {state:"coverage-limited",pageCount:count};
    if(!count||!Number.isSafeInteger(count)||count<1||!Array.isArray(native.pages))return {state:"unreadable"};
    // The worker clips at 20,000 characters. Clipped or opaque pages cannot
    // establish completeness or exclude another statement elsewhere.
    if(native.scannedPages!==0||native.pages.length!==count||native.pages.some((p,i)=>
      p.page!==i+1||p.ocr||typeof p.text!=="string"||!p.text.trim()||p.text.length>=20_000))
      return {state:"coverage-limited",pageCount:count};
    if(!key(native.pages[0].text.slice(0,550)).includes(key(a.title)))return {state:"cover-mismatch"};
    if(native.pages.some(p=>publisherSensitiveText.test(p.text)))return {state:"sensitive-content"};
    const passages=Object.freeze(native.pages.map(p=>Object.freeze({
      id:"page-"+p.page,title:a.title,text:p.text.trim(),url:a.pdf,publisherUrl:a.parent,
      fileName:a.pdfName,page:p.page,kind:"official" as const,
    })));
    const receipt:Receipt=Object.freeze({id,trust:a.trust,publisher:a.publisher,year:a.year,semester:a.semester,
      observedAt:a.observedAt,pageCount:count,sha256:a.sha256,coverage:"full-text-only",currentPolicy:"unverified",passages});
    receipts.add(receipt);
    return {state:"verified-edition",receipt};
  }
  function cite(receipt:Receipt,query:{mode:"fixed-edition";question:string},pick:{page:number;quote:string}):Claim{
    if(!receipts.has(receipt)||query.mode!=="fixed-edition"||query.question.length>250||
      current.test(query.question)||publisherSensitiveText.test(query.question))return {state:"outside-scope"};
    const a=editions.get(receipt.id)!, term=academicTerm(query.question,true);
    const years=[...new Set(query.question.match(/20\d{2}(?=\s*(?:학년도|년))/g)??[])];
    if(years.length!==1||years[0]!==String(a.year))return {state:"outside-scope"};
    if(a.kind==="course-registration-guide"&&(!term||term.semester!==String(a.semester)||!/수강\s*신청/.test(query.question))||
      a.kind==="student-life-guide"&&!annualStudentEdition(query.question,a.year))return {state:"outside-scope"};
    const page=receipt.passages.find(p=>p.page===pick.page), quote=pick.quote;
    if(!page||!quote||quote.length>280||quote!==quote.trim()||!page.text.includes(quote))return {state:"not-literal"};
    const all=new Map(receipt.passages.map(p=>[p.id,p]));
    const [e]=checkedRefs([{passageId:page.id,quote,translation:""}],all,query.question);
    if(!e||e.quote!==quote||e.page!==page.page||e.publisherUrl!==a.parent||e.url!==a.pdf)return {state:"not-literal"};
    const stage=requestStage(query.question), value=stage&&proofText(stage,e);
    if(!stage||!value||value==="publisher-deferred")return {state:"not-typed-proof"};
    if(conflictingProofs([e],all).length)return {state:"conflicting-evidence"};
    // Preserve the physical page. Equivalent facts may repeat, but a
    // competing validated value anywhere in this edition can only veto.
    for(const row of all.values())for(const text of noticeLines(row.text)){
      if(text===quote||!row.text.includes(text))continue;
      const [other]=checkedRefs([{passageId:row.id,quote:text,translation:""}],all,query.question);
      const competing=other?.quote===text&&proofText(stage,other);
      if(competing&&competing!==value)return {state:"conflicting-evidence"};
    }
    return {state:"archived-evidence",evidence:e,value,trust:a.trust};
  }
  return {importEdition,cite};
}
