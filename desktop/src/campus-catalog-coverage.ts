import { campusPostingTime } from "./campus-dates.ts";
import type { NsuDocument,NsuEntry } from "./nsu-source.ts";

type Listing = {
  boardId:number; checkedAt:string; total:number|null; missing:number|null; entries:readonly NsuEntry[];
  incomplete:boolean; outsideNumbering?:number; lastAttemptFailed?:boolean;
  restricted?:number; untitled?:number; deleted?:number;
};
type Detail = { fetchedAt:string; modified:string; document?:NsuDocument };
export type CoverageInput = {
  asOf:string; boardIds:readonly number[];
  dateWindow?:{fromDay:string;throughDay:string};
  // Exact known originals selected by a separate local evaluation. Only
  // aggregate counts leave the projection; the article IDs never do.
  originals?:readonly {boardId:number;id:number}[];
};
type ListingState = "fresh-accounted"|"stale-accounted"|"retained"|"incomplete"|"unknown";
type BodyState = "fresh"|"stale"|"unverified"|"unobserved";
type View = {
  listings:readonly Listing[]; details:Readonly<Record<string,Detail>>;
  canonical:(entry:NsuEntry)=>string|undefined; registeredBoard:(id:number)=>boolean;
};
const day=(ms:number)=>Number.isFinite(ms)&&Math.abs(ms)<8.6e15?new Date(ms+9*3600_000).toISOString().slice(0,10):undefined;
const validDay=(v:string)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const date=new Date(v+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===v;
};
const publishTime=(value:unknown)=>typeof value==="string"&&validDay(value.slice(0,10))?campusPostingTime(value):NaN;
const localDay=(value:string)=>day(publishTime(value));
const stamp=(value:string)=>typeof value==="string"&&value.length<60&&validDay(value.slice(0,10))&&
  /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
const count=(n:number|null|undefined):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const freshFor=10*60_000; // reporting age, not an answer eligibility rule.
const bodyCounts=():Record<BodyState,number>=>({fresh:0,stale:0,unverified:0,unobserved:0});

function bodyState(view:View,entry:NsuEntry,asOf:number):BodyState {
  const prior=view.details[entry.boardId+":"+entry.id];
  if(!prior)return "unobserved";
  const checked=stamp(prior.fetchedAt);
  if(!Number.isFinite(checked)||checked>asOf)return "unobserved";
  const doc=prior.document,actual=doc?.entry, url=view.canonical(entry);
  const posted=publishTime(entry.posted),modified=publishTime(entry.modified);
  if(!doc?.bodyRead||!actual||!url||checked<modified||!Number.isFinite(posted)||!Number.isFinite(modified)||modified<posted||
    prior.modified!==entry.modified||actual.id!==entry.id||actual.boardId!==entry.boardId||actual.linkedNotice||
    actual.title!==entry.title||actual.posted!==entry.posted||actual.modified!==entry.modified||
    doc.bundle?.title!==entry.title||doc.bundle?.url!==url||!Array.isArray(doc.bundle?.passages))return "unverified";
  const plain=doc.bundle.passages.filter(p=>p?.kind==="official"&&!p.extraction&&!p.fileName&&!p.page&&!p.locator);
  if(!plain.length||!plain.every(p=>p.url===url&&(!p.publisherUrl||p.publisherUrl===url)&&p.title===entry.title&&
    typeof p.text==="string"&&p.text.trim()&&(!p.postedAt||publishTime(p.postedAt)===posted)&&
    (!p.modifiedAt||publishTime(p.modifiedAt)===modified)))return "unverified";
  return asOf-checked<freshFor?"fresh":"stale";
}

/** Local projection only. Accounted means numbered public-board slots at a
 * recorded check, not complete date, subject, authority or body coverage.
 * Neither historical listings nor exact stored body checks assert currentness.
 */
export function measureCampusCoverage(view:View,input:CoverageInput){
  const asOf=stamp(input.asOf),asOfDay=day(asOf),requested=input.dateWindow;
  if(!asOfDay||input.boardIds.length>512||(input.originals?.length??0)>2000||
    requested&&(!validDay(requested.fromDay)||!validDay(requested.throughDay)||requested.fromDay>requested.throughDay))return undefined;
  const scope=new Set(input.boardIds);
  const ignoredBoards=[...scope].filter(id=>!view.registeredBoard(id)).length;
  const known=[...scope].filter(id=>view.registeredBoard(id)).sort((a,b)=>a-b);
  const distinct=new Map<number,Set<number>>();
  for(const ref of input.originals??[]){
    if(!scope.has(ref.boardId)||!view.registeredBoard(ref.boardId)||!Number.isSafeInteger(ref.id)||ref.id<1)continue;
    let ids=distinct.get(ref.boardId);
    if(!ids){ids=new Set();distinct.set(ref.boardId,ids);}
    ids.add(ref.id);
  }
  const boards=known.map(boardId=>{
    const matching=view.listings.filter(l=>l?.boardId===boardId);
    const one=matching.length===1?matching[0]:undefined;
    const visited=stamp(one?.checkedAt??"");
    const observable=one&&Number.isFinite(visited)&&visited<=asOf;
    const rows=new Map<number,NsuEntry>();
    let malformed=false;
    if(observable&&Array.isArray(one.entries))for(const row of one.entries){
      if(row?.boardId!==boardId||!Number.isSafeInteger(row.id)||row.id<1||rows.has(row.id)||
        typeof row.posted!=="string"||typeof row.modified!=="string"||typeof row.title!=="string"){
        malformed=true;continue;
      }
      rows.set(row.id,row);
    }
    const outside=one?.outsideNumbering??0,excluded=[one?.restricted??0,one?.untitled??0,one?.deleted??0];
    let listing:ListingState="unknown";
    if(observable){
      if(one.lastAttemptFailed)listing="retained";
      else if(one.incomplete||malformed||!Array.isArray(one.entries)||!count(one.total)||one.missing!==0||
        !count(outside)||outside>rows.size||!excluded.every(count)||rows.size-outside+excluded.reduce((a,b)=>a+b,0)!==one.total)
        listing="incomplete";
      else listing=asOf-visited<freshFor?"fresh-accounted":"stale-accounted";
    }
    let dated=0,undated=0,acceptedInWindow=bodyCounts();
    for(const entry of rows.values()){
      const posted=localDay(entry.posted);
      if(!posted||posted>asOfDay){undated++;continue;}
      if(!requested||posted>=requested.fromDay&&posted<=requested.throughDay){
        dated++;
        acceptedInWindow[bodyState(view,entry,asOf)]++;
      }
    }
    const refs=distinct.get(boardId)??new Set<number>();
    const tracked={requested:refs.size,seenInList:0,notObserved:refs.size,listedBodies:bodyCounts()};
    for(const id of refs){
      const entry=rows.get(id);
      // Seeing a listing is distinct from verifying the exact canonical
      // body at the same recorded version and still distinct from citing it.
      if(!entry)continue;
      tracked.seenInList++;
      tracked.notObserved--;
      tracked.listedBodies[bodyState(view,entry,asOf)]++;
    }
    return {boardId,listing,checkedDay:observable?day(visited):undefined,
      listedPublic:rows.size,excludedSlots:observable&&excluded.every(count)?excluded.reduce((a,b)=>a+b,0):undefined,
      listedInWindow:dated,unknownDate:undated,bodiesInWindow:acceptedInWindow,tracked};
  });
  return {kind:"local-board-coverage" as const,asOfDay,dateWindow:requested?
    {fromDay:requested.fromDay,throughDay:requested.throughDay}:undefined,
    observations:"independent-board-checks" as const,ignoredBoards,boards};
}
