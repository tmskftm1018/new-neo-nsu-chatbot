// Isolated operator QA only. Not imported by any production entry or renderer.
import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat,open,realpath} from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import {syncBuiltinESMExports} from "node:module";
import {isAbsolute,join,relative,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {isMainThread,parentPort,workerData,Worker} from "node:worker_threads";
import {z} from "zod";
import {createActions} from "../src/actions.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";
import type {HistoryItem} from "../src/contracts.ts";
import type {Reader} from "../src/documents.ts";
import type {LocalEditionCapability} from "../src/local-edition-action.ts";
import {makeOfflineEvidenceBatch} from "./offline-evidence-batch.mts";

const pin=z.string().regex(/^[a-f0-9]{64}$/);
const trust=z.enum(["curator-verified","synthetic-fixture"]);
const id=z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/).refine(v=>!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(v));
const approvals=z.object({schema:z.literal(1),editions:z.array(z.object({
  id,trust,publisher:z.literal("남서울대학교"),kind:z.enum(["course-registration-guide","student-life-guide"]),
  year:z.number().int().min(2000).max(2099),semester:z.union([z.literal(1),z.literal(2)]).optional(),
  title:z.string().max(160),pdfName:z.string().max(184),parent:z.string().max(2048),pdf:z.string().max(2048),
  sha256:pin,observedAt:z.string().max(24),
}).strict()).min(1).max(8)}).strict();
const count=z.number().int().min(0).max(1600);
const report=z.object({
  state:z.enum(["invalid-arguments","registry-unreadable","registry-pin-mismatch","registry-invalid",
    "originals-directory-invalid","intake-incomplete","ready","qa-failed"]),
  registered:count,verified:count,pages:count,proofs:count,
  decision:z.enum(["not-run","outside-scope","not-indexed","source-ambiguous","historical-version-ambiguous",
    "unsupported-query","no-verified-field","conflicting-evidence","archived-evidence","invalid-proof"]),
  comparison:z.enum(["not-run","proof-added","no-proof-in-either"]),
  link:z.enum(["not-run","page-authorized","unexpected"]),
  transportAttempts:count,providerAttempts:count,credentialAttempts:count,
  intake:z.enum(["not-run","verified","missing-or-unsafe-original","original-limit","content-rejected"]),
}).strict();
type Report=z.infer<typeof report>;
const empty=(state:Report["state"]):Report=>({state,registered:0,verified:0,pages:0,proofs:0,decision:"not-run",
  comparison:"not-run",link:"not-run",transportAttempts:0,providerAttempts:0,credentialAttempts:0,intake:"not-run"});
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const cap=8*1024*1024, maxTotal=24*1024*1024;
const flags=["--registry","--registry-sha256","--originals","--trust","--year","--semester"] as const;

function argumentsFor(args:readonly string[]){
  if(args.length!==flags.length*2)return;
  const map=new Map<string,string>();
  for(let i=0;i<args.length;i+=2){
    const key=args[i], value=args[i+1];
    if(!flags.some(f=>f===key)||map.has(key)||!value||value.length>4096||value.startsWith("--"))return;
    map.set(key,value);
  }
  const approvedTrust=trust.safeParse(map.get("--trust")), sha256=pin.safeParse(map.get("--registry-sha256"));
  const year=map.get("--year")!, semester=map.get("--semester")!;
  if(!approvedTrust.success||!sha256.success||!/^20\d\d$/.test(year)||!["1","2"].includes(semester))return;
  const registry=localPath(map.get("--registry")!), originals=localPath(map.get("--originals")!);
  if(!registry||!originals)return;
  const rel=relative(originals,registry);
  if(rel!==".."&&!rel.startsWith(".."+sep)&&!isAbsolute(rel))return;
  return {registry,sha256:sha256.data,originals,trust:approvedTrust.data,year,semester};
}
function localPath(value:string){
  if(!isAbsolute(value)||/[\u0000-\u001f]/.test(value))return;
  // No UNC/server, NT device, stream or drive-relative Windows path.
  if(process.platform==="win32"&&(!/^[a-z]:[\\/]/i.test(value)||value.slice(2).includes(":")))return;
  return resolve(value);
}
const samePath=(a:string,b:string)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;

async function regularBytes(filename:string,maximum:number):Promise<Buffer|"limit"|undefined>{
  try{
    const before=await lstat(filename);
    if(!before.isFile()||before.isSymbolicLink()||!samePath(await realpath(filename),filename))return;
    if(before.size>maximum)return "limit";
    const file=await open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const opened=await file.stat();
      if(!opened.isFile()||opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size)return;
      const data=Buffer.alloc(opened.size+1);
      let length=0;
      while(length<data.length){
        const {bytesRead}=await file.read(data,length,data.length-length,length);
        if(!bytesRead)break;
        length+=bytesRead;
      }
      if(length>maximum)return "limit";
      if(length!==opened.size||(await file.stat()).mtimeMs!==opened.mtimeMs)return;
      return data.subarray(0,length);
    }finally{await file.close();}
  }catch{return;}
}

function actionFixture(capability:LocalEditionCapability|undefined,r:Report){
  const noResult=async()=>null;
  const reader:Reader={read:async()=>null,image:async()=>undefined,localPdf:async()=>[]};
  const catalog=createCampusCatalog(undefined,reader,{
    async list(){return {entries:[],total:0,rejected:0};},async read(){throw Error("No fixture original on legacy route");},
  });
  const guides=createCampusInfoSources(reader,{html:noResult,menu:noResult});
  const history:HistoryItem[]=[];
  const providers=()=>{r.providerAttempts++;throw Error("Provider disabled for local QA");};
  const app=createActions({
    history:()=>history,addHistory:async item=>{history.push(item);},
    connection:()=>({gemini:false,tavily:false,model:"gemini-2.5-flash"}),
    credentials:async()=>{r.credentialAttempts++;throw Error("Credentials disabled for local QA");},
    removeHistory:async()=>undefined,updateSettings:async()=>{throw Error("Settings disabled for local QA");},
  },undefined,providers,{catalog,guides,agencyReader:reader,localEdition:capability});
  return {app,history};
}

// This CLI's allowlisted question can exercise BOTH actual action paths, but
// neither may use the campus transport. The application HTTP helpers use
// named Node builtins as well as fetch, so guard both in the QA process only.
async function compare(index:ReturnType<typeof makeOfflineEvidenceBatch>,question:string,r:Report){
  const oldFetch=globalThis.fetch, oldHttp=http.request, oldHttps=https.request;
  const denied=()=>{r.transportAttempts++;throw Error("Network disabled for local QA");};
  const asked=[{kind:"text",text:question,seen:"unknown"}];
  globalThis.fetch=denied;
  http.request=denied;
  https.request=denied;
  syncBuiltinESMExports();
  try{
    const off=actionFixture(undefined,r);
    const baseline=await off.app.invoke("notice",asked);
    if(!baseline.ok||off.history.length!==1||off.history[0].result.kind!=="campus-info"||
       off.history[0].result.sections.length||off.history[0].result.sources.length)return;
    const on=actionFixture(index.desktopCapability(state=>{r.decision=state;}),r);
    const actual=await on.app.invoke("notice",asked);
    if(!actual.ok||on.history.length!==1||r.decision==="not-run"||on.history[0].result.kind!=="campus-info")return;
    const {result,stats}=on.history[0];
    if(stats?.modelCalls!==0||stats?.webCalls!==0||stats?.boards!==0||
       r.transportAttempts||r.providerAttempts||r.credentialAttempts)return;
    if(!result.sections.length&&!result.sources.length&&r.decision!=="archived-evidence"){
      r.comparison="no-proof-in-either";r.state="ready";return;
    }
    const section=result.sections[0], proof=section?.evidence[0];
    if(r.decision!=="archived-evidence"||result.sections.length!==1||result.sources.length!==1||
       section.evidence.length!==1||!proof?.page||!proof.externalPdf||proof.quote!==section.text||
       !proof.url||result.sources[0].url!==proof.publisherUrl)return;
    // Existing open action returns the allowed target, it never navigates.
    const allowed=await on.app.invoke("open",[proof.url,proof.page]);
    const wrong=await on.app.invoke("open",[proof.url,proof.page===1?2:1]);
    if(!allowed.ok||allowed.value!==proof.url+"#page="+proof.page||wrong.ok){
      r.link="unexpected";return;
    }
    r.link="page-authorized";r.proofs=1;r.comparison="proof-added";r.state="ready";
  }finally{
    globalThis.fetch=oldFetch;http.request=oldHttp;https.request=oldHttps;syncBuiltinESMExports();
  }
}

export async function runLocalEditionQa(args:readonly string[],worker?:URL):Promise<Report>{
  const config=argumentsFor(args);
  if(!config)return empty("invalid-arguments");
  const data=await regularBytes(config.registry,64*1024);
  if(!data||data==="limit")return empty("registry-unreadable");
  if(sha(data)!==config.sha256)return empty("registry-pin-mismatch");
  let entries:z.infer<typeof approvals>["editions"];
  let index:ReturnType<typeof makeOfflineEvidenceBatch>;
  try{
    entries=approvals.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data))).editions;
    if(entries.some(e=>e.trust!==config.trust))return empty("registry-invalid");
    index=makeOfflineEvidenceBatch(entries,worker);
  }catch{return empty("registry-invalid");}
  try{
    const directory=await lstat(config.originals);
    if(!directory.isDirectory()||directory.isSymbolicLink()||!samePath(await realpath(config.originals),config.originals))
      return empty("originals-directory-invalid");
  }catch{return empty("originals-directory-invalid");}

  const result=empty("intake-incomplete");
  result.registered=entries.length;
  // Lookup is restricted to exactly the approved IDs. Never enumerate,
  // parse or promote other files (even filenames are not printed).
  const items:{kind:"pdf";approvedId:string;bytes:Uint8Array}[]=[];
  let consumed=0;
  for(const e of entries){
    const bytes=await regularBytes(join(config.originals,e.id+".pdf"),Math.min(cap,maxTotal-consumed));
    if(!bytes){result.intake="missing-or-unsafe-original";return result;}
    if(bytes==="limit"){result.intake="original-limit";return result;}
    if(sha(bytes)!==e.sha256){result.intake="content-rejected";return result;}
    consumed+=bytes.length;
    items.push({kind:"pdf",approvedId:e.id,bytes});
  }
  try{
    const batch=await index.batch(items,AbortSignal.timeout(205_000));
    if(batch.state!=="processed"||batch.items.some(item=>item.state!=="added"&&item.state!=="reused")){
      result.intake="content-rejected";return result;
    }
    const summary=index.counts();
    result.verified=summary.editions;result.pages=summary.pages;result.intake="verified";result.state="qa-failed";
    // No arbitrary text, link, input, output dump or raw settings accepted.
    const question="저장된 남서울대 "+config.year+"학년도 "+config.semester+
      "학기 수강신청 편람에서 최초 신청 마감은 몇 시였어?";
    await compare(index,question,result);
    return result;
  }catch{return result;}
}

if(!isMainThread&&workerData?.kind==="local-edition-qa"&&parentPort){
  const result=await runLocalEditionQa(workerData.args).catch(()=>empty("qa-failed"));
  parentPort.postMessage(result);
}
async function launch():Promise<Report>{
  try{
    // Discard all diagnostic streams including PDF engine warnings. Only a
    // revalidated, exact-schema enum/count record may leave this launcher.
    const child=new Worker(new URL(import.meta.url),{workerData:{kind:"local-edition-qa",args:process.argv.slice(2)},
      stdout:true,stderr:true,execArgv:[]});
    child.stdout.resume();child.stderr.resume();
    const result=await new Promise<Report>(resolveResult=>{
      child.once("message",(message:unknown)=>{
        const parsed=report.safeParse(message);
        resolveResult(parsed.success?parsed.data:empty("qa-failed"));
      });
      child.once("error",()=>resolveResult(empty("qa-failed")));
      child.once("exit",()=>resolveResult(empty("qa-failed")));
    });
    await child.terminate();
    return result;
  }catch{return empty("qa-failed");}
}
if(isMainThread&&process.argv[1]&&samePath(resolve(process.argv[1]),fileURLToPath(import.meta.url))){
  const result=await launch();
  process.stdout.write(JSON.stringify(result)+"\n");
  process.exitCode=result.state==="ready"?0:1;
}
