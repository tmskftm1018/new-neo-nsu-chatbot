// Development-only observations, incompatible with the full-edition
// receipt and with desktop answer, index and bookmark interfaces.
import {createHash} from "node:crypto";
import {Worker} from "node:worker_threads";
import {publisherSensitiveText,validPublisherEditionApproval} from "./publisher-edition-proof.mts";
import type {PublisherEditionApproval} from "./publisher-edition-proof.mts";
import type {WindowRead} from "./publisher-window-worker.mts";
import {matchPublisherRow} from "./publisher-table-layout.mts";
import type {PositionedRun,RowSelector} from "./publisher-table-layout.mts";

export const publisherWindowLimits=Object.freeze({fileBytes:32*1024*1024,documentPages:2000,windowPages:8,
  sessionPages:24,sessionWindows:3,sessionMs:25_000,windowMs:12_000,pageCharacters:12_000,windowCharacters:48_000});
type Scope=Pick<PublisherEditionApproval,"publisher"|"kind"|"year"|"semester">&{mode:"fixed-edition"};
type Window={scope:Scope;start:number;end:number;tablePage?:number};
type PageState={page:number;state:"text"|"opaque"|"page-limit"|"window-limit"|"unreadable"|"restricted"};
type Receipt={
  id:string;trust:PublisherEditionApproval["trust"];scope:Scope;physicalPageCount:number;
  inspectedWindow:Readonly<{start:number;end:number}>;
  pages:readonly Readonly<PageState>[];sha256:string;observedAt:string;
  coverage:"partial-page-window";currentPolicy:"unverified";wholeDocumentClaims:"disabled";
};
type ReadResult={state:"partial-window";receipt:Receipt}|
  {state:"unapproved"|"outside-scope"|"invalid-window"|"file-limit"|"invalid-pdf"|"content-mismatch"|
    "timeout"|"session-limit"|"cancelled"|"busy"|"unreadable"|"cover-unverified"|"cover-mismatch"|
    "out-of-range"|"document-limit";physicalPageCount?:number};
type Excerpt={state:"page-excerpt";physicalPage:number;literal:string;pdf:string;publisherNotice:string;sha256:string;
  trust:PublisherEditionApproval["trust"];coverage:"partial-page-window";wholeDocumentClaims:"disabled";currentPolicy:"unverified"}|
  {state:"unverified-window"|"not-literal"|"page-unavailable"};
const digest=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex");
const key=(str:string)=>str.normalize("NFKC").replace(/\s+/g,"").trim();
const limits=publisherWindowLimits;

// Raw local decode, not evidence. Only the isolated native witness paths
// can request one page when the cover is opaque. Normal windows omit mode.
export async function decodePublisherNativeWindow(data:ArrayBuffer,start:number,end:number,tablePage:number|undefined,
  signal:AbortSignal,mode?:"inspect-opaque-cover"):Promise<WindowRead>{
  signal.throwIfAborted();
  const worker=new Worker(new URL("./publisher-window-worker.mts",import.meta.url),{
    workerData:{data,start,end,tablePage,mode},transferList:[data],execArgv:[],stdout:true,stderr:true,env:{},
    resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:32,stackSizeMb:4},
  });
  worker.stdout.resume();worker.stderr.resume();
  let remove=()=>{};
  try{
    return await new Promise<WindowRead>((resolve,reject)=>{
      const onAbort=()=>reject(signal.reason);
      remove=()=>signal.removeEventListener("abort",onAbort);
      signal.addEventListener("abort",onAbort,{once:true});
      worker.once("message",resolve);worker.once("error",reject);
      worker.once("exit",()=>reject(Error("PDF decoder stopped without a result")));
      signal.throwIfAborted();
    });
  }finally{remove();await worker.terminate();}
}

// The caller is a trusted developer/curator holding independent pinned
// approval, not a query/UI upload. SHA-256 alone never establishes authority.
export function makePublisherWindowReader(approved:readonly PublisherEditionApproval[],
  options:{timeoutMs?:number}={}){
  if(!approved.length||approved.length>8)throw Error("Window approval limit");
  const timeoutMs=options.timeoutMs??limits.windowMs;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>limits.windowMs)throw Error("Invalid decoder budget");
  const editions=new Map<string,Readonly<PublisherEditionApproval>>();
  for(const a of approved){
    if(!validPublisherEditionApproval(a)||editions.has(a.id))throw Error("Invalid edition approval");
    editions.set(a.id,Object.freeze({...a}));
  }
  const opened=new WeakMap<Receipt,{literals:ReadonlyMap<number,string>;
    layout?:{page:number;runs:readonly PositionedRun[]}}>();
  let windows=0,pages=0,spentMs=0,active=false;
  async function readWindow(id:string,bytes:Uint8Array,request:Window,signal:AbortSignal):Promise<ReadResult>{
    if(signal.aborted)return {state:"cancelled"};
    const a=editions.get(id);
    if(!a)return {state:"unapproved"};
    const {start,end,scope,tablePage}=request;
    if(!scope||scope.mode!=="fixed-edition"||scope.kind!==a.kind||scope.publisher!==a.publisher||
      scope.year!==a.year||scope.semester!==a.semester)return {state:"outside-scope"};
    const length=end-start+1;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start||end>limits.documentPages||
      length>limits.windowPages||tablePage!==undefined&&(!Number.isSafeInteger(tablePage)||tablePage<start||tablePage>end))return {state:"invalid-window"};
    if(active)return {state:"busy"};
    const physicalRead=length+Number(start>1); // include the independent cover read
    const remaining=Math.floor(limits.sessionMs-spentMs);
    if(windows>=limits.sessionWindows||pages+physicalRead>limits.sessionPages||remaining<1)return {state:"session-limit"};
    if(!(bytes instanceof Uint8Array))return {state:"invalid-pdf"};
    if(bytes.byteLength>limits.fileBytes)return {state:"file-limit"};

    // Hash an immutable internal copy before any worker or decoder exists.
    const copy=Uint8Array.from(bytes);
    if(digest(copy)!==a.sha256)return {state:"content-mismatch"};
    if(Buffer.from(copy.subarray(0,5)).toString("ascii")!=="%PDF-")return {state:"invalid-pdf"};
    const timeout=AbortSignal.timeout(Math.min(remaining,timeoutMs)), begin=performance.now();
    active=true;windows++;pages+=physicalRead;
    try{
      const result=await decodePublisherNativeWindow(copy.buffer,start,end,tablePage,AbortSignal.any([timeout,signal]));
      if(signal.aborted)return {state:"cancelled"};
      if(timeout.aborted)return {state:"timeout"};
      if(result.state!=="decoded")return result.state==="unreadable"?result:
        {state:result.state,physicalPageCount:result.pageCount};
      const physicalPageCount=result.pageCount;
      if(result.cover.page!==1||result.cover.state!=="text"||publisherSensitiveText.test(result.cover.text))
        return {state:"cover-unverified",physicalPageCount};
      if(!key(result.cover.text.slice(0,550)).includes(key(a.title)))return {state:"cover-mismatch",physicalPageCount};
      if(result.pages.length!==length||result.pages.some((page,i)=>page.page!==start+i))return {state:"unreadable"};
      const literals=new Map<number,string>();
      let layout:{page:number;runs:readonly PositionedRun[]}|undefined;
      const pageStates=result.pages.map((page):Readonly<PageState>=>{
        if(page.state!=="text")return Object.freeze({page:page.page,state:page.state});
        if(publisherSensitiveText.test(page.text))return Object.freeze({page:page.page,state:"restricted"});
        literals.set(page.page,page.text);
        if(page.page===tablePage&&page.positioned?.length)layout={page:page.page,runs:page.positioned};
        return Object.freeze({page:page.page,state:"text"});
      });
      const receipt:Receipt=Object.freeze({id,scope:Object.freeze({mode:"fixed-edition" as const,publisher:a.publisher,
        kind:a.kind,year:a.year,semester:a.semester}),trust:a.trust,sha256:a.sha256,
        observedAt:a.observedAt,physicalPageCount,inspectedWindow:Object.freeze({start,end}),
        pages:Object.freeze(pageStates),coverage:"partial-page-window",currentPolicy:"unverified",wholeDocumentClaims:"disabled"});
      opened.set(receipt,{literals,layout});
      return {state:"partial-window",receipt};
    }catch{
      return {state:signal.aborted?"cancelled":timeout.aborted?"timeout":"unreadable"};
    }finally{spentMs+=performance.now()-begin;active=false;}
  }
  function excerpt(receipt:Receipt,pick:{page:number;quote:string}):Excerpt{
    const rows=opened.get(receipt);
    if(!rows)return {state:"unverified-window"};
    const text=rows.literals.get(pick.page), quote=pick.quote;
    if(!text)return {state:"page-unavailable"};
    if(!quote||quote.length>280||quote!==quote.trim()||!text.includes(quote))return {state:"not-literal"};
    const a=editions.get(receipt.id)!;
    return {state:"page-excerpt",physicalPage:pick.page,literal:quote,pdf:a.pdf,publisherNotice:a.parent,
      sha256:a.sha256,trust:a.trust,coverage:"partial-page-window",wholeDocumentClaims:"disabled",currentPolicy:"unverified"};
  }
  function tableRow(receipt:Receipt,pick:RowSelector&{page:number}){
    const observation=opened.get(receipt);
    if(!observation)return {state:"unverified-window" as const};
    if(!observation.layout||observation.layout.page!==pick.page)return {state:"layout-unavailable" as const};
    const row=matchPublisherRow(observation.layout.runs,pick);
    if(!row)return {state:"ambiguous-table" as const};
    const a=editions.get(receipt.id)!;
    return {state:"positioned-row-observation" as const,physicalPage:pick.page,section:row.section,
      rowKey:row.rowKey,rowBaseline:row.rowBaseline,cells:row.cells,pdf:a.pdf,publisherNotice:a.parent,
      sha256:a.sha256,trust:a.trust,coverage:receipt.coverage,wholeDocumentClaims:receipt.wholeDocumentClaims,
      currentPolicy:receipt.currentPolicy};
  }
  return {readWindow,excerpt,tableRow};
}
