// Read-only developer validator for a separately registered exact static
// menu. Does not invent URLs, perform transport, load a profile, or mint an
// answer capability. The curator/pin and capture provenance are external.
import {createHash} from "node:crypto";
import {load} from "cheerio";
import {z} from "zod";
import {guideCacheAddress} from "../src/campus-guide-cache.ts";
import {nsuSite,publicNsuMenuEndpoint,verifiedNsuPublicMenu} from "../src/nsu-source.ts";

const digest=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const pin=z.string().regex(/^[a-f0-9]{64}$/);
const time=z.number().int().positive();
const id=z.number().int().min(1).max(999_999_999);
const label=z.string().trim().min(1).max(160);
const address=z.string().max(750);
const scope=z.discriminatedUnion("family",[
  z.object({family:z.literal("scholarship-guide"),browserRole:z.literal("public-student-aid")}).strict(),
  z.object({family:z.literal("academic-guide"),browserRole:z.literal("public-academic-information")}).strict(),
]);
const common=z.object({
  version:z.literal(1),owner:address,navigationUrl:address,canonicalPage:address,
  nodes:z.array(z.object({id,title:label}).strict()).min(2).max(8),
  leafType:z.literal(5),scope,expectedRevision:z.string().min(1).max(40),expectedHtmlSha256:pin,
  registeredAt:time,expiresAt:time,
}).strict();
const contract=z.discriminatedUnion("mode",[
  common.extend({mode:z.literal("fresh")}),
  common.extend({mode:z.literal("archived"),asOf:time}),
]);
type Plan=z.infer<typeof contract>;
type Scope=z.infer<typeof scope>;
type Capture={requested:string;final:string;at:number;credentials:"omit";redirected:false;status:200;
  role:"ordinary-public-navigation"|"public-static-menu-response";method:"GET"|"POST"};
type Navigation={state:"navigation-selected"|"archived-navigation-selected";id:number;canonicalPage:string;
  observedAt:number;canAssertCurrent:false};
type Stop="scope-mismatch"|"expired-pin"|"not-fresh"|"transport-mismatch"|"invalid-navigation"|
  "ancestry-mismatch"|"no-canonical-anchor"|"visibility-or-identity"|"revision-mismatch"|"unverified-navigation";
const blocked=(state:Stop)=>({state,canAssertCurrent:false as const});
const maxBytes=2*1024*1024, horizon=10*60_000, reviewWindow=2*3_600_000;
const fullRevision=/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/;

function publicAddress(raw:string){
  try{
    const u=new URL(raw);
    return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.hash&&nsuSite(u.href)&&
      !/^(?:sso|login|auth|portal)\./i.test(u.hostname)?u:undefined;
  }catch{return undefined;}
}
function exactScope(a:Scope,b:Scope){return a.family===b.family&&a.browserRole===b.browserRole;}

function captureMatches(c:Capture,expected:string,method:Capture["method"],role:Capture["role"]){
  return !!c&&c.requested===expected&&c.final===expected&&c.method===method&&c.role===role&&
    c.status===200&&c.credentials==="omit"&&c.redirected===false&&Number.isSafeInteger(c.at);
}
function sameLabels(a:Plan["nodes"],b:Plan["nodes"]){
  return a.length===b.length&&a.every((p,i)=>p.id===b[i].id&&p.title===b[i].title);
}

// JSON.parse alone silently collapses duplicate object keys. Reject ambiguous
// source serialization, including escaped spellings of the same key.
function uniqueJsonKeys(raw:string){
  const stack:(Set<string>|undefined)[]=[];
  for(let i=0;i<raw.length;i++){
    const ch=raw[i];
    if(ch==="{"||ch==="["){
      stack.push(ch==="{"?new Set():undefined);
      if(stack.length>24)return false;
      continue;
    }
    if(ch==="}"||ch==="]"){stack.pop();continue;}
    if(ch!=='"')continue;
    const start=i++;
    for(;i<raw.length;i++){if(raw[i]==="\\"){i++;continue;}if(raw[i]==='"')break;}
    const current=stack.at(-1);
    if(current){
      let next=i+1;
      while(/\s/.test(raw[next]??""))next++;
      if(raw[next]===":"){
        const name=JSON.parse(raw.slice(start,i+1)) as string;
        if(current.has(name))return false;
        current.add(name);
      }
    }
  }
  return !stack.length;
}
type NavRow={id:number;title:string;child_list?:unknown;content?:{type_code?:number};
  is_available?:unknown;is_deleted?:unknown;is_restrictable?:unknown};
function visible(node:NavRow){
  return (node.is_available===undefined||node.is_available===1)&&
    (node.is_deleted===undefined||node.is_deleted===0)&&
    (node.is_restrictable===undefined||node.is_restrictable===0);
}
function navigationMatch(html:string,p:Plan){
  const $=load(html), scripts=$("script").toArray().filter(s=>/\bMENU_LIST\b/.test($(s).html()??""));
  if(scripts.length!==1||$(scripts[0]).attr("src"))return "invalid-navigation";
  // Known app schema is one-line JSON assignment and nested child_list.
  // Do not execute JS or search arbitrary text for an attractive caption.
  const raw=$(scripts[0]).html()??"";
  const binding=[...raw.matchAll(/(?:^|[\r\n])\s*(?:var\s+)?MENU_LIST\s*=\s*(\{[^\r\n]*\})\s*;\s*(?=$|[\r\n])/g)];
  if(binding.length!==1||(raw.match(/\bMENU_LIST\b/g)??[]).length!==1)return "invalid-navigation";
  let root:unknown;
  try{
    root=JSON.parse(binding[0][1]);
    if(!uniqueJsonKeys(binding[0][1]))return "invalid-navigation";
  }catch{return "invalid-navigation";}
  const list=(root as {list?:unknown}|null)?.list;
  const seen=new Set<number>(), leaf=p.nodes.at(-1)!;
  let matched=false, pathDenied=false, broken=false;
  function walk(items:unknown,ancestors:Plan["nodes"],parentVisible:boolean){
    if(!Array.isArray(items)||ancestors.length>=8){broken=true;return;}
    for(const item of items){
      if(broken)return;
      const row=item as NavRow;
      if(!row||typeof row!=="object"||!id.safeParse(row.id).success||typeof row.title!=="string"||
         !row.title.trim()||row.title.trim().length>160||seen.has(row.id)||seen.size>=4096){broken=true;return;}
      seen.add(row.id);
      const path=[...ancestors,{id:row.id,title:row.title.trim()}], readable=parentVisible&&visible(row);
      if(row.id===leaf.id&&sameLabels(path,p.nodes)){
        matched=row.content?.type_code===p.leafType&&readable;
        pathDenied=!matched;
      }
      if(row.child_list!==undefined&&row.child_list!==null)walk(row.child_list,path,readable);
    }
  }
  walk(list,[],true);
  if(broken)return "invalid-navigation";
  if(pathDenied)return "visibility-or-identity";
  if(!matched)return "ancestry-mismatch";
  const anchors=$("nav a[href],[role=navigation] a[href]").toArray().slice(0,4096)
    .filter(el=>!$(el).closest("[hidden],[inert],[aria-hidden=true],template,noscript").length&&
      ![el,...$(el).parents().toArray()].some(n=>/display\s*:\s*none|visibility\s*:\s*hidden/i.test($(n).attr("style")??"")))
    .flatMap(el=>{
      try{
        const href=new URL($(el).attr("href")??"",p.navigationUrl).href;
        return href===p.canonicalPage?[($(el).text()).trim()]:[];
      }catch{return [];}
    });
  if(!anchors.length||anchors.some(title=>title!==leaf.title))return "no-canonical-anchor";
  return undefined;
}

export function makeExactStaticMenuValidator(planBytes:Uint8Array,independentPin:string,clock=Date.now){
  if(!(planBytes instanceof Uint8Array)||!planBytes.byteLength||planBytes.byteLength>32768||!pin.safeParse(independentPin).success)
    throw Error("Independent registered navigation pin required");
  const copy=Uint8Array.from(planBytes);
  if(digest(copy)!==independentPin)throw Error("Independent registered navigation pin required");
  const p=contract.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(copy)));
  const nav=publicAddress(p.navigationUrl), canonical=publicAddress(p.canonicalPage);
  const recognized=guideCacheAddress(p.canonicalPage), leaf=p.nodes.at(-1)!;
  if(!nav||!canonical||nav.origin!==p.owner||canonical.origin!==p.owner||nav.href!==p.navigationUrl||
    canonical.href!==p.canonicalPage||!recognized||new URL(recognized).searchParams.get("menu_id")!==String(leaf.id)||
    p.canonicalPage===p.navigationUrl||new Set(p.nodes.map(n=>n.id)).size!==p.nodes.length||
    p.expiresAt<=p.registeredAt||p.expiresAt-p.registeredAt>reviewWindow||
    !fullRevision.test(p.expectedRevision)||!Number.isFinite(Date.parse(p.expectedRevision)))
    throw Error("Incomplete registered owner, ancestry, or revision");
  const receipts=new WeakSet<Navigation>();
  const scopeCheck=(asked:Scope)=>scope.safeParse(asked).success&&exactScope(p.scope,asked);
  const validPin=(now:number)=>Number.isSafeInteger(now)&&p.registeredAt<=now&&now<=p.expiresAt;
  function age(now:number,at:number){
    const reference=p.mode==="archived"?p.asOf:now;
    return reference<=now&&at<=reference&&reference-at<=horizon;
  }

  function select(capture:Capture,html:string,asked:Scope):Navigation|ReturnType<typeof blocked>{
    const now=clock();
    if(!scopeCheck(asked))return blocked("scope-mismatch");
    if(!validPin(now))return blocked("expired-pin");
    if(!captureMatches(capture,p.navigationUrl,"GET","ordinary-public-navigation"))return blocked("transport-mismatch");
    if(!age(now,capture.at))return blocked("not-fresh");
    if(typeof html!=="string"||Buffer.byteLength(html)>maxBytes)return blocked("invalid-navigation");
    const reason=navigationMatch(html,p);
    if(reason)return blocked(reason);
    const receipt:Navigation=Object.freeze({state:p.mode==="fresh"?"navigation-selected":"archived-navigation-selected",
      id:leaf.id,canonicalPage:p.canonicalPage,observedAt:capture.at,canAssertCurrent:false});
    receipts.add(receipt);
    return receipt;
  }

  function confirm(nav:Navigation,capture:Capture,raw:unknown,asked:Scope){
    const now=clock();
    if(!scopeCheck(asked))return blocked("scope-mismatch");
    if(!validPin(now))return blocked("expired-pin");
    if(!receipts.has(nav))return blocked("unverified-navigation");
    if(!captureMatches(capture,p.owner+publicNsuMenuEndpoint,"POST","public-static-menu-response"))return blocked("transport-mismatch");
    if(capture.at<nav.observedAt||!age(now,nav.observedAt)||!age(now,capture.at))return blocked("not-fresh");
    const envelope=raw as {code?:unknown;body?:unknown}|null;
    const body=envelope?.code===10000?verifiedNsuPublicMenu(envelope.body,leaf.id):null;
    if(!body||body.title!==leaf.title)return blocked("visibility-or-identity");
    if(body.last_modified_date!==p.expectedRevision||Date.parse(p.expectedRevision)>capture.at||
      Buffer.byteLength(body.content.data.html)>maxBytes||digest(body.content.data.html)!==p.expectedHtmlSha256)
      return blocked("revision-mismatch");
    return {state:p.mode==="fresh"?"fresh-public-static-body" as const:"archived-public-static-body" as const,
      id:leaf.id,canonicalPage:p.canonicalPage,observedAt:capture.at,canAssertCurrent:false as const};
  }
  return {select,confirm};
}
