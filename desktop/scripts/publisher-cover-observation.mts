// Developer-only p1 OCR observation. No code consumes this as an edition,
// body/quote/citation receipt, answer, or proof of parent/publisher authority.
import {createHash} from "node:crypto";
import {fork} from "node:child_process";
import {validPublisherEditionApproval} from "./publisher-edition-proof.mts";
import type {PublisherEditionApproval} from "./publisher-edition-proof.mts";
import type {CoverOutcome} from "./publisher-cover-worker.mts";

const limits=Object.freeze({bytes:32*1024*1024,ms:15_000});
type State=CoverOutcome|"unapproved"|"content-mismatch"|"invalid-pdf"|"file-limit"|"cancelled"|"timeout"|"limit";
const states=new Set<unknown>(["corroborated","unverified","decoder-unavailable","raster-limit"]);
const report=(state:State)=>({state,physicalPage:1 as const,kind:"ocr-cover-observation" as const,
  grantsAuthority:false as const,usableForCitation:false as const,currentPolicy:"unverified" as const});
export function makeOcrCoverObservation(input:PublisherEditionApproval,timeoutMs=limits.ms){
  if(!validPublisherEditionApproval(input))throw Error("Independent publisher edition approval required");
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>limits.ms)throw Error("Invalid OCR deadline");
  const a=Object.freeze({...input});
  let used=false;
  async function observe(id:string,bytes:Uint8Array,signal:AbortSignal){
    if(signal.aborted)return report("cancelled");
    if(id!==a.id)return report("unapproved");
    if(used)return report("limit");
    if(!(bytes instanceof Uint8Array))return report("invalid-pdf");
    if(bytes.byteLength>limits.bytes)return report("file-limit");
    const data=Uint8Array.from(bytes);
    if(createHash("sha256").update(data).digest("hex")!==a.sha256)return report("content-mismatch");
    if(Buffer.from(data.subarray(0,5)).toString("ascii")!=="%PDF-")return report("invalid-pdf");
    used=true;
    const deadline=AbortSignal.timeout(timeoutMs), stop=AbortSignal.any([deadline,signal]);
    let child:ReturnType<typeof fork>|undefined;
    let remove=()=>{};
    try{
      child=fork(new URL("./publisher-cover-worker.mts",import.meta.url),[],{
        silent:true,serialization:"advanced",windowsHide:true,env:{},
        execArgv:["--max-old-space-size=192","--import",new URL("./publisher-ocr-no-network.mts",import.meta.url).href],
      });
      child.stdout?.resume();child.stderr?.resume();
      const value=await new Promise<unknown>((resolve,reject)=>{
        const onAbort=()=>reject(stop.reason);
        remove=()=>stop.removeEventListener("abort",onAbort);
        stop.addEventListener("abort",onAbort,{once:true});
        child!.once("error",reject);child!.once("exit",()=>reject(Error("Cover decoder stopped")));
        child!.once("message",resolve);
        stop.throwIfAborted();
        child!.send({data,title:a.title},(error)=>{if(error)reject(error);});
      });
      if(signal.aborted||deadline.aborted)return report(signal.aborted?"cancelled":"timeout");
      return report(states.has(value)?value as CoverOutcome:"unverified");
    }catch{return report(signal.aborted?"cancelled":deadline.aborted?"timeout":"decoder-unavailable");}
    finally{remove();if(child&&child.exitCode===null&&child.signalCode===null)child.kill();}
  }
  return {observe};
}
