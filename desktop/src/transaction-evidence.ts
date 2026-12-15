import type { Evidence } from "./contracts.ts";
import { clockKey } from "./notice-slots.ts";

const compact=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
const stageNames={
  initial:"최초 신청", supplemental:"보완 서류 제출", consent:"가구원·보호자 동의",
  payment:"납부", internal:"학교 내부 접수·제출", external:"외부 기관 접수·제출",
} as const;
type Role=keyof typeof stageNames;
const roles:Role[]=Object.keys(stageNames) as Role[];
const marker=/언제|며칠|몇월|몇일|몇시|날짜|시각|일자|일시|일정|기간|기한|시작|마감|종료|까지|공개|공지됐|미정/;
const action=/신청|접수|제출|응모|등록|동의|납부|납입|결제/;
const start=/언제부터|몇시부터|시작|개시|접수첫날/;
const end=/마감|종료|기한|언제까지|며칠까지|몇시까지|몇일까지|몇월까지|마지막날|최종일/;
const clock=/(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)|(?<!\d)24:00(?!\d)/g;
const date=/(?<!\d)(?:(20\d{2}|\d{2})\s*(?:년|[./-])\s*)?(0?[1-9]|1[0-2])\s*(?:월|[./-])\s*(0?[1-9]|[12]\d|3[01])(?![\d:])\s*일?/g;
const dateBetween=/[~∼～〜–—]|부터|\s+-\s+/;
const pending=/(?:추후|별도|향후|차후).{0,10}(?:공지|안내|공개|발표|통보)|미정|미공지|미공개|확정되지않/;
const narrowWords={
  initial:/(?:최초|초회|첫회|처음|첫|정규|정기|본|1차|일반)(?:로|의|하는|에|신규|본인|온라인|인터넷|포털|원서|공모|지원서){0,3}(?:지원|신청|접수|응모|모집)|(?:신청|접수|응모)(?:의|을|를)?(?:처음|최초)|(?:처음|최초)(?:로|에)?(?:내는|낸|제출하는)(?:지원서|신청서)/,
  supplemental:/(?:보완|추가|보충|후속)(?:할|로|하는|로낸|로내는|제출|할수있는)?(?:증빙|입증|제출)?(?:서류|자료|증명서)|(?:증빙|입증|구비)서류.{0,14}(?:제출|기한|마감)|서류(?:를|는|의)?(?:추가|보완|보충)(?:로|제출|해야|하는|기한|마감)|(?:부족|누락)(?:한|된)?(?:증빙)?서류/,
  consent:/(?:가구원|가족|부모|보호자|법정대리인)(?:의|이|가|은|는|에게|한테|·|및|와|나|또는){0,3}(?:정보|정보제공|개인정보|개인정보제공|자료제공|전자|서면|확인){0,2}(?:동의|동의서)|동의(?:를|서|받을)?(?:받는)?(?:가구원|보호자)/,
  payment:/(?:등록금|수강료|전형료|응시료|참가비|보증금|수수료|기숙사비|생활관비|입사비|금액|비용|등록비|입학금|문서등록|최종등록|합격자등록)(?:은|는|이|가|을|를|의|도|까지)?(?:납부|납입|결제|낼|내야|입금|기간|마감|언제|기한)|(?:납부|납입|결제|입금)(?:는|은|이|기한|기간|마감|언제|일시|일정|까지)|(?:합격자|최종|문서)등록(?:마감|기간|기한|일시)/,
  internal:/(?:교내|학교|대학|학과|교무처|학생처)(?:별|에|로|내|의|로는|에서는|에서|내부|의내부){0,2}(?:사전|선행|먼저|내부|우선|1차|별도|추천|일괄|전달|자체){0,2}(?:접수|제출|신청|추천|회신|송부|전달|제출할|낼)|(?:교내|학교|대학|학과)(?:내부|사전|우선)(?:마감|기한|기간)|(?:교내|학교|대학|학과)(?:에|로|내)?(?:먼저|우선)(?:내|낼)/,
  external:/(?:외부|주관기관|재단|공단|본재단|시청|군청|구청|교외)(?:시스템|누리집|웹사이트|홈페이지|에|로|의|이|에서){0,3}(?:직접|별도|최종|온라인|방문|등기|본|로){0,3}(?:접수|제출|신청|회신|송부|전달|올리(?:는|면|려는)|낼|내야)|(?:최종|직접)(?:외부기관|재단|주관기관|시청)(?:에|로)?(?:접수|제출|신청|메일|회신)/,
} satisfies Record<Role,RegExp>;
const initialGeneric=/^(?:(?:온라인|인터넷|포털|원서|공모|공모전|지원서|참가|참여|학생|본인|수강)){0,4}(?:신청|지원|응모|접수|모집)(?:기간|일정|일시|기한|마감|시작|일|종료|[:：])/;
const docsGeneric=/^(?:(?:방문|온라인|등기|우편|현장)?(?:보완|추가|보충|증빙|입증|구비)?(?:서류|자료|증명서)(?:제출|접수|보완)?)(?:기간|일정|일시|기한|마감|시작|일|종료|[:：])/;
const internalOnly=/교내|학교내부|대학내부|학과내부/;
const externalOnly=/재단|외부기관|주관기관|공단|시청|군청|구청/;
const nonClaim=/전년도|지난해|예시|샘플|공고일|게시일|수정일|예를들|가정|소급|서식참조|자세한일정|자료를참고|공지사항을참고/;
const titleOnly=/^(?:공고명|사업명|모집명|전형명|행사명|대회명|프로그램명|제목|개요|소개|추진배경)[:：]/;
const qualifier=/재공고|보완|추가모집|정정|연장|취소|변경|이의신청|재신청|수정신청|학부모동의|가구원동의|납부/;

function dateParts(text:string){
  return [...text.normalize("NFKC").matchAll(date)].flatMap(m=>{
    const y=m[1]?(m[1].length===2?2000+Number(m[1]):Number(m[1])):2000;
    const d=new Date(Date.UTC(y,Number(m[2])-1,Number(m[3])));
    if(d.getUTCMonth()+1!==Number(m[2])||d.getUTCDate()!==Number(m[3]))return [];
    return [{year:m[1]?y:undefined,month:Number(m[2]),day:Number(m[3])}];
  });
}

export function requestStage(question:string){
  const clauses=question.normalize("NFKC").split(/[?!,;\n]|(?:였고|됐고|이고|했고|이야|인가요|그리고|또한|이어지는|뒤에|다음으로|이후에)/);
  const found=new Map<Role,string[]>();
  for(const clause of clauses.map(compact)){
    if(!marker.test(clause)||(!action.test(clause)&&!/(?:교내|학교|대학|학과)(?:사전|내부|우선)(?:마감|기한|기간)/.test(clause))||/비교|차이|정정|연장|바뀌|변경|취소|구분해|비교해/.test(clause))continue;
    for(const k of roles){
      const at=clause.search(narrowWords[k]);
      if(at<0)continue;
      const tail=clause.slice(at);
      if(/^[\p{L}\p{N}]{1,32}(?:아닌|말고|제외하고|를빼고|을빼고)/u.test(tail))continue;
      const linked=tail.match(marker);
      if(!linked||linked.index!>38)continue;
      const earlier=tail.match(/신청(?:한|하고|했|완료한)?(?:뒤|다음|후)|이후|다음에/);
      if(earlier&&earlier.index!<linked.index!)continue;
      found.set(k,[...(found.get(k)??[]),tail]);
    }
  }
  // Multiple explicitly asked stages stay on the existing paired path.
  // When roles overlap in one phrase, the narrower actor-qualified stage
  // wins over its underlying generic submission role.
  if(found.has("internal")||found.has("external")){
    const actor=found.get("internal")??found.get("external")??[];
    for(const child of ["initial","supplemental"] as const){
      const words=found.get(child);
      if(words?.every(word=>actor.some(text=>text.endsWith(word))))found.delete(child);
    }
  }
  if(found.size!==1)return;
  const [role,tails]=found.entries().next().value!;
  const first=tails[0];
  const flags={
    supplemental:role==="supplemental"&&/보완|추가|보충|후속|부족|누락/.test(first),
    clock:tails.some(s=>/몇시|시각|마감시간|종료시간/.test(s)),
    start:tails.some(s=>start.test(s)),end:tails.some(s=>end.test(s)),
    form:role==="consent"&&tails.some(s=>/동의서/.test(s)),
    status:tails.some(s=>/공개|공지됐|공지되었|나왔|확정됐|미정|추후안내/.test(s)),
  };
  return {role,label:stageNames[role]+(flags.end&&!flags.start?" 마감":" 일정"),flags};
}
export type Stage=NonNullable<ReturnType<typeof requestStage>>;

function roleBound(stage:Stage,row:string,title:string){
  const s=compact(row);
  if(!s||titleOnly.test(s)||nonClaim.test(s)||s===compact(title))return false;
  if(stage.role==="initial"){
    if(qualifier.test(s)||qualifier.test(compact(title))||docsGeneric.test(s)||narrowWords.consent.test(s)||
      narrowWords.internal.test(s)||narrowWords.external.test(s)||narrowWords.supplemental.test(s)||narrowWords.payment.test(s))return false;
    return initialGeneric.test(s)||s.search(narrowWords.initial)>=0&&s.search(narrowWords.initial)<=12;
  }
  if(stage.role==="payment"&&/(?:납부|납입|결제|입금)(?:완료)?(?:한|후|뒤).{0,12}(?:환불|반환|환급|취소|철회)/.test(s))return false;
  if(stage.role==="consent"&&!stage.flags.form&&/동의서.{0,8}(?:발급|제출|다운로드|출력|서명한파일)/.test(s))return false;
  const at=s.search(narrowWords[stage.role]);
  if(at<0||at>32)return false;
  if(stage.role==="supplemental"){
    if(!docsGeneric.test(s)&&at>12)return false;
    if(stage.flags.supplemental&&!/보완|추가|보충|후속|부족|누락/.test(s.slice(0,36)))return false;
  }
  if(stage.role==="internal"&&externalOnly.test(s.slice(0,30))&&narrowWords.external.test(s))return false;
  if(stage.role==="external"&&internalOnly.test(s.slice(0,30))&&narrowWords.internal.test(s))return false;
  // A second action and value on the same line is not an abbreviation for
  // the requested action. Accept role-specific windows, not combined dates.
  const before=s.slice(0,at);
  if(dateParts(before).length||/[~∼～]|부터/.test(before))return false;
  return true;
}

export function transactionProof(stage:Stage,quote:string,title:string){
  if(!roleBound(stage,quote,title))return;
  const row=compact(quote);
  const span=quote.split(dateBetween);
  const dates=dateParts(quote);
  if(pending.test(row)){
    if(stage.flags.status&&dates.length===0&&![...clockKey(quote).matchAll(clock)].length&&
      !/추후.{0,12}아니|미정(?:이)?아니|미공개(?:가)?아니|않는건아니|없다고볼수없/.test(row))return "publisher-deferred";
    return;
  }
  if(dates.length<1||dates.length>2)return;
  if(dates.length===2&&(span.length!==2||span.some(s=>dateParts(s).length!==1)))return;
  if(stage.flags.start&&stage.flags.end&&dates.length!==2)return;
  if(stage.flags.end&&dates.length===1&&!/마감|종료|기한|까지|최종일/.test(row))return;
  if(stage.flags.start&&!stage.flags.end&&dates.length===1&&!/시작|개시|부터|이후/.test(row))return;
  const times=(s:string)=>[...clockKey(s).matchAll(clock)].map(m=>m[0]);
  if(stage.flags.clock){
    const targets=dates.length===1?[span[0]]:stage.flags.start&&stage.flags.end?span:stage.flags.start?[span[0]]:[span.at(-1)!];
    if(targets.some(s=>times(s).length!==1))return;
  }
  if(/[~∼～]|부터/.test(row)&&span.length<2)return;
  // Two labelled actions separated by punctuation are not a date range.
  if(dates.length===2&&roles.some(role=>role!==stage.role&&narrowWords[role].test(compact(span[1]))))return;
  const titleYears=[...new Set(title.match(/(?<!\d)20\d{2}(?!\d)/g)??[])];
  const acrossYear=dates.length===2&&dates[0].month>dates[1].month;
  const canonical=(d:typeof dates[number])=>{
    const y=d.year??(!acrossYear&&titleYears.length===1?titleYears[0]:"");
    return [y,d.month,d.day].join("-");
  };
  const endpoints=dates.length===2&&stage.flags.start!==stage.flags.end?
    [stage.flags.start?0:1]:dates.map((_,i)=>i);
  return endpoints.map(i=>canonical(dates[i])+(stage.flags.clock?" "+times(span[i]).join(","):"")).join("~");
}

// Read the article body, not its display heading. A formatting-only table
// header can be used only when the full original row is also cited.
export function proofText(stage:Stage,e:Evidence){
  if(e.extraction||e.kind!=="official")return;
  const plain=transactionProof(stage,e.quote,e.title);
  if(plain)return plain;
  const table=e.tableRow;
  if(!table||table.merged||table.cells.filter(Boolean).join(" ")!==e.quote)return;
  const populated=table.columns.flatMap((label,i)=>table.cells[i]?[{label,cell:table.cells[i]!}]:[]);
  const dateCells=populated.filter(p=>dateParts(p.cell).length);
  if(dateCells.length!==1)return;
  const cell=dateCells[0];
  if(!populated[0]||populated[0]===cell)return;
  return transactionProof(stage,populated[0].cell+" "+cell.label+": "+cell.cell,e.title);
}
