import { load } from "cheerio";
import type { CampusMenuTarget } from "./campus-coverage.ts";
import { nsuSite } from "./nsu-source.ts";

const ownerTitle=/센터|교육원|국제교류처|국제협력처|교육혁신처|취창업지원처|사업단|지원실|연구소|상담소|봉사단|잡고/;
const privateOnly=/로그인|로그아웃|관리자|회원가입|마이페이지|개인정보|개인별|통합인증|예약조회|내\s*신청|접수\s*내역/;
const dynamics=/공지\s*사항|게시판|자료실|설문|뉴스|갤러리|포토|홍보|로그인|예약하기|신청하기/;
const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const ownerName=(s:string)=>normalize(s).replace(/홈페이지|바로가기|남서울대학교?/g,"");
const category=[
  {topic:/교환\s*학생|해외\s*(?:연수|파견)|외국어\s*교육|국제\s*교류|복수\s*학위/, office:/국제교류|국제교육|국제협력|외국어교육/},
  {topic:/교수학습|학습\s*상담|튜터링|학습법|비교과\s*프로그램|학습\s*지원/, office:/교수학습|교육혁신|학습지원/},
  {topic:/현장\s*실습|인턴\s*십|취업\s*상담|진로\s*상담|창업\s*지원|직무\s*교육/, office:/일자리|취창업|현장실습|잡고|창업지원/},
  {topic:/심리\s*상담|심리\s*검사|학생\s*상담|정서\s*지원/, office:/학생상담|학생통합상담|심리상담|상담센터/},
  {topic:/봉사\s*(?:활동|인정|시간)|사회\s*봉사/, office:/사회봉사|봉사지원/},
];
const kinds=[
  {question:/지원자격|신청자격|신청할수|지원할수|지원조건|신청대상|누가|학점.{0,8}기준/,title:/지원자격|자격|선발|신청안내|지원안내|프로그램|이용안내/,proof:/(?:대상|자격|기준|재학생|학점|학기).{0,44}(?:학생|이상|이하|초과|미만|제외|재학|신청|지원|학점|학년|가능|불가)/},
  {question:/어떻게|신청방법|참여방법|지원방법|절차|제출서류|접수처|어디서신청|신청하고싶/,title:/신청|절차|방법|이용안내|지원안내|프로그램|운영안내|서비스안내/,proof:/(?:접수|신청|제출|절차|서류).{0,69}(?:방문|온라인|포털|서류|로그인|증명서|제출|예약|양식|홈페이지|이메일|메일|전화|1\.|→)|(?:방문|온라인|포털|이메일|홈페이지|전화).{0,40}(?:신청|예약|접수|제출)/},
  {question:/어디야|어디에|위치|몇층|주소|오시는길|전화|연락처|문의처/,title:/오시는길|위치|기관소개|조직도|연락처|이용안내|안내/,proof:/(?:위치|주소|장소|오시는길|센터).{0,40}(?:\d+\s*(?:층|호)|건물|관)|0\d{1,2}[-.)]\s*\d{3,4}[- ]\d{4}/},
  {question:/운영시간|이용시간|개방시간|몇시(?:부터|까지)|근무시간|휴무/,title:/운영|이용안내|업무시간|개관|개방|서비스안내/,proof:/(?:평일|운영|시간|월금|개방|근무).{0,44}\d{1,2}\s*(?:시|:\d{2})/},
];

export function isTypedGuideRequest(q:string){
  const text=normalize(q);
  return !privateOnly.test(text)&&!/https?:|비교(?!과)|차이|확인해줘.*내가|합격여부|실제등록|내역조회/.test(q)&&
    kinds.some(k=>k.question.test(text));
}
function officialCampus(address:string){
  try{
    const u=new URL(address);
    return u.protocol==="https:"&&nsuSite(u.href)&&!u.username&&!u.password&&!u.port?u:undefined;
  }catch{return undefined;}
}
function cleanLink(raw:string,base:string){
  try{
    const url=new URL(raw,base);
    url.hash="";
    return officialCampus(url.href);
  }catch{return undefined;}
}
function routingSurface(u:URL){
  return !/(?:^|\/)(?:api|login|logout|sso|member|signup|reserve|private|account|mypage)(?:\/|$)/i.test(u.pathname)&&
    !u.searchParams.has("board_content_id")&&!/\.(?:zip|pdf|hwp|docx?|xlsx?)$/i.test(u.pathname);
}

export function discoverOfficialOffices(html:string,authorityHome:string):CampusMenuTarget[]{
  const parent=officialCampus(authorityHome);
  if(!parent||!["www.nsu.ac.kr","nsu.ac.kr"].includes(parent.hostname))return [];
  const $=load(html);
  const anchors=$("header a[href], nav a[href], footer a[href], [role=navigation] a[href], #gnb a[href], .mnb_lg a[href], select option[value]");
  const results=new Map<string,CampusMenuTarget>();
  for(const node of anchors.toArray().slice(0,3000)){
    const title=$(node).text().trim().replace(/\s+/g," ");
    if(!ownerTitle.test(title)||privateOnly.test(title)||title.length>60||ownerName(title).length<3)continue;
    const raw=$(node).attr("href")??$(node).attr("value")??"";
    if(!raw||raw.startsWith("#"))continue;
    const address=cleanLink(raw,parent.href);
    if(!address||address.origin===parent.origin||["www.nsu.ac.kr","nsu.ac.kr"].includes(address.hostname)||!routingSurface(address))continue;
    if(!results.has(address.href))results.set(address.href,{url:address.href,title,group:"학교 공식 기관 링크"});
  }
  return [...results.values()];
}

export function authorityGuideRoute(q:string,targets:CampusMenuTarget[]){
  if(!isTypedGuideRequest(q))return;
  const text=normalize(q);
  const wanted=kinds.filter(k=>k.question.test(text));
  const subjects=category.filter(k=>k.topic.test(text));
  const candidates=[...new Map(targets.filter(t=>!t.dynamic&&ownerTitle.test(t.title)&&!privateOnly.test(t.title)&&ownerName(t.title).length>=3)
    .map(t=>[t.url,t])).values()].flatMap(office=>{
    const dest=officialCampus(office.url);
    if(!dest||!routingSurface(dest))return [];
    const name=ownerName(office.title);
    const exact=text.includes(name);
    const inferred=subjects.length===1&&subjects[0].office.test(name);
    return exact||inferred?[{office,exact,score:exact?50+name.length:10}]:[];
  }).sort((a,b)=>b.score-a.score);
  const [top,next]=candidates;
  if(!top||next&&next.score===top.score&&new URL(next.office.url).origin!==new URL(top.office.url).origin)return;
  // "부서 소개" is useful for a contact, not a substitute for a procedure.
  const publicGuide=(title:string)=>!dynamics.test(title)&&!privateOnly.test(title);
  const guideScore=(title:string)=>{
    const name=normalize(title);
    return wanted.reduce((n,k)=>n+(k.title.test(name)?3:0),0)+
      (name.length>=3&&text.includes(name)?2:0);
  };
  const coverage=(input:string)=>{
    const lines=input.normalize("NFKC").split(/\n+|(?<=[.!?])\s+/).flatMap(t=>t.length<400?[t]:t.split(/[\u2022◆●]|(?<=다\.)\s+/));
    return wanted.filter(k=>lines.some(l=>l.length>8&&k.proof.test(l.trim()))).length;
  };
  // For stored pages also require an explicit programme name where present.
  // This prevents a sufficient-looking procedure for a second service under
  // the same office from winning without a new lookup.
  const qWithoutOffice=q.normalize("NFKC").replace(new RegExp(ownerName(top.office.title).split("").join("\\s*")), "");
  const programNames=[...new Set(category.flatMap(k=>{
    const subject=k.topic.exec(qWithoutOffice)?.[0];
    return subject?[normalize(subject)]:[];
  }))];
  const topicMatches=(body:string,title:string)=>{
    const candidate=normalize(title+" "+body);
    return programNames.every(name=>candidate.includes(name));
  };
  return {...top,publicGuide,guideScore,coverage,topicMatches,desired:wanted.length};
}

export function libraryGuideRoute(q:string){
  const text=normalize(q);
  if(!/도서관|열람실|자료실|대출실/.test(text)||privateOnly.test(text)||
     /몇권.{0,10}(?:남았|빌린)|빌린책.{0,12}조회|내대출|대출조회|내예약|내연체|웹로그인/.test(text))return;
  const loan=/대출|반납|연체|빌릴|빌리려|빌리는|몇권/.test(text)&&!/대출실.{0,12}(?:시간|몇시|운영)|자료대출실.{0,12}(?:시간|몇시|운영)/.test(text);
  const rooms=/열람실|자료실|대출실|개방|운영시간|이용시간|도서관.{0,14}몇시/.test(text)&&
    /평일|주말|토요일|일요일|이용|운영|몇시|개방|시간|위치/.test(text);
  if(!loan&&!rooms)return;
  const calendar=/오늘|내일|지금|현재|이번|다음(?:주|학기)|특별|시험|중간고사|기말고사|휴관|방학|공휴일|연장운영|단축운영/.test(text);
  const score=(title:string)=>{
    const name=normalize(title);
    if(dynamics.test(title)||privateOnly.test(title))return 0;
    if(loan&&/대출규정|대출반납|대출안내|대출이용/.test(name))return 9;
    if(rooms&&/이용시간|운영시간|열람실|자료실|시설안내/.test(name))return 8;
    return /이용안내|이용규정|서비스안내|규정안내/.test(name)?4:0;
  };
  const slots:[boolean,RegExp][]=[
    [loan&&/권수|몇권|빌릴수|대출한도/.test(text),/\d+\s*권/],
    [loan&&/대출기간|며칠|언제반납|반납기한|몇일|얼마나오래/.test(text),/(?:대출|반납).{0,66}\d+\s*(?:일|주|개월)/],
    [loan&&/연체/.test(text),/연체.{0,65}(?:제한|정지|불가|연체료|\d+\s*일)/],
    [loan&&/연장|다시빌/.test(text),/(?:연장|갱신).{0,62}(?:온라인|홈페이지|기간|가능|불가|로그인|방문|\d+\s*회)/],
    [loan&&/방법|어떻게|어디서|필요/.test(text),/(?:대출|반납|이용).{0,65}(?:학생증|대출증|반납함|직접|방문|홈페이지|로그인)/],
    [rooms,/(?:평일|주말|열람실|자료실|대출실|개방시간|운영시간|이용시간).{0,72}\d{1,2}\s*(?:시|:\d{2})/],
  ];
  const wanted=slots.filter(([uses])=>uses).map(([,re])=>re);
  if(!wanted.length)wanted.push(/(?:대출|반납|연체).{0,65}(?:\d+\s*(?:권|일|주)|가능|불가|학생증|반납함)/);
  const coverage=(body:string)=>wanted.filter(re=>re.test(body)).length;
  return {loan,rooms,calendar,score,coverage,desired:wanted.length};
}
