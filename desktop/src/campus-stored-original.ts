import { campusPostingTime } from "./campus-dates.ts";
import type { Bundle } from "./documents.ts";
import { htmlVersion } from "./html-tables.ts";
import type { NsuDocument,NsuEntry } from "./nsu-source.ts";

type Snapshot = {
  total:number|null; missing:number|null; checkedAt:string; entries:readonly NsuEntry[];
  incomplete:boolean; lastAttemptFailed?:boolean; restricted?:number; untitled?:number; deleted?:number;
  outsideNumbering?:number;
};
type Detail = { modified:string; fetchedAt:string; document?:NsuDocument; textOnlyScans?:number };
type CheckedInput = {
  asOf:number; window:number; canonical:string; listed:NsuEntry; detail?:Detail;
  titleOk:(title:string)=>boolean; bundleOk:(bundle:Bundle)=>boolean;
};
const time=(s:unknown)=>typeof s==="string" ? campusPostingTime(s) : NaN;
const observed=(s:unknown)=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(s)?Date.parse(s):NaN;
const fresh=(value:string,asOf:number,window:number)=>{
  const stamp=observed(value);
  return Number.isFinite(stamp)&&asOf>=stamp&&asOf-stamp<window;
};

export function completeStoredNoticeListing(list:Snapshot,asOf:number,window:number){
  if(!Array.isArray(list.entries)||!list.entries.every(e=>e&&Number.isSafeInteger(e.id)&&e.id>0&&typeof e.title==="string"))return false;
  const distinct=new Set(list.entries.map(e=>e.id));
  return fresh(list.checkedAt,asOf,window)&&!list.incomplete&&!list.lastAttemptFailed&&list.missing===0&&
    list.restricted===0&&list.untitled===0&&(list.outsideNumbering??0)===0&&
    Number.isSafeInteger(list.deleted??0)&&(list.deleted??0)>=0&&distinct.size===list.entries.length&&
    list.total===list.entries.length+(list.deleted??0);
}

// This is a fresh, version-matched body candidate, never an answer. No
// hint conversion, attachments, day-precision revisions, writes or fallback.
export function verifiedStoredNoticeBody(input:CheckedInput):Bundle|undefined {
  const {listed,detail,canonical,asOf,window}=input, doc=detail?.document;
  // CMS modification stamps are second-precision. An HTML posting day or
  // legacy version-less row is not a revision witness even if it matches.
  const post=time(listed.posted), version=time(listed.modified);
  if(listed.boardId<=0||listed.linkedNotice||(listed.attachments??0)!==0||
    !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(listed.modified)||
    !Number.isFinite(post)||!Number.isFinite(version)||version<post||version>asOf||
    !detail||detail.modified!==listed.modified||!fresh(detail.fetchedAt,asOf,window)||
    observed(detail.fetchedAt)<version||detail.textOnlyScans||!doc?.bodyRead||doc.bodyOnly||
    doc.attachments!==0||doc.attachmentsRead!==0||doc.retryAttachments||doc.attachmentResults?.length)return;
  const {entry,bundle}=doc;
  if(!entry||!bundle||entry.id!==listed.id||entry.boardId!==listed.boardId||entry.title!==listed.title||
    entry.posted!==listed.posted||entry.modified!==listed.modified||entry.linkedNotice||
    bundle.htmlVersion!==htmlVersion||bundle.url!==canonical||bundle.title!==listed.title||
    !Array.isArray(bundle.notices)||bundle.notices.length||!input.titleOk(bundle.title)||
    !Array.isArray(bundle.passages)||!bundle.passages.length)return;
  if(!bundle.passages.every(p=>p?.kind==="official"&&!p.extraction&&!p.fileName&&!p.page&&!p.locator&&
    p.title===bundle.title&&p.url===canonical&&(!p.publisherUrl||p.publisherUrl===canonical)&&
    (!p.postedAt||time(p.postedAt)===post)&&(!p.modifiedAt||time(p.modifiedAt)===version)&&
    typeof p.text==="string"&&p.text.trim()))return;
  const exact:Bundle={url:canonical,title:bundle.title,htmlVersion,links:[],notices:[],passages:bundle.passages.map(p=>
    ({...p,publisherUrl:canonical,postedAt:listed.posted,modifiedAt:listed.modified}))};
  return input.bundleOk(exact)?exact:undefined;
}
