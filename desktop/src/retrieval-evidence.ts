import { academicTerm } from "./academic-notices.ts";
import { campusPostingTime } from "./campus-dates.ts";
import type { Bundle } from "./documents.ts";
import type { NsuEntry } from "./nsu-source.ts";
import { sameNamedInstitution } from "./notice-scope.ts";
import { hasAspect, planQuestion, questionFocus } from "./question-plan.ts";

const clean=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const label=(s:string)=>s.normalize("NFKC").replace(/\s+/g," ");
const generic=/^(?:신청|접수|마감|제출|알려|어디|누구|언제|얼마|방법|대상|문의|연락처|운영|시간|이용|안내|학교|학과|올라온|공지|모집|지원|조건|기간|요건|대학생|재학생|학생|장학|프로그램|발표|이야|행사|그거|뭐야)$/;
const duration=/\d{1,2}\s*(?::\s*\d{2}|시(?!간)).{0,24}[~∼～–−-].{0,12}\d{1,2}\s*(?::\s*\d{2}|시(?!간))/;

const date=/\d{1,2}\s*(?:월|[./-])\s*\d{1,2}/;
const typedDetails:[RegExp,(s:string)=>boolean][]=[
  [/평일|월\s*[~∼–-]\s*금|주중|몇\s*시부터.{0,16}몇\s*시|시작.{0,10}종료\s*시각/,s=>duration.test(s)],
  [/무슨\s*요일|어느\s*요일/,s=>/[월화수목금토일]요일/.test(s)],
  [/어느\s*(?:홀|강의실)|장소|어디서\s*(?:열|했|진행|개최)|어디였/,s=>/(?:장\s*소|위\s*치)\s*[:：-].{2,90}(?:관|동|실|층|센터|강당|홀|캠퍼스)/.test(s)],
  [/몇\s*(?:명|팀)|모집\s*인원|선발\s*규모/,s=>/(?:대상|규모|인원|정원|선발|모집|회차별).{0,55}\d+\s*(?:명|팀)(?!칭|마다)/.test(s)],
  [/운영\s*횟수|총\s*몇\s*회|몇\s*차례/,s=>/(?:총|전체|횟수)\s*[:：]?\s*\d+\s*(?:회(?!차)|차례)/.test(s)],
  [/행사\s*(?:일시|날짜)|언제\s*(?:개최|열렸)|개최일/,s=>/(?:일시|일자|개최일|행사일).{0,22}[:：]/.test(s)&&date.test(s)],
  [/거주\s*(?:요건|조건|기간)|얼마나.{0,10}거주/,s=>/(?:거주|주민등록|전입)/.test(s)&&/\d+\s*(?:년|개월)\s*(?:이상|이하|이내|간|연속|계속)/.test(s)],
];

type Guard=ReturnType<typeof import("./notice-scope.ts").noticeScopeGuard>;
export function makeRetrievalProfile(question:string,guard:Guard,keywords:readonly string[]){
  const plan=planQuestion(question);
  const focus=questionFocus(question);
  const focusKey=clean(focus??"");
  const raw=[...new Set([...plan.topics,...keywords, ...(focus?.split(/\s+/)??[])])];
  const anchors=raw.map(clean).filter(s=>s.length>=3&&!generic.test(s)&&!/^(?:\d+|[12]학기|남서울대(?:학교)?|20\d\d년?)$/.test(s));
  const exclusiveSchedule=/시험|(?:중간|기말)\s*(?:고사|평가)|고사\s*기간|휴관|휴무|방학|임시|단축|연장|특별/;
  const operation=/운영|개관|이용(?:시간|안내)|열람실|개방/;
  const regular=(title:string)=>{
    if(!guard.libraryRegular)return false;
    const term=academicTerm(title,true);
    return operation.test(clean(title))&&!exclusiveSchedule.test(title)&&
      (!guard.term||Boolean(term&&term.year===guard.term.year&&term.semester===guard.term.semester));
  };
  const seriesWide=/전체\s*(?:운영|기간|일정|회차|과정)|전\s*회차|매\s*회(?!차)|총\s*몇\s*회/.test(question)&&
    !/(?<!\d)\d+\s*회차/.test(question);
  const sponsorBound=Boolean(guard.year)&&/장학금|장학생/.test(question)&&!sameNamedInstitution(question,"");
  const scholarshipKinds=[/해외\s*(?:연수|탐방|실습)|교환\s*학생/,/학자금.{0,9}이자/,/성적\s*우수/,/저소득|생활비/,/근로\s*장학/,/등록금/,/주거\s*안정/,/보훈|국가유공자/];
  const explicitKinds=sponsorBound?scholarshipKinds.filter(re=>re.test(question)):[];
  const exactScholarship=(title:string)=>sponsorBound&&explicitKinds.length===1&&
    sameNamedInstitution(question,title)&&explicitKinds[0].test(title);
  const acceptsTitle=(title:string)=>{
    if(seriesWide&&/(?<!\d)\d+\s*회차/.test(title)&&!/(?:전체|전\s*회차|모든\s*회차)|\d+\s*[~∼～–-]\s*\d+\s*회차/.test(title))return false;
    if(sponsorBound&&(!sameNamedInstitution(question,title)||explicitKinds.length===1&&!explicitKinds[0].test(title)))return false;
    return true;
  };
  const titleWeight=(title:string)=>{
    const normalized=clean(title);
    const actual=academicTerm(title,true);
    const exactPeriod=(guard.term&&actual&&actual.year===guard.term.year&&actual.semester===guard.term.semester)?5:
      (guard.year&&title.includes(guard.year)?2:0);
    const exactName=focusKey.length>=4&&normalized.includes(focusKey)?8:0;
    const identity=(guard.named?4:0)+Math.min(9,anchors.filter(v=>normalized.includes(v)).reduce((n,v)=>n+Math.min(5,v.length),0));
    return exactPeriod+exactName+identity+(regular(title)?8:0);
  };
  const confident=(e:Pick<NsuEntry,"title"|"posted">)=>{
    if(!guard.validTitle(e.title)||!acceptsTitle(e.title))return false;
    const posted=campusPostingTime(e.posted);
    if(!Number.isFinite(posted)||posted>Date.now())return false;
    if(guard.libraryRegular)return regular(e.title);
    if(guard.named)return guard.named.accepts(e.title);
    if(exactScholarship(e.title))return true;
    return titleWeight(e.title)>=7 && (Boolean(guard.term||guard.year)||Boolean(focusKey));
  };
  const narrowKeyword=(s:string)=>/^[가-힣A-Za-z]{2,18}$/.test(s)&&!generic.test(s);
  const alternateKeyword=(primary:string|undefined,titles:string[])=>{
    // Use one physical token from a matching public title (the CMS commonly
    // matches the literal string). Fall back to a suffix of a strong anchor.
    const fromTitle=titles.flatMap(t=>(t.match(/[가-힣A-Za-z]{2,18}/g)??[]))
      .filter(t=>narrowKeyword(t)&&t!==primary&&anchors.some(a=>a.includes(clean(t))||clean(t).includes(a)));
    const qualified=fromTitle.sort((a,b)=>b.length-a.length)[0];
    if(qualified)return qualified;
    if(/^[가-힣]{5,18}$/.test(primary??""))return primary!.slice(-3);
    return raw.find(t=>t!==primary&&narrowKeyword(t));
  };
  const requestedDetails=typedDetails.filter(([asks])=>asks.test(question));
  const official=(bundle:Bundle)=>bundle.passages.filter(p=>p.kind==="official"&&!p.extraction)
    .map(p=>({...p,text:label(p.text)}));
  const coverage=(bundle:Bundle)=>{
    const rows=official(bundle);
    let matches=0;
    for(const field of plan.fields)if(rows.some(r=>hasAspect(field,r)))matches++;
    for(const [,presents] of requestedDetails)if(rows.some(r=>presents(r.text)))matches+=2;
    return matches;
  };
  const completeTyped=(bundle:Bundle)=>{
    const rows=official(bundle);
    return requestedDetails.every(([,presents])=>rows.some(row=>presents(row.text)));
  };
  return {confident,regular,acceptsTitle,exactScholarship,titleWeight,alternateKeyword,coverage,completeTyped,
    requiresSameDocument:Boolean((guard.named||guard.libraryRegular)&&requestedDetails.length>=2)};
}
