// Isolated developer storage for re-open hints only. No evidence is restored
// from JSON. Pins are from a trusted caller and curators kept outside the
// bookmark file; the approved originals must still exist locally.
import {createHash,randomUUID} from "node:crypto";
import {lstat,open,rename,unlink} from "node:fs/promises";
import {basename,isAbsolute,join,resolve} from "node:path";
import {z} from "zod";
import {makeOfflineEvidenceBatch} from "./offline-evidence-batch.mts";

type Approved=Parameters<typeof makeOfflineEvidenceBatch>[0][number];
type Batch=ReturnType<typeof makeOfflineEvidenceBatch>;
type BatchItem=Extract<Awaited<ReturnType<Batch["batch"]>>,{state:"processed"}>["items"][number];
type LocalReader=(id:string,signal:AbortSignal)=>Promise<Uint8Array|undefined>;
type Workspace={index:Batch;checkpoint:()=>Promise<{sha256:string;count:number}>};
type Restore={state:"restored";workspace:Workspace;items:ReadonlyArray<BatchItem|{state:"original-unavailable"}>}|
  {state:"unpinned"|"snapshot-mismatch"|"snapshot-unavailable"|"invalid-bookmarks"|"approval-mismatch"};
const filename="offline-evidence-bookmarks-v1.json";
const maxSnapshot=16_384, maxItem=8*1024*1024, maxBatch=24*1024*1024;
const shaPattern=/^[a-f0-9]{64}$/;
const hash=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
const tag=z.object({id:z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),sha256:z.string().regex(shaPattern)}).strict();
const manifest=z.object({version:z.literal(1),entries:z.array(tag).max(16)}).strict()
  .refine(v=>new Set(v.entries.map(x=>x.id)).size===v.entries.length);

export async function openOfflineEvidenceBookmarks(directory:string,approvals:readonly Approved[],worker?:URL){
  if(!isAbsolute(directory)||!/^neo-evidence-sandbox-[a-zA-Z0-9_-]+$/.test(basename(resolve(directory))))
    throw Error("An explicit isolated development directory is required");
  const home=resolve(directory), dir=await lstat(home);
  if(!dir.isDirectory()||dir.isSymbolicLink())throw Error("A real isolated development directory is required");
  const file=join(home,filename);
  const pinned=Object.freeze(approvals.map(a=>Object.freeze({...a})));
  const byId=new Map(pinned.map(a=>[a.id,a]));
  const initialIndex=makeOfflineEvidenceBatch(pinned,worker);

  const workspaceFor=(index:Batch):Workspace=>({
    index,
    async checkpoint(){
      const entries=index.bookmarkPins(), data=manifest.parse({version:1,entries});
      const bytes=Buffer.from(JSON.stringify(data)+"\n","utf8");
      if(bytes.length>maxSnapshot)throw Error("Bookmark limit");
      try{
        const target=await lstat(file);
        if(!target.isFile()||target.isSymbolicLink())throw Error("Bookmark target is not an ordinary file");
      }catch(error){
        if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;
      }
      const temp=file+"."+randomUUID()+".tmp";
      try{
        const next=await open(temp,"wx",0o600);
        try{await next.writeFile(bytes);await next.sync();}
        finally{await next.close();}
        await rename(temp,file);
      }finally{await unlink(temp).catch(()=>undefined);}
      return {sha256:hash(bytes),count:entries.length};
    },
  });

  async function restore(trustedSnapshotSha:string,readApprovedOriginal:LocalReader,signal:AbortSignal):Promise<Restore>{
    signal.throwIfAborted();
    if(typeof trustedSnapshotSha!=="string"||!shaPattern.test(trustedSnapshotSha))return {state:"unpinned"};
    let received:Buffer;
    try{
      const s=await lstat(file);
      if(!s.isFile()||s.isSymbolicLink()||s.size<1||s.size>maxSnapshot)return {state:"snapshot-unavailable"};
      const handle=await open(file,"r");
      try{
        const stat=await handle.stat();
        if(!stat.isFile()||stat.size!==s.size||stat.ino!==s.ino||stat.dev!==s.dev)return {state:"snapshot-unavailable"};
        const b=Buffer.alloc(maxSnapshot+1);
        const {bytesRead}=await handle.read(b,0,b.length,0);
        if(bytesRead!==stat.size||bytesRead>maxSnapshot)return {state:"snapshot-unavailable"};
        received=b.subarray(0,bytesRead);
      }finally{await handle.close();}
    }catch{return {state:"snapshot-unavailable"};}
    signal.throwIfAborted();
    if(hash(received)!==trustedSnapshotSha)return {state:"snapshot-mismatch"};
    let parsed:ReturnType<typeof manifest.safeParse>;
    try{parsed=manifest.safeParse(JSON.parse(received.toString("utf8")));}
    catch{return {state:"invalid-bookmarks"};}
    if(!parsed.success)return {state:"invalid-bookmarks"};
    const {entries}=parsed.data;
    if(entries.some(e=>byId.get(e.id)?.sha256!==e.sha256))return {state:"approval-mismatch"};

    // This index is unpublished until the callback returns; no existing
    // index or snapshot is altered when validation or cancellation fails.
    const fresh=makeOfflineEvidenceBatch(pinned,worker);
    const reports: (BatchItem|{state:"original-unavailable"})[]=Array(entries.length);
    let next:{kind:"pdf";approvedId:string;bytes:Uint8Array;index:number}[]=[];
    let size=0;
    async function flush(){
      if(!next.length)return;
      const result=await fresh.batch(next,signal);
      if(result.state!=="processed")throw Error("Bookmark restore batch exceeded its fixed contract");
      result.items.forEach((item,i)=>{reports[next[i].index]=item;});
      next=[];size=0;
    }
    for(const [i,e] of entries.entries()){
      signal.throwIfAborted();
      let bytes:Uint8Array|undefined;
      try{bytes=await readApprovedOriginal(e.id,signal);}
      catch{signal.throwIfAborted();}
      signal.throwIfAborted();
      if(!(bytes instanceof Uint8Array)){reports[i]={state:"original-unavailable"};continue;}
      if(bytes.byteLength>maxItem){reports[i]={state:"coverage-limited"};continue;}
      if(next.length>=8||size+bytes.byteLength>maxBatch)await flush();
      next.push({kind:"pdf",approvedId:e.id,bytes,index:i});size+=bytes.byteLength;
    }
    await flush();
    signal.throwIfAborted();
    return {state:"restored",workspace:workspaceFor(fresh),items:reports};
  }
  return {workspace:workspaceFor(initialIndex),restore};
}
