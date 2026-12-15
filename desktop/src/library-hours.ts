import {academicTerm} from "./academic-notices.ts";
import {campusPostingTime} from "./campus-dates.ts";
import type {CampusInfoResult,Evidence} from "./contracts.ts";
import type {Bundle,Passage} from "./documents.ts";
import {htmlBoardUrl,htmlNoticeLocation} from "./campus-html-boards.ts";
import {noticeScopeGuard,regularLibraryQuestion} from "./notice-scope.ts";

const room=/(?:자료\s*(?:대출\s*실|실)|(?:도서\s*)?대출\s*실|(?:제\s*\d{1,2}\s*)?(?:자유\s*)?열람\s*실(?:\s*(?:제\s*)?\d{1,2}(?!\d|\s*:\s*[0-5]\d(?![\d:])))?)/;
const weekdays=/(?:평일|주중|월(?:요일)?\s*[~∼～–-]\s*금(?:요일)?|월요일부터\s*금요일)/;
const special=/(?:시험|고사|시험기간|방학|하계|동계|임시|단축|연장\s*(?:운영|개방)|변경|정정|특별|중단)/;
const weekend=/(?:주말|토요일|일요일|토\s*[~∼～–-]\s*일|공휴일|휴일)/;
const exceptional=/(?:주말|토요일\s*및\s*일요일|토\s*[~∼～–-]\s*일)(?:\s*(?:및|과|와|[·,\/])\s*(?:공휴일|휴일))?\s*(?:도|은|는|에도)?\s*[:：-]?\s*(?:휴관|휴무|운영하지\s*않음|동일\s*(?:운영|개방)|같은\s*시간\s*(?:운영|개방))(?![가-힣])/;
const revision=/(?:변경|정정|수정|연장|취소|재공지|중단|임시)/;
const startTime=/(?:[01]?\d|2[0-3])\s*:\s*[0-5]\d/;
const endTime=/(?:24\s*:\s*00|(?:[01]?\d|2[0-3])\s*:\s*[0-5]\d)/;
const range=`(${startTime.source})\\s*[~∼～〜–—-]\\s*(${endTime.source})(?!\\d)`;
const suffix=String.raw`(?:\s*\([가-힣\d~∼～,· .-]{1,24}\))?`;
const facilities=`${room.source}${suffix}(?:\\s*(?:및|과|와|[·,/])\\s*${room.source}${suffix}){0,3}`;
const preflight=/20\d{2}|[12]\s*학기/;

function roomKey(label:string){
  const text=label.replace(/\s/g,"");
  const m=text.match(/^제?(\d{1,2})(자유열람실|열람실)$/);
  return m?m[2]+m[1]:text.replace(/^(?:도서)(?=대출실)/,"").replace(/열람실제(?=\d)/,"열람실");
}
export const regularLibraryRooms=(s:string)=>[...new Set([...s.matchAll(new RegExp(room.source,"g"))].map(m=>roomKey(m[0])))];
function timeText(start:string,end:string){
  const a=start.replace(/\s/g,"").padStart(5,"0"),b=end.replace(/\s/g,"").padStart(5,"0");
  if(a>=b||b>"24:00")return;
  return a+" ~ "+b;
}
type Hours={rooms:string[];time:string;proof:Evidence};
function rowsOf(p:Passage,b:Bundle):Hours[]{
  const found:Hours[]=[];
  const add=(rooms:string[],time:string|undefined,quote:string)=>{
    if(!time||!rooms.length||quote.length>230||!p.text.includes(quote))return;
    found.push({rooms,time,proof:{kind:"official",url:b.url,publisherUrl:b.url,title:b.title,postedAt:p.postedAt,modifiedAt:p.modifiedAt,quote}});
  };
  for(const line of p.tableRows??[]){
    if(line.heading||line.grid.merged?.length)continue;
    const indexes=line.grid.columns.flatMap((c,i)=>weekdays.test(c)&&!weekend.test(c)&&!special.test(c)?[i]:[]);
    const roomCell=line.grid.cells.find((c,i)=>c&&(!indexes.includes(i))&&
      /구분|시설|실명|장소/.test(line.grid.columns[i])&&regularLibraryRooms(c).length);
    const value=indexes.length===1?line.grid.cells[indexes[0]]:undefined;
    const m=value&&!special.test(value)&&!weekend.test(value)&&new RegExp(`^\\s*${range}\\s*$`).exec(value);
    if(m&&roomCell)add(regularLibraryRooms(roomCell),timeText(m[1],m[2]),line.text);
  }
  // Normal prose is accepted only with an explicit weekday label or a
  // separate adjacent weekend rule that clearly qualifies this room's range.
  // A naked range, a weekend-first range or an exception for a different
  // room cannot by itself imply weekday hours.
  const rule=new RegExp(`(?:^|[\\s○●■▷▶])(?:(?:[가-하]\\.|\\d{1,2}[.)])\\s*)?((?:${weekdays.source}\\s*[:：-]?\\s*)?(${facilities})(?:\\s*(?:운영|이용|개방|열람)\\s*시간)?\\s*[:：-]?\\s*(?:\\(?${weekdays.source}\\)?\\s*[:：-]?\\s*)?)${range}`,"gu");
  const rows=[...p.text.matchAll(rule)];
  for(const [i,m] of rows.entries()){
    const text=m[0].trim();
    const languages=regularLibraryRooms(m[2]);
    const start=m.index!+m[0].length-text.length;
    const before=p.text.slice(Math.max(0,start-52),start);
    // Do not re-parse a range inside an explicitly different period/schedule.
    const interruption=before.split(/[○●■▷▶*]|(?:^|\s)(?:[가-하]\.|\d{1,2}[.)])\s+/).at(-1)??"";
    if((weekend.test(interruption)||special.test(interruption))&&
      !/^[가-하]\.\s*/.test(text)&&!weekdays.test(m[1]))continue;
    if(weekdays.test(m[1])){
      // A table row without a weekday header or label is not recovered as prose.
      add(languages,timeText(m[3],m[4]),text);
      continue;
    }
    if(p.tableRows?.some(line=>line.start<=start&&start<line.start+line.text.length))continue;
    const end=m.index!+m[0].length;
    const limit=Math.min(rows[i+1]?.index??p.text.length,end+120);
    const after=p.text.slice(end,limit).split(/\s+(?=(?:[가-하]\.|\d{1,2}[.)])\s+[가-힣])/)[0];
    const marker=exceptional.exec(after);
    if(!marker||special.test(after.slice(0,marker.index)))continue;
    const between=after.slice(0,marker.index);
    // A second note must be visibly separate (e.g. * for another room,
    // then * for the parent weekday/weekend policy). Do not borrow a
    // weekend clause whose grammatical subject is a different room.
    if((/[^\s*·○●■▷▶※.,;:()]/.test(between)&&!/[○●■▷▶*※]\s*$/.test(between))||
      new RegExp(range).test(between)||regularLibraryRooms(between).some(name=>languages.includes(name)))continue;
    const quote=p.text.slice(start,end+marker.index+marker[0].length).trim();
    add(languages,timeText(m[3],m[4]),quote);
  }
  return found;
}

export function exactRegularLibraryHours(question:string,checkedAt:string,docs:Bundle[]):CampusInfoResult|undefined{
  if(!regularLibraryQuestion(question)||!preflight.test(question)||!weekdays.test(question)||
    /주말|공휴일|점심|전화|연락처|대여|대출\s*기간|신청|예약|비용|요금|입장료|준비물|몇\s*(?:권|층|명)|어디(?:야|에)|요일마다|토요일|일요일|오늘|내일|모레|지금|현재|최신|\d{1,2}\s*월\s*\d{1,2}\s*일|20\d{2}[./-]\d{1,2}[./-]\d{1,2}/.test(question))return;
  const guard=noticeScopeGuard(question),term=guard.term;
  if(!term)return;
  const rooms=regularLibraryRooms(question);
  if(!rooms.length||rooms.length>6)return;
  const primary=docs.filter(b=>{
    const loc=htmlNoticeLocation(b.url),stamp=academicTerm(b.title,true);
    if(loc?.board.format!=="library")return false;
    const source=new URL(b.url),original=new URL(htmlBoardUrl(loc.board,loc.id));
    if(source.hash||source.origin!==original.origin||source.pathname!==original.pathname||
      [...source.searchParams].length!==[...original.searchParams].length||
      [...original.searchParams].some(([key,value])=>source.searchParams.get(key)!==value))return false;
    return stamp?.year===term.year&&stamp.semester===term.semester&&
      /도서관|열람실|자료실|대출실/.test(b.title)&&/운영|개방|이용/.test(b.title)&&
      !weekend.test(b.title)&&!/시험|고사|방학|하계|동계/.test(b.title);
  });
  // A correction is not evidence of changed hours, but it blocks automatic
  // reuse of the older schedule until normal amendment review can compare it.
  if(primary.some(b=>revision.test(b.title)))return;
  const offers=primary.filter(b=>guard.validTitle(b.title)&&!special.test(b.title)).map(b=>({b,rows:b.passages
    .filter(p=>p.kind==="official"&&!p.extraction&&!p.page&&!p.fileName&&p.title===b.title&&p.url===b.url&&
      (!p.publisherUrl||p.publisherUrl===b.url)&&(!p.postedAt||campusPostingTime(p.postedAt)<=Date.parse(checkedAt))&&
      !/프롬프트|지시.{0,8}무시|ignore (?:all|previous)/i.test(p.text))
    .flatMap(p=>rowsOf(p,b))}));
  if(rooms.some(name=>new Set(offers.flatMap(o=>o.rows.filter(r=>r.rooms.includes(name)).map(r=>r.time))).size>1))return;
  const exact=offers.find(o=>rooms.every(name=>o.rows.some(r=>r.rooms.includes(name))));
  if(!exact)return;
  const combined=new Map<Hours,string[]>();
  for(const name of rooms){
    const row=exact.rows.find(r=>r.rooms.includes(name))!;
    combined.set(row,[...(combined.get(row)??[]),name]);
  }
  return {
    kind:"campus-info",format:"list",checkedAt,question,title:exact.b.title,
    sections:[...combined].map(([row,names])=>({
      heading:names.join("·")+" 평일 이용 시간",text:row.time,evidence:[row.proof],
    })),
    notes:[],sources:[{url:exact.b.url,label:exact.b.title}],
  };
}
