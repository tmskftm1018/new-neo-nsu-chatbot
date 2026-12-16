import {planned} from "./turn-plan.ts";
import { academicTerm } from "./academic-notices.ts";
import type { Bundle } from "./documents.ts";

const unique = (xs: string[]) => [...new Set(xs)];
const years = (s: string) => unique([...s.matchAll(/(?<!\d)(20\d\d)(?!\d)/g)].map(m=>m[1]));
const dates = (s: string) => [...s.matchAll(/(?<!\d)(20\d\d|\d\d)\s*(?:년|[./-])\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?!\d)/g)]
  .filter(m=>+m[2]>=1 && +m[2]<=12 && +m[3]>=1 && +m[3]<=31)
  .map(m=>[2000+(+m[1]%100),+m[2],+m[3]].join("-"));
const rounds = (s:string) => unique([...s.matchAll(/(?<!\d)(\d{1,2})\s*차(?!량|원|시|례|산업)/g)].map(m=>String(+m[1])));
const editions = (s:string) => unique([...s.matchAll(/제\s*(\d{1,3})\s*회(?!차)/g)].map(m=>String(+m[1])));
const single = (v:string[])=>v.length===1?v[0]:undefined;
const allows = (values:string[], target?:string)=>!target || !values.length || values.includes(target);

// Shared by school search, revision selection and subsequent citation checks.
// A generic word like "장학생" cannot identify a sponsoring institution.
export function sameNamedInstitution(question:string,title:string){
  const names=unique([...question.matchAll(/(?:^|[^가-힣])([가-힣]{2,12}(?:연구원|장학회|재단|진흥원|공단|협의회))(?:에서|이랑|의|가|은|는|이|을|를|와|과|도|에)?(?=$|[^가-힣])/g)]
    .map(m=>m[1]));
  if(names.length!==1||/비교|차이|다른/.test(question))return true;
  return title.replace(/\s/g,"").includes(names[0]);
}


const namedKinds=/부트\s*캠프|워크\s*숍|특강|세미나|공모전|아카데미|해커톤|경진\s*대회|캠프|대회/;
const word = (s:string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const nameStop=/^(?:[12]학기|학기|교내|공개|학교|관련|참가|참여|선발|신청|모집|안내|공지|공고|사업|비교과|프로그램|nsu|남서울대(?:학교)?|올라온|게시된|진행된|열린)$/i;
const secondaryAnnouncement=/결과\s*(?:발표|안내|보고)|선발\s*결과|후기|수기|성료|시상식|성과\s*공유|현장\s*사진|합격자|명단|오리엔테이션|설명회/;

// Institution, event category or a verbatim quotation alone cannot identify a programme.
export function namedNotice(question:string){
  const q=question.normalize("NFKC");
  if(/비교(?!과)|차이|둘 중|각\s*공지|사실\s*확인|맞(?:아|나요|는지)/.test(q))return;
  const year=q.match(/(?<!\d)20\d{2}\s*(?:학년도|년(?:도)?|(?=[-]))/);
  const tail=(year?q.slice(year.index!+year[0].length):q).slice(0,105);
  const quoted=[...tail.matchAll(/[“"‘「『]([^”"’」』\n]{4,65})[”"’」』]/g)];
  const type=namedKinds.exec(tail);
  const variant=tail.match(/(?:^|\s)(?:Plus|Pro|Basic|Advanced|Level\s*\d+)(?=\s|의|은|는|을|를|에서|[?,.]|$)/i);
  if(!year&&!quoted.length)return;
  if(!type&&!variant&&!quoted.length)return;
  const end=type?type.index+type[0].length:variant?variant.index!+variant[0].length:0;
  const raw=(quoted.length===1?quoted[0][1]:tail.slice(0,end)).trim().replace(/^[\s\-–]*(?:[12]\s*학기)?[\s\-–]*/,"");
  if(!raw||raw.length>85)return;
  const typeName=word(quoted.length===1?(namedKinds.exec(raw)?.[0]??""):(type?.[0]??""));
  const name=typeName&&!quoted.length?raw.slice(0,raw.length-(type?.[0].length??0)):raw;
  const anchors=[...new Set((name.match(/[가-힣A-Za-z0-9]+/g)??[]).map(t=>word(t.length>2?t.replace(/(?:에서는|에서|으로|와|과|의|은|는|을|를)$/,""):t))
    .filter(t=>t.length>=2&&!nameStop.test(t)&&!/^\d+$|학과$|학부$/.test(t)&&t!==typeName))];
  if(!anchors.length||anchors.join("").length<3)return;
  const strictAd=/신청|접수|지원|모집|선발|정원/.test(q)&&!secondaryAnnouncement.test(q);
  // Some boards abbreviate "series: subtitle" to just the series. A prefix
  // may open a candidate, but only the full name in its own lead can verify it.
  const pair=quoted.length===1?raw.split(/[:：]/).map(word):[];
  const series=pair.length===2&&pair.every(p=>p.length>=4)?pair[0]:"";
  const full=word(raw);
  const accepts=(title:string)=>{
    const normalized=word(title);
    if(series)return normalized.includes(series)&&(!strictAd||!secondaryAnnouncement.test(title));
    const matched=anchors.filter(token=>normalized.includes(token));
    const discriminator=anchors.filter(token=>token.length>=3);
    return (!typeName||normalized.includes(typeName))&&
      (anchors.length<=2 ? matched.length===anchors.length :
        matched.length>=Math.max(2,Math.ceil(anchors.length*.65))&&
        (!discriminator.length||matched.some(t=>discriminator.includes(t))))&&
      (!variant||normalized.includes(word(variant[0])))&&(!strictAd||!secondaryAnnouncement.test(title));
  };
  const keyword=anchors.filter(a=>/^[가-힣]+$/.test(a)).sort((a,b)=>b.length-a.length)[0]??anchors[0];
  const exactSeries=(title:string,lead:string)=>!series||word(title).includes(full)||word(lead).includes(full);
  return {accepts,keyword,series,exactSeries,officialName:raw};
}

const librarySpecial=/시험\s*(?:기간|대비)|(?:중간|기말)\s*(?:고사|평가)|고사\s*기간|연장\s*운영|단축\s*운영|임시|특별\s*운영|휴관|휴무|방학|공휴일/;
export function regularLibraryQuestion(q:string){
  return /도서관|열람실|자료실|대출실/.test(q)&&
    /운영\s*안내|평소|학기\s*중|정규|일반|(?:20\d{2}(?:학년도|년)?[-\s]*)?[12]\s*학기/.test(q)&&
    !librarySpecial.test(q)&&/운영\s*시간|이용\s*시간|개방\s*시간|평일|주중|월\s*[~∼–-]\s*금|몇\s*시/.test(q);
}

// The user's constraints must survive even when a generated search term omits them.
// A date describing a personal situation or a proposed answer is not a notice ID.
export const noticeScopeGuard=planned(deriveScope);
function deriveScope(question:string) {
  const compare = /비교(?!과)|차이|맞아|맞나요|사실|학번|입학한|입학생|전역|졸업예정/.test(question);
  const year = !compare ? single(years(question)) : undefined;
  const term = !compare ? academicTerm(question,true) : undefined;
  const date = year && !/이전|이후|가능|부터|까지|기준으로|기준일/.test(question)
    ? single(unique(dates(question))) : undefined;
  const round = !compare ? single(rounds(question)) : undefined;
  const edition = !compare ? single(editions(question)) : undefined;
  const cohorts=(s:string)=>unique([...s.matchAll(/(?<!\d)(\d{1,3})\s*기(?=$|[\s.,?!·)\]]|는|를|와|에|의|로|도|만|생|모집|지원|신청)/g)].map(m=>String(+m[1])));
  const cohort=!compare?single(cohorts(question)):undefined;
  const half=!compare?single(question.match(/[상하]반기/g)??[]):undefined;
  const sessions=(s:string)=>unique([...s.matchAll(/(?<!\d)(\d{1,3})\s*회차/g)].map(m=>String(+m[1])));
  const session=!compare?single(sessions(question)):undefined;
  // Only treat a parenthesized number attached to a name as a series
  // identifier. Standalone list numbering in the question is not a filter.
  const sequence = !compare ? single([...question.matchAll(/[가-힣A-Za-z]\(\s*(\d{1,3})\s*\)/g)].map(m=>m[1])) : undefined;
  const named=namedNotice(question);
  const libraryRegular=regularLibraryQuestion(question);
  const validTitle = (title:string)=>{
    if(named&&!named.accepts(title)||libraryRegular&&librarySpecial.test(title))return false;
    if(!allows(cohorts(title),cohort)||!allows(title.match(/[상하]반기/g)??[],half)||!allows(sessions(title),session))return false;
    if(sequence && !new RegExp("\\(\\s*"+sequence+"\\s*\\)").test(title))return false;
    const short = title.match(/^(?:\[[^\]]{1,20}\]\s*)?(\d{2})\s*[-.]\s*([12])\s*학기/);
    const ds=dates(title);
    const ys=unique([...years(title),...ds.map(d=>d.slice(0,4)),...(short?["20"+short[1]]:[])]);
    const semesters=unique([...title.matchAll(/(?<!\d)([12])\s*학기/g)].filter(m=>!/\d학년\s*$/.test(title.slice(0,m.index))).map(m=>m[1]));
    // A leading YYYY-S is also used before event names. Never interpret
    // a calendar date, a month or a multi-term comparison as a single term.
    if(term&&!semesters.length){
      const prefix=title.match(/^(?:\[[^\]]{1,20}\]\s*)?(?:20\d{2}|\d{2})\s*-\s*([12])(?=\s+\S)/);
      if(prefix&&!/^\s*(?:[-./~∼월]|[12]\s*학기)/.test(title.slice(prefix[0].length)))semesters.push(prefix[1]);
    }
    return allows(ys,year) && allows(ds,date) && allows(semesters,term?.semester) &&
      allows(rounds(title),round) && allows(editions(title),edition);
  };
  const validBundle=(b:Bundle)=>{
    if(!validTitle(b.title))return false;
    if(named?.series){
      const lead=b.passages.find(p=>p.kind==="official"&&!p.extraction&&!p.page&&!p.fileName&&p.title===b.title&&
        p.url===b.url&&(!p.publisherUrl||p.publisherUrl===b.url))?.text.slice(0,180)??"";
      if(!named.exactSeries(b.title,lead))return false;
    }
    if(!year&&!round&&!edition&&!cohort&&!half)return true;
    const body=b.passages.filter(p=>p.kind==="official" && !p.fileName && !p.extraction && p.url===b.url).map(p=>p.text).join(" ");
    if(cohort && single(cohorts(b.title+" "+body))!==cohort)return false;
    if(half && !b.title.includes(half) && !body.slice(0,180).includes(half))return false;
    if(date && !dates(b.title+" "+body).includes(date))return false;
    if(round && !rounds(b.title+" "+body).includes(round))return false;
    if(edition && !editions(b.title+" "+body).includes(edition))return false;
    if(year && !years(b.title).length && !dates(b.title).length){
      const lead=body.slice(0,160);
      const header=academicTerm(lead,true);
      if(header && (header.year!==year || (term && term.semester!==header.semester)))return false;
      const posted=b.passages.find(p=>p.postedAt)?.postedAt?.slice(0,4);
      if((posted && posted!==year || dates(lead).length) && !years(body).includes(year) && !dates(body).some(d=>d.startsWith(year+"-")))return false;
    }
    return true;
  };
  const validQuote=(s:string)=>{
    if(session && sessions(s).some(x=>x!==session))return false;
    if(cohort && cohorts(s).some(c=>c!==cohort))return false;
    if(date && !allows(dates(s),date))return false;
    if(round && !allows(rounds(s),round))return false;
    if(edition && !allows(editions(s),edition))return false;
    // A single excerpt must not pool different rounds or dates under one value.
    if(round && rounds(s).length>1)return false;
    if(date && unique(dates(s)).length>1){
      // An explicitly continuous interval is one record, not two sessions.
      const ends=s.split(/\s*[~∼～]\s*/);
      if(ends.length!==2||!/(?:시작|몇\s*시부터)/.test(question)||
         !/^\s*(?:작업|운영|점검|행사|진행)?\s*(?:일시|기간|일정)\s*[:：]/.test(s)||
         dates(ends[0]).length!==1||dates(ends[0])[0]!==date||dates(ends[1]).length!==1||
         !ends.every(x=>/\d{1,2}:\d{2}/.test(x))||!/^20\d\d[./년-]/.test(ends[1]))return false;
    }
    return true;
  };
  const otherCohort=(title:string,body:string)=>{
    const found=single(cohorts(title+" "+body));
    return Boolean(cohort&&found&&cohort!==found);
  };
  return {year,term,date,round,edition,cohort,half,session,named,libraryRegular,validTitle,validBundle,validQuote,otherCohort};
}
