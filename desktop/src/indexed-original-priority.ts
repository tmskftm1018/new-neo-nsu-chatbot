import { academicTerm } from "./academic-notices.ts";
import { campusPostingTime } from "./campus-dates.ts";
import type { Bundle } from "./documents.ts";
import type { NsuEntry } from "./nsu-source.ts";

type Known = {name:string; year:string; semester?:string; namedAccepts:(title:string)=>boolean; titleOk:(title:string)=>boolean};
const normalize=(s:string)=>s.normalize("NFKC").trim().replace(/\s+/g," ");
const key=(value:string)=>normalize(value).replace(/\s/g,"").toLowerCase();
const wrapped=/^(?:\[(?:공지|안내|모집|비교과|공식\s*공지)\]\s*){1,2}/;
const edition=/^(20\d{2})(?:\s*(?:학년도|년도|년))?(?:\s*[-.]?\s*([12])\s*학기)?\s+(?=\S)/;
const primaryRole=/\s+(?:(?:프로그램\s*)?(?:참가자|참여자|수강생)\s*)?(?:참가\s*안내|참여\s*안내|행사\s*안내|개최\s*안내|운영\s*안내|모집(?:\s*안내)?|신청\s*안내|접수\s*안내)$/;
const amendment=/정정|수정|변경|연장|취소|재공고|폐지|추가\s*모집/;
const secondary=/후기|결과\s*(?:보고|발표|안내)|수상자|합격자|발표자료|설명회/;
const baseWrap=/^[“"‘「『]([^”"’」』\n]{3,85})[”"’」』]$/;

function matchListing(entry:NsuEntry,intent:Known){
  const title=normalize(entry.title).replace(wrapped,"");
  if(secondary.test(title)||amendment.test(title))return false;
  const period=edition.exec(title);
  if(!period||period[1]!==intent.year||intent.semester&&period[2]!==intent.semester)return false;
  const remainder=title.slice(period[0].length);
  if(!primaryRole.test(remainder))return false;
  const own=remainder.replace(primaryRole,"").trim();
  // Spaces may vary; don't normalize away '+', ordinal, tracks or qualifiers.
  return key(baseWrap.exec(own)?.[1]??own)===key(intent.name);
}
type Scope={
  known:Known;
  eligible:readonly NsuEntry[];
  indexed:ReadonlyMap<string,NsuEntry>;
  participants:readonly NsuEntry[];
  canonical:(row:NsuEntry)=>string|undefined;
  now:number;
};
const idOf=(e:NsuEntry)=>e.boardId+":"+e.id;
export function indexedOriginalFirst({known,eligible,indexed,participants,canonical,now}:Scope):string|undefined {
  if(!known.name.trim()||!Number.isFinite(now)||participants.some(e=>amendment.test(e.title)&&
    known.namedAccepts(e.title)&&known.titleOk(e.title)))return;
  // A second same-name, same-edition original blocks priority even if an
  // unrelated ranker filtered it or one candidate has no body yet.
  const matching=new Set(participants.filter(e=>matchListing(e,known)&&known.titleOk(e.title)).map(idOf));
  if(matching.size!==1)return;
  for(const row of eligible){
    const identity=idOf(row),stored=indexed.get(identity);
    if(!matching.has(identity)||!stored||!matchListing(row,known)||row.boardId<=0||row.linkedNotice||
      !canonical(row)||stored.posted!==row.posted||stored.modified!==row.modified||stored.title!==row.title)continue;
    const published=campusPostingTime(row.posted), modified=campusPostingTime(row.modified);
    if(Number.isFinite(published)&&Number.isFinite(modified)&&published<=modified&&modified<=now)return identity;
  }
}

export function sameIndexedOriginalBody(entry:NsuEntry,actual:NsuEntry,bundle:Bundle,canonical:string,known:Known){
  if(actual.boardId!==entry.boardId||actual.id!==entry.id||actual.linkedNotice||
    actual.title!==entry.title||actual.posted!==entry.posted||actual.modified!==entry.modified||
    bundle.title!==entry.title||bundle.url!==canonical)return false;
  const own=bundle.passages.filter(p=>p.kind==="official"&&!p.extraction&&!p.fileName&&!p.page&&!p.locator&&
    p.title===entry.title&&p.url===canonical&&(!p.publisherUrl||p.publisherUrl===canonical)&&p.text.trim());
  if(!own.length)return false;
  // Reject a conflicting labelled edition in the actual publisher's lead.
  // Ordinary references elsewhere in the body are not version assertions.
  const lead=own[0].text.slice(0,170);
  const header=/^(?:행사명|프로그램명|과정명|교육명|대상\s*학기|운영\s*학기)\s*[:：]\s*/.exec(lead);
  const inBody=header?academicTerm(lead.slice(header[0].length),true):undefined;
  return !inBody||inBody.year===known.year&&(!known.semester||inBody.semester===known.semester);
}
