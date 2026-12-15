import {academicTerm} from "./academic-notices.ts";
import {boardUrl,noticeLocation} from "./nsu-source.ts";
import {proofText,requestStage} from "./transaction-evidence.ts";
import {coversUnifiedIntent} from "./unified-preflight.ts";
import type {CampusInfoResult,Evidence,NoticeInput} from "./contracts.ts";

type Scope={publisher:"남서울대학교";kind:"course-registration-guide";year:number;semester:1|2};
type Request={scope:Scope;mode:"fixed-edition";question:string};
type Failure="outside-scope"|"not-indexed"|"source-ambiguous"|"historical-version-ambiguous"|
  "unsupported-query"|"no-verified-field"|"conflicting-evidence";
type Outcome={state:Failure}|{
  state:"archived-evidence";scope:Scope|{publisher:string;kind:string;year:number;semester?:number};
  source:{publisher:string;origin:string;boardId:number;parent:string;pdf:string;sha256:string;observedAt:string};
  proof:Evidence;value:string;trust:"curator-verified"|"synthetic-fixture";currentPolicy:"unverified";
};
type Status=Failure|"archived-evidence"|"invalid-proof";
type Capability={readonly purpose:"developer-local-edition"};
const failures:ReadonlySet<string>=new Set<Failure>(["outside-scope","not-indexed","source-ambiguous","historical-version-ambiguous",
  "unsupported-query","no-verified-field","conflicting-evidence"]);
const registry=new WeakMap<Capability,{
  lookup:(request:Request)=>Outcome; trace?:(status:Status)=>void;
}>();

// Internal injection only. No startup, setting, URL, query or IPC route can
// construct an admitted capability. The offline curator's index is the only
// intended caller. This does not independently authenticate arbitrary JS.
export function bindLocalEditionForDevelopment(lookup:(request:Request)=>Outcome,trace?:(status:Status)=>void):Capability{
  const capability=Object.freeze({purpose:"developer-local-edition"} as const);
  registry.set(capability,{lookup,trace});
  return capability;
}
export type LocalEditionCapability=Capability;

const intro=/^(?:로컬에\s+)?(?:저장된|보관된)\s+(?:공식\s+)?남서울대(?:학교)?(?:의)?\s+(20\d{2})\s*(?:학년도|년)\s+([12])\s*학기\s+수강\s*신청\s*편람(?:에서|에\s*따르면|을\s*기준으로|\s+기준(?:으로)?)\s+(.+)$/;
const outside=/최신|현재|지금|오늘|내일|이번|다음|올해|바뀌|변경|정정|취소|연장|현행|최종본|비교(?!과)|예외|https?:|@|학번|비밀번호|개인\s*정보|내\s*(?:성적|계정|로그인)|첨부|다운로드|이메일/i;

function admitted(input:NoticeInput){
  if(input.kind!=="text"||input.previousId||input.verify||input.attachment||input.text.length>250)return;
  const msg=input.text.normalize("NFKC").replace(/\s+/g," ").trim();
  if(outside.test(msg))return;
  const match=intro.exec(msg);
  if(!match)return;
  const [,year,term,clause]=match;
  const question=year+"학년도 "+term+"학기 수강신청 편람에서 "+clause;
  const stage=requestStage(question);
  if(!stage||stage.flags.status||
    !coversUnifiedIntent(question,"academic-stage",[{id:"stage-date",kind:"stage-date",label:stage.label}]))return;
  return {request:{scope:{publisher:"남서울대학교",kind:"course-registration-guide",year:+year,
    semester:+term as 1|2},mode:"fixed-edition",question} satisfies Request,stage};
}

function goodProof(result:Extract<Outcome,{state:"archived-evidence"}>,asked:NonNullable<ReturnType<typeof admitted>>,checkedAt:string){
  const {scope}=asked.request;
  if(result.currentPolicy!=="unverified"||result.scope.publisher!==scope.publisher||result.scope.kind!==scope.kind||
    result.scope.year!==scope.year||result.scope.semester!==scope.semester||
    result.source.publisher!==scope.publisher||!/^[a-f0-9]{64}$/.test(result.source.sha256)||
    !Number.isFinite(Date.parse(result.source.observedAt))||Date.parse(result.source.observedAt)>Date.parse(checkedAt))return;
  const e=result.proof, term=academicTerm(e.title,true);
  if(!term||term.year!==String(scope.year)||term.semester!==String(scope.semester)||e.kind!=="official"||e.extraction||
    !e.page||!Number.isSafeInteger(e.page)||e.page>45||e.page<1||e.url!==result.source.pdf||
    e.publisherUrl!==result.source.parent||!e.fileName?.endsWith(".pdf")||!e.quote||e.quote.length>280||
    proofText(asked.stage,e)!==result.value||result.value==="publisher-deferred")return;
  try{
    const location=noticeLocation(result.source.parent), url=new URL(result.source.pdf);
    if(!location||![1,2].includes(location.board.id)||location.board.id!==result.source.boardId||
      boardUrl(location.board,location.id)!==result.source.parent||url.origin!==new URL(result.source.parent).origin||
      url.origin!==result.source.origin||url.href!==result.source.pdf||url.username||url.password||url.hash)return;
    if(!/^\/(?:_File\/(?:bbs|up_file)\/[\w./-]+\.pdf|api\/file\/get)$/i.test(url.pathname))return;
  }catch{return;}
  return e;
}

export function localEditionAnswer(capability:LocalEditionCapability|undefined,input:NoticeInput,checkedAt:string):CampusInfoResult|undefined {
  const runtime=capability&&registry.get(capability);
  if(!runtime)return;
  const asked=admitted(input);
  if(!asked)return;
  let status:Status="invalid-proof";
  let proof:Evidence|undefined;
  let isFixture=false;
  try{
    const found=runtime.lookup(asked.request);
    if(found.state==="archived-evidence"){
      proof=goodProof(found,asked,checkedAt);
      if(proof&&(found.trust==="curator-verified"||found.trust==="synthetic-fixture")){
        status=found.state;isFixture=found.trust==="synthetic-fixture";
      }else proof=undefined;
    }else if(failures.has(found.state))status=found.state;
  }catch{/* An admitted local request may fail closed, never query online. */}
  try{runtime.trace?.(status);}catch{/* Developer tracing never changes the answer. */}
  const scope=asked.request.scope, notes=["저장된 판본만 확인했어요. 지금도 같은지는 확인하지 않았어요."];
  if(proof&&isFixture)notes.push("개발용 모의 문서예요. 실제 학교 안내가 아니에요.");
  if(!proof)notes.push(status==="conflicting-evidence"||status==="source-ambiguous"||status==="historical-version-ambiguous"?
    "같은 범위에서 자료나 값이 일치하지 않아 확인한 값으로 표시하지 않았어요.":
    "이 판본에서 요청한 항목을 확인하지 못했어요.");
  return {kind:"campus-info",format:"list",title:proof?.title??"저장된 편람 확인",question:input.text,
    checkedAt,scopeLabel:scope.year+"학년도 "+scope.semester+"학기 · 저장된 수강신청 편람",
    sections:proof?[{heading:asked.stage.label,text:proof.quote,evidence:[{...proof,externalPdf:true}]}]:[],
    sources:proof?[{label:proof.title,url:proof.publisherUrl!}]:[],notes};
}
