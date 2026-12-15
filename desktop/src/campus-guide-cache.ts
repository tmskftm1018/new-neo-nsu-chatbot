import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CampusMenuTarget } from "./campus-coverage.ts";
import type { Bundle } from "./documents.ts";
import { htmlVersion } from "./html-tables.ts";
import { nsuSite } from "./nsu-source.ts";

export const guideCacheFilename = "nsu-guide-bodies-v1.json";
export const guideFreshnessMs = 10 * 60_000;
const maximumAgeMs = 45 * 86_400_000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_RECORD = 96 * 1024;
const MAX_ENTRIES = 96;
const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
const revision = /최신|현재|지금|오늘|내일|모레|요즘|이번|최근|다음|지난|올해|작년|개정|변경|바뀌|바뀐|바뀌었|정정|개편|갱신|새로|수정|취소|폐지|연장s*(?:운영|공고|공지|신청|기간)|중단|재개|휴관|방학|시험s*기간|공휴일|예정|마감|접수s*(?:중|날짜|기간|일정)|(?:신청|모집|발표)s*(?:날짜|기간|일정)|20\d{2}|[12]\s*학기|\d{1,2}\s*월\s*\d{1,2}\s*일/i;
const snapshotIntent = /(?:(?:저장|보관)(?:된\s*(?:공식\s*)?(?:원문|안내|자료|본문|페이지)|본)|캐시)\s*(?:만(?:으로)?|기준(?:으로)?|에서(?:만)?)(?![가-힣])/g;
export function storedGuideTopic(question: string) {
  const normalized = question.normalize("NFKC");
  const topic = normalized.replace(snapshotIntent, "").trim();
  return topic !== normalized.trim() && topic && !revision.test(topic) && !/https?:/i.test(topic) ? topic : undefined;
}
export const canReuseFreshGuide = (question: string) => !revision.test(question.normalize("NFKC")) &&
  !/https?:|링크|첨부|다운로드|요강|정확한\s*일정|운영\s*시간|개관|폐관|몇\s*시/i.test(question);

// Only static routes that the existing first-party menus can discover. No
// arbitrary queries, member pages, binary resources or cross-origin aliases.
export function guideCacheAddress(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      !nsuSite(url.href) || /^(?:sso|login|auth|portal)[.]/i.test(url.hostname) || url.href.length > 750) return;
    if (url.search) {
      if (!/^\/(?:common)?$/.test(url.pathname) || [...url.searchParams].length !== 2 ||
        !/^page%?$/.test(url.searchParams.get("m1") ?? "") ||
        !/^[1-9]\d{0,8}%?$/.test(url.searchParams.get("menu_id") ?? "")) return;
      url.search = "";
      url.searchParams.set("m1", "page");
      const original = new URL(raw);
      url.searchParams.set("menu_id", original.searchParams.get("menu_id")!.replace(/%$/, ""));
    } else if (!/^\/(?:local\/html\/service_info\d+|(?:user\/)?content\/[a-z0-9][a-z0-9_./-]*|(?:guide|guides|service)\/[a-z0-9][a-z0-9_./-]*|kor\/\d+\/dept\/\d+)\/?$/i.test(url.pathname) ||
      /(?:^|\/)(?:login|logout|sso|member|signup|private|account|mypage|reserve|edit|download|search|admin)(?:[./_-]|$)|\.(?:pdf|hwp[x]?|zip|docx?|xlsx?)$/i.test(url.pathname)) return;
    return url.href;
  } catch { return; }
}

const grid = z.object({
  table:z.number().int().positive().max(40), row:z.number().int().positive().max(500),
  columns:z.array(z.string().max(480)).min(2).max(32), cells:z.array(z.string().max(1200).nullable()).min(2).max(32),
  caption:z.string().max(100).optional(),
  merged:z.array(z.object({
    column:z.number().int().positive().max(32),fromRow:z.number().int().positive().max(500),
    fromColumn:z.number().int().positive().max(32),value:z.string().max(1000),
  })).max(32).optional(),
});
const line = z.object({
  start:z.number().int().nonnegative().max(1250), text:z.string().min(1).max(1250),
  header:z.string().max(480), heading:z.boolean().optional(),grid,
});
const row = z.object({
  text:z.string().trim().min(8).max(1250), tableRows:z.array(line).max(120).optional(),
  modifiedAt:z.string().regex(/^20\d{2}-\d{2}-\d{2}(?:[T ][0-9:.+Z-]{5,30})?$/).optional(),
  board:z.string().max(180).optional(),
}).refine(p=>p.tableRows?.every(t=>p.text.slice(t.start,t.start+t.text.length)===t.text&&
    t.grid.columns.length===t.grid.cells.length&&t.grid.cells.join(" ").replace(/\s+/g," ").trim()===t.text)??true);
const record = z.object({
  key:z.string().max(750), url:z.string().max(750), title:z.string().trim().min(1).max(200),
  targetTitle:z.string().trim().min(1).max(200), group:z.string().max(180),
  verifiedAt:z.number().int().positive(), live:z.boolean(),
  passages:z.array(row).min(1).max(64),
}).refine(r=>guideCacheAddress(r.url)===r.key);
type Saved = z.infer<typeof record>;

const kst = (milliseconds: number) => new Intl.DateTimeFormat("sv-SE",{
  timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
}).format(milliseconds) + " (한국 시간)";
function asBundle(saved:Saved, historical:boolean):Bundle{
  const timestamp=kst(saved.verifiedAt);
  return {
    url:saved.url,title:saved.title,htmlVersion,
    links:[],
    passages:structuredClone(saved.passages).map(p=>({
      ...p,id:"",title:saved.title,url:saved.url,publisherUrl:saved.url,kind:"official",
    })),
    notices:[historical? `공식 페이지를 ${timestamp}에 저장한 내용이에요. 현재도 같은지는 확인하지 않았어요.` :
      `${timestamp}에 확인한 공식 안내를 다시 사용했어요.`],
  };
}

export function createGuideBodyCache(directory?: string, now = Date.now) {
  const filename = directory && join(directory, guideCacheFilename);
  const state = new Map<string, Saved>();
  const validAge = (r:Saved) => {
    const age=now()-r.verifiedAt;
    return age>=0&&age<=maximumAgeMs;
  };
  const ready=(async()=>{
    if(!filename)return;
    try{
      const stat=await lstat(filename);
      if(!stat.isFile()||stat.size>MAX_BYTES)return;
      const file=await open(filename,"r");
      let payload:unknown;
      try{
        const buffer=Buffer.alloc(MAX_BYTES+1);
        const {bytesRead}=await file.read(buffer,0,buffer.length,0);
        if(bytesRead>MAX_BYTES)return;
        payload=JSON.parse(buffer.toString("utf8",0,bytesRead));
      }finally{await file.close();}
      if(!payload||typeof payload!=="object"||!("htmlVersion" in payload)||payload.htmlVersion!==htmlVersion||
        !("entries" in payload)||!Array.isArray(payload.entries))return;
      for(const data of payload.entries.slice(0,MAX_ENTRIES)){
        const s=record.safeParse(data);
        if(s.success&&validAge(s.data)&&bytes(s.data)<=MAX_RECORD)state.set(s.data.key,s.data);
      }
    }catch{/* Missing, corrupt or obsolete snapshots never block live reads. */}
  })();
  let changed=false;
  let saving:Promise<unknown>=Promise.resolve();

  function remember(target:CampusMenuTarget,bundle:Bundle|null){
    const key=guideCacheAddress(target.url);
    if(!filename||!key||target.dynamic||!target.title)return;
    const prior=state.get(key);
    const passages=bundle?.passages.filter(p=>p.kind==="official"&&!p.extraction&&!p.page&&!p.locator&&!p.fileName&&
      !p.externalPdf&&p.url===bundle.url&&(!p.publisherUrl||p.publisherUrl===bundle.url));
    // The internal publisher URL must equal the requested target, including
    // host, exact path and static menu identity. Never associate redirects
    // to another page or externally published extracts with this target.
    const checked=bundle?.htmlVersion===htmlVersion&&guideCacheAddress(bundle.url)===key&&
      !bundle.notices.length&&passages?.length===bundle.passages.length&&passages.length>0&&
      record.safeParse({key,url:bundle.url,title:bundle.title,targetTitle:target.title,group:target.group,
        verifiedAt:now(),live:true,passages:passages.map(({text,tableRows,modifiedAt,board})=>({
          text,tableRows,board,modifiedAt:modifiedAt&&/^20\d{2}-\d{2}-\d{2}(?:[T ][0-9:.+Z-]{5,30})?$/.test(modifiedAt)?modifiedAt:undefined,
        }))});
    if(checked&&checked.success&&bytes(checked.data)<=MAX_RECORD){
      state.delete(key);state.set(key,checked.data);changed=true;
    }else if(prior?.live){
      // Retain explicit archive access, but after failed/invalid current
      // reads do not reuse this page as recently verified for ordinary asks.
      state.set(key,{...prior,live:false});changed=true;
    }
  }

  function read(target:CampusMenuTarget, historical=false){
    const key=guideCacheAddress(target.url);
    const found=key&&state.get(key);
    if(!found||target.dynamic||target.title!==found.targetTitle||!validAge(found)||
      !historical&&(!found.live||now()-found.verifiedAt>guideFreshnessMs))return;
    return asBundle(found,historical);
  }

  function targets(origin:string) {
    return [...state.values()].filter(r=>validAge(r)&&new URL(r.key).origin===origin)
      .map(r=>({url:r.url,title:r.targetTitle,group:r.group} satisfies CampusMenuTarget));
  }

  function save(){
    saving=saving.catch(()=>undefined).then(async()=>{
      if(!directory||!filename||!changed)return;
      const entries=[...state.values()].filter(validAge).sort((a,b)=>b.verifiedAt-a.verifiedAt);
      let budget=MAX_BYTES-100;
      const keep:Saved[]=[];
      for(const item of entries){
        const cost=bytes(item)+1;
        if(keep.length===MAX_ENTRIES||cost>budget)break;
        keep.push(item);budget-=cost;
      }
      const retained=new Set(keep.map(r=>r.key));
      for(const key of state.keys())if(!retained.has(key))state.delete(key);
      changed=false;
      const tmp=filename+"."+randomUUID()+".tmp";
      try{
        await mkdir(directory,{recursive:true});
        await writeFile(tmp,JSON.stringify({htmlVersion,entries:keep}),{mode:0o600,flag:"wx"});
        await rename(tmp,filename);
      }catch{
        changed=true;
        await unlink(tmp).catch(()=>undefined);
      }
    });
    return saving;
  }
  return {ready,remember,read,targets,save};
}
