// Development-only planning/simulation. Does not fetch, schedule, access a
// profile, generate an endpoint/request, or successfully verify a document.
import {createHash} from "node:crypto";
import {z} from "zod";
import {guideCacheAddress} from "../src/campus-guide-cache.ts";
import {nsuSite} from "../src/nsu-source.ts";

const sha=z.string().regex(/^[a-f0-9]{64}$/);
const token=z.string().regex(/^[a-z][a-z0-9-]{1,47}$/);
const time=z.number().int().positive();
const revision=z.string().regex(/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/)
  .refine(s=>{
    const [y,m,d]=s.slice(0,10).split("-").map(Number);
    const date=new Date(Date.UTC(y,m-1,d));
    return Number.isFinite(Date.parse(s))&&date.getUTCMonth()+1===m&&date.getUTCDate()===d;
  });
const version=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("publisher-revision"),value:revision}).strict(),
  z.object({kind:z.literal("body-digest"),value:sha}).strict(),
]);
const versionKind=z.enum(["publisher-revision","body-digest"]);
const authority=z.object({id:token,owner:z.string().max(150)}).strict();
const identity=z.object({sourceId:token,authority:token,owner:z.string().max(150),canonical:z.string().max(750)}).strict();
const registry=z.object({schema:z.literal(1),authorities:z.array(authority).min(1).max(8),
  sources:z.array(identity.extend({kind:z.enum(["public-static-menu","public-native-html"]),versionKind})).min(1).max(48),
}).strict();
const scope=z.object({schema:z.literal(1),runId:token,registrySha256:sha,mode:z.enum(["fresh-review","archive-only"]),
  asOf:time,expiresAt:time,stopAt:z.enum(["batch","authority"]),
  maxAttempts:z.number().int().min(1).max(8),maxPerAuthority:z.number().int().min(1).max(4),
  grants:z.array(z.object({sourceId:token,authority:token}).strict()).min(1).max(48),
}).strict();
const observed=identity.extend({
  visibility:z.enum(["public-verified","unknown","restricted"]),observedAt:time,version:version.optional(),
});
const verified=identity.extend({verifiedAt:time,version,bodySha256:sha});
const inputs=z.object({observations:z.array(observed).max(64),history:z.array(verified).max(64)}).strict();
type Source=z.infer<typeof registry>["sources"][number];
type Metadata=z.infer<typeof observed>|z.infer<typeof verified>;
type Reason="outside-run-scope"|"unregistered-source"|"owner-or-identity-mismatch"|"ambiguous-registration"|
  "ambiguous-observation"|"ambiguous-history"|"no-observation"|"unverified-visibility"|"stale-observation"|
  "unknown-version"|"unchanged"|"archive-only"|"changed-version"|"new-document"|"refresh-stale-body"|"quota";
type ReadReason=Extract<Reason,"changed-version"|"new-document"|"refresh-stale-body">;
type Event="simulated-success"|"unreadable"|"transport-failure"|"auth"|"captcha"|"denied"|"rate-limited";
const outcomes:ReadonlySet<string>=new Set<Event>(["simulated-success","unreadable","transport-failure","auth","captcha","denied","rate-limited"]);
const controls:ReadonlySet<string>=new Set<Event>(["auth","captcha","denied","rate-limited"]);
type Planned=Readonly<{slot:number;sourceId:string;authority:string;reason:ReadReason}>;
type Reservation=Readonly<{runId:string;slot:number;sourceId:string;authority:string;physicalAttempt:number}>;
type Report=Readonly<{sourceId:string;reason:Reason;history:"available"|"absent"|"quarantined";
  action:"plan"|"none";currentPolicy:"unverified"}>;
const freshness=10*60_000, maxRunAge=30*60_000;
const digest=(v:Uint8Array|string)=>createHash("sha256").update(v).digest("hex");
const stable=(a:string,b:string)=>a<b?-1:a>b?1:0;
const rank:Record<ReadReason,number>={"changed-version":0,"new-document":1,"refresh-stale-body":2};

function unpack<S extends z.ZodTypeAny>(shape:S,bytes:Uint8Array,independentPin:string,limit:number):z.infer<S>{
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>limit||!sha.safeParse(independentPin).success)
    throw Error("Missing independent offline pin");
  const copy=Uint8Array.from(bytes);
  if(digest(copy)!==independentPin)throw Error("Invalid independent offline pin");
  return shape.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(copy)));
}
function groups<T>(items:readonly T[],key:(item:T)=>string){
  const map=new Map<string,T[]>();
  for(const item of items){
    const k=key(item), rows=map.get(k);
    if(rows)rows.push(item);else map.set(k,[item]);
  }
  return map;
}
function one<T>(values:readonly T[]|undefined):T|"ambiguous"|undefined{
  const distinct=new Map((values??[]).map(v=>[JSON.stringify(v),v]));
  if(distinct.size>1)return "ambiguous";
  return distinct.values().next().value;
}
function sameIdentity(s:Source,v:Metadata){return s.sourceId===v.sourceId&&s.authority===v.authority&&
  s.owner===v.owner&&s.canonical===v.canonical;}
const ordered=(s:readonly unknown[])=>s.map(x=>JSON.stringify(x)).sort(stable);

function createSimulation(request:z.infer<typeof scope>,seq:readonly Planned[],audit:readonly Report[],clock:()=>number){
  let cursor=0,attempts=0,globalStop:Event|undefined;
  const authorityStops=new Map<string,Event>();
  const reservations:{reservation:Reservation;outcome?:Event}[]=[];
  const skipped:Planned[]=[];
  let active:{reservation:Reservation;outcome?:Event}|undefined;
  function reserve(){
    const now=clock();
    if(!Number.isSafeInteger(now)||now<request.asOf||now>request.expiresAt)return {state:"expired" as const};
    if(active)return {state:"busy" as const};
    if(globalStop)return {state:"batch-frozen" as const};
    while(cursor<seq.length){
      const next=seq[cursor++];
      if(authorityStops.has(next.authority)){skipped.push(next);continue;}
      // Consumed before the simulated attempt; no failure refunds a slot.
      const reservation=Object.freeze({runId:request.runId,slot:next.slot,sourceId:next.sourceId,
        authority:next.authority,physicalAttempt:++attempts});
      active={reservation};reservations.push(active);
      return {state:"reserved" as const,reservation};
    }
    return {state:"no-more-planned" as const};
  }
  function finish(reservation:Reservation,outcome:Event){
    if(!active||active.reservation!==reservation||!outcomes.has(outcome))return false;
    active.outcome=outcome;
    if(controls.has(outcome)){
      if(request.stopAt==="batch")globalStop=outcome;
      else authorityStops.set(reservation.authority,outcome);
    }
    active=undefined;
    return true;
  }
  function trace(){
    return Object.freeze({physicalAttempts:attempts,
      reservations:Object.freeze(reservations.map(({reservation,outcome})=>Object.freeze({...reservation,outcome}))),
      batchFrozenBy:globalStop, authorityFrozen:Object.freeze([...authorityStops].map(([authority,reason])=>
        Object.freeze({authority,reason}))),
      skippedFrozen:Object.freeze(skipped.map(x=>x.slot)),
    });
  }
  return Object.freeze({sequence:seq,audit,reserve,finish,trace});
}
type Simulation=ReturnType<typeof createSimulation>;

// The registry hash and each run hash require distinct trusted handoffs.
// No user-facing entry can create or execute these developer simulations.
export function makeOfflineAcquisitionPlanner(registryBytes:Uint8Array,registryPin:string,clock=Date.now){
  const registered=unpack(registry,registryBytes,registryPin,65536);
  const authorityById=new Map(registered.authorities.map(a=>[a.id,a]));
  if(authorityById.size!==registered.authorities.length||
    new Set(registered.authorities.map(a=>a.owner)).size!==registered.authorities.length)
    throw Error("Ambiguous or split authority registry");
  for(const a of registered.authorities)try{
    const address=new URL(a.owner);
    if(address.origin!==a.owner||address.protocol!=="https:"||address.port||!nsuSite(a.owner)||
      /^(?:sso|login|auth|portal)\./i.test(address.hostname))throw Error();
  }catch{throw Error("Unsupported registered owner");}
  const byId=groups(registered.sources,s=>s.sourceId);
  const safeKey=(s:Source)=>guideCacheAddress(s.canonical);
  const conflicts=new Set([...byId.values()].filter(r=>r.length!==1).flatMap(r=>r.map(v=>v.sourceId)));
  const canonical=groups(registered.sources.filter(s=>safeKey(s)),s=>safeKey(s)!);
  for(const rows of canonical.values())if(rows.length>1)for(const row of rows)conflicts.add(row.sourceId);
  const sessions=new Map<string,{signature:string;run:Simulation}>();

  function openRun(approvedScopeBytes:Uint8Array,approvedScopePin:string,dataset:unknown){
    const request=unpack(scope,approvedScopeBytes,approvedScopePin,32768);
    const data=inputs.parse(dataset), now=clock();
    if(!Number.isSafeInteger(now)||request.registrySha256!==registryPin||request.asOf>now||
      request.expiresAt<now||request.expiresAt<request.asOf||request.expiresAt-request.asOf>maxRunAge)
      return {state:"scope-invalid" as const};
    const grants=new Map(request.grants.map(g=>[g.sourceId,g.authority]));
    if(grants.size!==request.grants.length)return {state:"scope-invalid" as const};
    const signature=digest(JSON.stringify([approvedScopePin,ordered(data.observations),ordered(data.history)]));
    const old=sessions.get(request.runId);
    if(old)return old.signature===signature?{state:"prepared" as const,run:old.run}:{state:"run-input-conflict" as const};
    if(sessions.size>=8)return {state:"run-cap" as const};
    const observations=groups(data.observations,x=>x.sourceId), history=groups(data.history,x=>x.sourceId);
    const reports:Report[]=[],pending:Omit<Planned,"slot">[]=[];
    const ids=[...new Set([...grants.keys(),...observations.keys(),...history.keys()])].sort(stable);
    for(const sourceId of ids){
      const registeredSources=byId.get(sourceId), a=registeredSources?.[0];
      const observation=one(observations.get(sourceId)), receipt=one(history.get(sourceId));
      const historyStatus=receipt==="ambiguous"?"quarantined":receipt?
        a&&!conflicts.has(sourceId)&&sameIdentity(a,receipt)&&receipt.version.kind===a.versionKind&&receipt.verifiedAt<=request.asOf&&
          (receipt.version.kind==="body-digest"?receipt.version.value===receipt.bodySha256:
            Date.parse(receipt.version.value)<=receipt.verifiedAt)
          ? "available":"quarantined":"absent";
      function record(reason:Reason,action:Report["action"]="none"){
        reports.push(Object.freeze({sourceId,reason,history:historyStatus,action,currentPolicy:"unverified"}));
      }
      if(!grants.has(sourceId)){record("outside-run-scope");continue;}
      if(!a){record("unregistered-source");continue;}
      if(conflicts.has(sourceId)){record("ambiguous-registration");continue;}
      const key=safeKey(a);
      if(!key||authorityById.get(a.authority)?.owner!==a.owner||grants.get(sourceId)!==a.authority||
        new URL(key).origin!==a.owner||Boolean(new URL(key).search)!==(a.kind==="public-static-menu")){
        record("owner-or-identity-mismatch");continue;
      }
      if(historyStatus==="quarantined"){record("ambiguous-history");continue;}
      if(request.mode==="archive-only"){record("archive-only");continue;}
      if(observation==="ambiguous"){record("ambiguous-observation");continue;}
      if(!observation){record("no-observation");continue;}
      if(!sameIdentity(a,observation)){record("owner-or-identity-mismatch");continue;}
      if(observation.visibility!=="public-verified"){record("unverified-visibility");continue;}
      const age=request.asOf-observation.observedAt;
      if(age<0||age>freshness){record("stale-observation");continue;}
      if(!observation.version||observation.version.kind!==a.versionKind||
        (observation.version.kind==="publisher-revision"&&Date.parse(observation.version.value)>observation.observedAt)){
        record("unknown-version");continue;
      }
      const prior=receipt==="ambiguous"?undefined:receipt;
      if(prior&&observation.version.kind==="publisher-revision"&&
        Date.parse(observation.version.value)<Date.parse(prior.version.value)){
        record("ambiguous-observation");continue; // a rollback is not an upgrade
      }
      if(prior?.version.value===observation.version.value&&request.asOf-prior.verifiedAt<=freshness){
        record("unchanged");continue;
      }
      const reason:ReadReason=!prior?"new-document":
        prior.version.value!==observation.version.value?"changed-version":"refresh-stale-body";
      pending.push({sourceId,authority:a.authority,reason});
    }
    pending.sort((a,b)=>rank[a.reason]-rank[b.reason]||stable(a.authority,b.authority)||stable(a.sourceId,b.sourceId));
    const seq:Planned[]=[],counts=new Map<string,number>();
    for(const item of pending){
      const count=counts.get(item.authority)??0;
      const admit=seq.length<request.maxAttempts&&count<request.maxPerAuthority;
      reports.push(Object.freeze({sourceId:item.sourceId,reason:admit?item.reason:"quota",
        history:item.reason==="new-document"?"absent":"available",action:admit?"plan":"none",currentPolicy:"unverified"}));
      if(!admit)continue;
      counts.set(item.authority,count+1);
      seq.push(Object.freeze({...item,slot:seq.length+1}));
    }
    reports.sort((a,b)=>stable(a.sourceId,b.sourceId));
    const run=createSimulation(request,Object.freeze(seq),Object.freeze(reports),clock);
    sessions.set(request.runId,{signature,run});
    return {state:"prepared" as const,run};
  }
  return {openRun};
}
