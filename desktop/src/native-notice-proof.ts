// Stable, non-sensitive failure codes for offline/fixture source funnels.
// Never include a page, query, HTML, title or credential in these metrics.
export type NativeNoticeStage="unregistered"|"unreachable"|"identity"|"shape"|"restricted"|
  "date-unavailable"|"date-conflict"|"listing-change";
export class NativeNoticeReadError extends Error {
  readonly stage:NativeNoticeStage;
  constructor(stage:NativeNoticeStage,message:string){super(message);this.stage=stage;}
}

type DateCheck={date:string;reason?:undefined}|{date?:undefined;reason:"date-unavailable"|"date-conflict"};
const visibleDate=/(?<!\d)(\d{4}|\d{2})[.-](\d{2})[.-](\d{2})(?!\d)/g;
const machineDate=/^(20\d{2}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)?)?$/;
function validDay(s:string){
  const m=/^(20\d{2})-(\d{2})-(\d{2})$/.exec(s);
  if(!m)return false;
  const day=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
  return day.getUTCMonth()+1===+m[2]&&day.getUTCDate()===+m[3];
}

// All inputs must come from the board's existing verified publication-date
// field, not article prose, global metadata or a guessed cached date. Use the
// publisher's stated local day, never silently shift an ISO day by timezone.
export function nativePublicationDay(visible:string,machine:(string|undefined)[]):DateCheck{
  if(visible.length>800||machine.length>4)return {reason:"date-unavailable"};
  const nonPublishing=/수정\s*(?:일|날짜)|변경\s*(?:일|날짜)|마감\s*(?:일|날짜)|행사\s*(?:일|날짜)|updated|modified/i;
  if(nonPublishing.test(visible)&&(machine.length||!/등록\s*일|작성\s*일|게시\s*일|공지\s*일/.test(visible)))return {reason:"date-unavailable"};
  const text=[...visible.matchAll(visibleDate)].map(([,yy,mm,dd])=>[yy.length===2?"20"+yy:yy,mm,dd].join("-"));
  const structured=machine.map(value=>machineDate.exec(value?.trim()??"")?.[1]??"");
  const cand=[...text,...structured];
  if(!cand.length||cand.some(day=>!validDay(day)))return {reason:"date-unavailable"};
  const unique=[...new Set(cand)];
  return unique.length===1?{date:unique[0]}:{reason:"date-conflict"};
}
