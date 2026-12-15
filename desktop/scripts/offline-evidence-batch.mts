import {bindLocalEditionForDevelopment} from "../src/local-edition-action.ts";
// Development-only batch over independently curated local editions. No
// persistence, transport, HTTP/UI wiring, file discovery or provider.
import {createHash} from "node:crypto";
import {academicTerm} from "../src/academic-notices.ts";
import {makePublisherEditionLane} from "./publisher-edition-proof.mts";
import {annualStudentEdition} from "./annual-student-edition.mts";
import {noticeLocation} from "../src/nsu-source.ts";
import {noticeLines} from "../src/notice-slots.ts";
import {proofText,requestStage} from "../src/transaction-evidence.ts";
import {coversUnifiedIntent} from "../src/unified-preflight.ts";

type Approved=Parameters<typeof makePublisherEditionLane>[0][number];
type Lane=ReturnType<typeof makePublisherEditionLane>;
type Receipt=Extract<Awaited<ReturnType<Lane["importEdition"]>>,{state:"verified-edition"}>["receipt"];
type Input={kind:"pdf";approvedId:string;bytes:Uint8Array}|{kind:"native-html";approvedId:string};
type Scope=Pick<Approved,"publisher"|"kind"|"year"|"semester">;
type ItemState="added"|"reused"|"unsupported-receipt"|"unapproved"|"invalid-bytes"|"index-cap"|
  "content-mismatch"|"invalid-pdf"|"coverage-limited"|"unreadable"|"cover-mismatch"|"sensitive-content";
type Built={state:"processed";handle:object;items:ReadonlyArray<{state:ItemState;pageCount?:number}>}|
  {state:"batch-limited"|"busy"};
type Source={publisher:string; origin:string;boardId:number;parent:string;pdf:string;sha256:string;observedAt:string};
type Indexed={
  receipt:Receipt;scope:Scope;source:Source;
  rows:readonly {page:number;quote:string}[];owners:Set<object>;
};
type Request={
  scope:Scope; mode:"fixed-edition"; question:string;
  original?:{parent:string;pdf:string;sha256?:string};
};
type Answer={
  state:"archived-evidence";source:Source;scope:Scope;value:string;
  proof:Extract<ReturnType<Lane["cite"]>,{state:"archived-evidence"}>["evidence"];
  trust:Approved["trust"];currentPolicy:"unverified";
}|{state:"outside-scope"|"not-indexed"|"source-ambiguous"|"historical-version-ambiguous"|
     "unsupported-query"|"no-verified-field"|"conflicting-evidence"};

const digest=(data:Uint8Array)=>createHash("sha256").update(data).digest("hex");
const sourceIdentity=(a:Approved)=>JSON.stringify([a.publisher,a.kind,a.year,a.semester??null,a.parent,a.pdf]);
const exactIdentity=(a:Approved)=>JSON.stringify([sourceIdentity(a),a.sha256,a.title,a.pdfName,a.trust]);
const scopeEqual=(a:Scope,b:Scope)=>a.publisher===b.publisher&&a.kind===b.kind&&a.year===b.year&&a.semester===b.semester;
const maxBatchItems=8,maxBatchBytes=24*1024*1024,maxDocs=16,maxRows=1600,maxBatches=32;
const current=/최신|현재|지금|오늘|내일|이번|다음|올해|바뀌|변경|정정|취소|연장|현행|최종본/;

export function makeOfflineEvidenceBatch(approvals:readonly Approved[],worker?:URL){
  if(approvals.length>32)throw Error("Exceeds bounded developer registry");
  const lane=makePublisherEditionLane(approvals,worker);
  const declared=new Map(approvals.map(a=>[a.id,Object.freeze({...a})]));
  const records=new Map<string,Indexed>();
  const batches=new Map<object,Set<string>>();
  let processing=false;

  function counts(){
    const docs=[...records.values()];
    return {editions:docs.length,sources:new Set(docs.map(d=>d.source.parent+"\n"+d.source.pdf)).size,
      pages:docs.reduce((n,d)=>n+d.receipt.pageCount,0),literalRows:docs.reduce((n,d)=>n+d.rows.length,0)};
  }
  async function batch(items:readonly Input[],signal:AbortSignal):Promise<Built>{
    signal.throwIfAborted();
    if(processing)return {state:"busy"};
    if(!items.length||items.length>maxBatchItems||batches.size>=maxBatches||items.reduce((n,i)=>n+(i.kind==="pdf"&&i.bytes instanceof Uint8Array?i.bytes.byteLength:0),0)>maxBatchBytes)
      return {state:"batch-limited"};
    // Stage in isolation. Cancellation publishes nothing, and a bad input
    // never updates an established document or de-authorizes another.
    processing=true;
    try{
      const handle={}, pending=new Map<string,Indexed>(), related=new Set<string>();
      const reports:{state:ItemState;pageCount?:number}[]=[];
      for(const item of items){
        signal.throwIfAborted();
        if(item.kind!=="pdf"){reports.push({state:"unsupported-receipt"});continue;}
        const a=declared.get(item.approvedId);
        if(!a){reports.push({state:"unapproved"});continue;}
        if(!(item.bytes instanceof Uint8Array)){reports.push({state:"invalid-bytes"});continue;}
        if(item.bytes.byteLength>8*1024*1024){reports.push({state:"coverage-limited"});continue;}
        // Check exact bytes before admitting a duplicate, even for a known ID.
        if(digest(item.bytes)!==a.sha256){reports.push({state:"content-mismatch"});continue;}
        const k=exactIdentity(a), prior=records.get(k)??pending.get(k);
        if(prior){
          related.add(k);
          reports.push({state:"reused",pageCount:prior.receipt.pageCount});
          continue;
        }
        if(records.size+pending.size>=maxDocs){reports.push({state:"index-cap"});continue;}
        const verified=await lane.importEdition(item.approvedId,item.bytes,signal);
        if(verified.state!=="verified-edition"){reports.push(verified);continue;}
        const receipt=verified.receipt, owner=noticeLocation(a.parent);
        if(!owner){reports.push({state:"unapproved"});continue;}
        const rows:{page:number;quote:string}[]=[];
        let overflow=false;
        for(const p of receipt.passages){
          if(!p.page)continue;
          const atoms=p.text.length<=280?[p.text,...noticeLines(p.text)]:noticeLines(p.text);
          for(const quote of new Set(atoms)){
            if(quote.length<8||quote.length>280||!p.text.includes(quote))continue;
            if(rows.length>=maxRows){overflow=true;break;}
            rows.push(Object.freeze({page:p.page,quote}));
          }
          if(overflow)break;
        }
        if(overflow){reports.push({state:"index-cap"});continue;} // never certify a truncated conflict index
        const scope=Object.freeze({publisher:a.publisher,kind:a.kind,year:a.year,semester:a.semester});
        const source=Object.freeze({publisher:a.publisher,origin:new URL(a.parent).origin,boardId:owner.board.id,
          parent:a.parent,pdf:a.pdf,sha256:receipt.sha256,observedAt:receipt.observedAt});
        pending.set(k,{receipt,scope,source,rows:Object.freeze(rows),owners:new Set()});
        related.add(k);
        reports.push({state:"added",pageCount:receipt.pageCount});
      }
      signal.throwIfAborted();
      for(const [k,doc] of pending)records.set(k,doc);
      for(const k of related)records.get(k)?.owners.add(handle);
      batches.set(handle,related);
      return {state:"processed",handle,items:reports};
    }finally{processing=false;}
  }
  function rollback(handle:object){
    if(processing||!batches.has(handle))return false;
    for(const key of batches.get(handle)!){
      const doc=records.get(key);
      if(!doc)continue;
      doc.owners.delete(handle);
      if(!doc.owners.size)records.delete(key);
    }
    batches.delete(handle);
    return true;
  }
  function query(req:Request):Answer{
    const {scope,original}=req;
    if(req.mode!=="fixed-edition"||req.question.length>250||current.test(req.question)||
      !Number.isSafeInteger(scope.year)||scope.publisher!=="남서울대학교"||
      !["course-registration-guide","student-life-guide"].includes(scope.kind)||
      scope.kind==="course-registration-guide"&&![1,2].includes(scope.semester??0)||
      scope.kind==="student-life-guide"&&scope.semester!==undefined)return {state:"outside-scope"};
    const years=[...new Set(req.question.match(/20\d{2}(?=\s*(?:학년도|년))/g)??[])];
    const term=academicTerm(req.question,true);
    if(years.length!==1||years[0]!==String(scope.year)||
      scope.kind==="course-registration-guide"&&(!term||term.semester!==String(scope.semester)||!/수강\s*신청/.test(req.question))||
      scope.kind==="student-life-guide"&&!annualStudentEdition(req.question,scope.year))return {state:"outside-scope"};
    const stage=requestStage(req.question);
    if(!stage||stage.flags.status||
      !coversUnifiedIntent(req.question,"academic-stage",[{id:"stage-date",kind:"stage-date",label:stage.label}]))
      return {state:"unsupported-query"};
    const visible=[...records.values()].filter(d=>scopeEqual(d.scope,scope)&&
      (!original||d.source.parent===original.parent&&d.source.pdf===original.pdf&&
      (!original.sha256||d.source.sha256===original.sha256)));
    if(!visible.length)return {state:"not-indexed"};
    if(visible.length>1){
      const sources=new Set(visible.map(d=>d.source.parent+"\n"+d.source.pdf));
      const versions=new Set(visible.map(d=>d.source.sha256));
      return {state:sources.size===1&&versions.size>1?"historical-version-ambiguous":"source-ambiguous"};
    }
    const doc=visible[0];
    const candidates=doc.rows.flatMap(row=>{
      const perPage={kind:"official" as const,title:doc.receipt.passages[0].title,quote:row.quote};
      const typed=proofText(stage,perPage);
      return typed&&typed!=="publisher-deferred"?[{...row,typed}]:[];
    });
    // Bounded attempts only; ambiguity never falls back to a different source.
    const verified=new Map<string,Extract<ReturnType<Lane["cite"]>,{state:"archived-evidence"}>>();
    for(const pick of candidates.slice(0,12)){
      const value=lane.cite(doc.receipt,req,pick);
      if(value.state==="conflicting-evidence")return {state:"conflicting-evidence"};
      if(value.state==="outside-scope")return {state:"outside-scope"};
      if(value.state==="archived-evidence"&&!verified.has(value.value))verified.set(value.value,value);
    }
    if(verified.size>1)return {state:"conflicting-evidence"};
    // If an unexamined candidate yields a potentially different role value,
    // don't hide the unresolved ambiguity under an arbitrary page cutoff.
    const claim=verified.values().next().value;
    if(!claim||candidates.slice(12).some(p=>p.typed!==claim.value))return {state:"no-verified-field"};
    return {state:"archived-evidence",source:doc.source,scope:doc.scope,value:claim.value,
      proof:claim.evidence,trust:claim.trust,currentPolicy:"unverified"};
  }
  // Only indexed, already verified versions; never export literal passages,
  // file paths or source URLs to the bookmark manifest.
  function bookmarkPins(){
    return [...records.values()].map(d=>({id:d.receipt.id,sha256:d.receipt.sha256}))
      .sort((a,b)=>a.id.localeCompare(b.id,"en"));
  }
  const desktopCapability=(trace?:Parameters<typeof bindLocalEditionForDevelopment>[1])=>
    bindLocalEditionForDevelopment(query,trace);
  return {batch,counts,rollback,query,bookmarkPins,desktopCapability};
}
