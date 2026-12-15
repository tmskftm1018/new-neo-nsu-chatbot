// Local developer custody only: no UI, standard profile, OCR, archive
// acquisition, live status, or production citation capability.
import {createHash} from "node:crypto";
import {z} from "zod";
import {validPublisherEditionApproval,publisherSensitiveText} from "./publisher-edition-proof.mts";
import {decodePublisherNativeWindow,publisherWindowLimits as limits} from "./publisher-window.mts";
import type {PageRead} from "./publisher-window-worker.mts";

const pin=z.string().regex(/^[a-f0-9]{64}$/);
const page=z.number().int().min(2).max(limits.documentPages);
const url=z.string().max(2048);
const approval=z.object({
  id:z.string().max(64),trust:z.enum(["synthetic-fixture","curator-verified"]),
  publisher:z.literal("남서울대학교"),kind:z.enum(["course-registration-guide","student-life-guide"]),
  year:z.number().int().min(2000).max(2099),semester:z.union([z.literal(1),z.literal(2)]).optional(),
  title:z.string().max(160),pdfName:z.string().max(184),parent:url,pdf:url,sha256:pin,observedAt:z.string().max(24),
}).strict();
const contract=z.object({version:z.literal(1),approval,
  attestation:z.object({kind:z.literal("independent-publisher-parent-attachment"),
    publisher:z.literal("남서울대학교"),parent:url,pdf:url,sha256:pin,
    editionTitle:z.string().max(160),observedAt:z.string().max(24),
  }).strict(),
  witnessPage:page,witnessPublisherLine:z.string().max(100),observationPage:page,
}).strict();
const sha=(data:Uint8Array)=>createHash("sha256").update(data).digest("hex");
const line=(value:string)=>value.normalize("NFC").replace(/[^\S\r\n]+/g," ").trim();
const lines=(text:string)=>text.split(/\r?\n/).map(line).filter(Boolean);
const publisherRole=/^(?:발행(?:기관|처)?|발간(?:기관|처)?|펴낸 곳)\s*[:：]\s*남서울대학교$/;
const rolePrefix=/^(?:발행(?:기관|처)?|발간(?:기관|처)?|펴낸 곳)\s*[:：]/;
const academicYear=/(?<!\d)(20\d{2})\s*학\s*년\s*도/g;
const otherYear=(list:readonly string[],year:number)=>list.some(l=>
  [...l.matchAll(academicYear)].some(m=>m[1]!==String(year)));
const editionMarker=/(?:수강\s*신청\s*편람|대학\s*생활\s*가이드북)/;
const unsupportedRoles=/신\s*입|편\s*입|새\s*내\s*기|(?:계절|여름|겨울)\s*학기|(?:20)?\d{2}\s*학\s*번/;

type Blocked="unapproved"|"file-limit"|"content-mismatch"|"invalid-pdf"|"cancelled"|"timeout"|"unreadable"|
  "out-of-range"|"document-limit"|"cover-conflict"|"witness-unverified"|"not-literal"|"limit"|"busy";
type Opened={state:"native";cover:PageRead;target:PageRead;pageCount:number}|{state:Blocked};
function boundCopy(bytes:Uint8Array,expected:string):ArrayBuffer|"invalid-pdf"|"file-limit"|"content-mismatch"{
  if(!(bytes instanceof Uint8Array))return "invalid-pdf";
  if(bytes.byteLength>limits.fileBytes)return "file-limit";
  const copy=Uint8Array.from(bytes);
  if(sha(copy)!==expected)return "content-mismatch";
  if(Buffer.from(copy.subarray(0,5)).toString("ascii")!=="%PDF-")return "invalid-pdf";
  return copy.buffer;
}
async function onePage(copy:ArrayBuffer,page:number,positions:boolean,signal:AbortSignal):Promise<Opened>{
  if(signal.aborted)return {state:"cancelled"};
  const timeout=AbortSignal.timeout(limits.windowMs);
  try{
    const result=await decodePublisherNativeWindow(copy,page,page,positions?page:undefined,
      AbortSignal.any([timeout,signal]),"inspect-opaque-cover");
    if(signal.aborted||timeout.aborted)return {state:signal.aborted?"cancelled":"timeout"};
    if(result.state!=="decoded")return {state:result.state};
    if(result.cover.state!=="text"&&result.cover.state!=="opaque"||result.cover.page!==1||
      result.pages.length!==1||result.pages[0].page!==page)return {state:"unreadable"};
    return {state:"native",cover:result.cover,target:result.pages[0],pageCount:result.pageCount};
  }catch{return {state:signal.aborted?"cancelled":timeout.aborted?"timeout":"unreadable"};}
}
type Receipt={
  readonly purpose:"native-interior-edition-witness";readonly trust:"synthetic-fixture"|"curator-verified";
  readonly year:number;readonly semester?:1|2;readonly physicalWitnessPage:number;readonly originalDigest:string;
  readonly pageCount:number;readonly coverage:"partial-native-witness";readonly currentPolicy:"unverified";
};

// The expected SHA-256 must come independently from an authorized curator
// which really observed the parent-to-attachment association. Relative paths,
// query metadata and publisher-search previews are never trust sources here.
export function makeNativePublisherWitness(planBytes:Uint8Array,independentExpectedPin:string){
  if(!(planBytes instanceof Uint8Array)||!planBytes.byteLength||planBytes.byteLength>32_768||!pin.safeParse(independentExpectedPin).success)
    throw Error("Invalid curator witness pin");
  const data=Uint8Array.from(planBytes);
  if(sha(data)!==independentExpectedPin)throw Error("Invalid curator witness pin");
  const plan=contract.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data)));
  const {approval:a,attestation:b,observationPage,witnessPage}=plan;
  const expectedPublisher=line(plan.witnessPublisherLine), title=line(a.title);
  if(!validPublisherEditionApproval(a)||b.publisher!==a.publisher||b.parent!==a.parent||b.pdf!==a.pdf||
     b.sha256!==a.sha256||b.editionTitle!==a.title||b.observedAt!==a.observedAt||
     witnessPage===observationPage||!publisherRole.test(expectedPublisher))
    throw Error("Missing independent edition or publisher association");
  const contextClear=(list:readonly string[])=>!otherYear(list,a.year)&&
    !list.some(l=>l!==title&&editionMarker.test(l)&&/20\d{2}/.test(l))&&
    !(a.kind==="student-life-guide"&&list.some(l=>editionMarker.test(l)&&unsupportedRoles.test(l)));
  const verified=new WeakSet<Receipt>();
  let checked=false, observed=false, running=false;

  async function verify(bytes:Uint8Array, signal:AbortSignal):Promise<{state:Blocked}|{state:"native-witness";receipt:Receipt}>{
    if(signal.aborted)return {state:"cancelled"};
    if(running)return {state:"busy"};
    if(checked)return {state:"limit"};
    const copy=boundCopy(bytes,a.sha256);
    if(typeof copy==="string")return {state:copy};
    running=true;checked=true;
    try{
      const result=await onePage(copy,witnessPage,false,signal);
      if(result.state!=="native")return result;
      if(result.cover.state==="text"){
        const visible=lines(result.cover.text);
        if(publisherSensitiveText.test(result.cover.text)||!contextClear(visible)||
          visible.filter(l=>l===title).length!==1||visible.some(l=>rolePrefix.test(l)&&l!==expectedPublisher))
          return {state:"cover-conflict"};
      }
      const {target}=result;
      if(target.state!=="text"||publisherSensitiveText.test(target.text))return {state:"witness-unverified"};
      const atoms=lines(target.text);
      if(atoms.filter(l=>l===title).length!==1||atoms.filter(l=>l===expectedPublisher).length!==1||
         atoms.some(l=>rolePrefix.test(l)&&l!==expectedPublisher)||!contextClear(atoms))
        return {state:"witness-unverified"};
      const receipt:Receipt=Object.freeze({purpose:"native-interior-edition-witness",trust:a.trust,
        year:a.year,semester:a.semester,physicalWitnessPage:witnessPage,originalDigest:a.sha256,
        pageCount:result.pageCount,coverage:"partial-native-witness",currentPolicy:"unverified"});
      verified.add(receipt);
      return {state:"native-witness",receipt};
    }finally{running=false;}
  }

  async function observe(receipt:Receipt, bytes:Uint8Array, literal:string,signal:AbortSignal){
    if(signal.aborted)return {state:"cancelled" as const};
    if(!verified.has(receipt))return {state:"unapproved" as const};
    if(running)return {state:"busy" as const};
    if(observed)return {state:"limit" as const};
    if(typeof literal!=="string"||!literal||literal.length>280||literal!==literal.trim()||publisherSensitiveText.test(literal))
      return {state:"not-literal" as const};
    const copy=boundCopy(bytes,a.sha256);
    if(typeof copy==="string")return {state:copy};
    running=true;observed=true;
    try{
      const result=await onePage(copy,observationPage,false,signal);
      if(result.state!=="native")return {state:result.state};
      const {target}=result;
      if(result.pageCount!==receipt.pageCount||target.state!=="text"||publisherSensitiveText.test(target.text)||
        !target.text.includes(literal))return {state:"not-literal" as const};
      return {state:"archived-page-observation" as const,physicalPage:observationPage,literal,
        publisherNotice:a.parent,pdf:a.pdf,sha256:a.sha256,trust:a.trust,
        coverage:"partial-page-observation" as const,wholeDocumentClaims:"disabled" as const,
        currentPolicy:"unverified" as const};
    }finally{running=false;}
  }
  return {verify,observe};
}

// Deliberately different interface/return type: raw archive bytes without
// trusted parent cannot create a witness, URL association, quote or citation.
export async function inspectQuarantinedPdfPage(bytes:Uint8Array,expectedDigest:string,physicalPage:number,signal:AbortSignal){
  if(!page.safeParse(physicalPage).success||!pin.safeParse(expectedDigest).success)return {state:"unapproved" as const};
  const copy=boundCopy(bytes,expectedDigest);
  if(typeof copy==="string")return {state:copy};
  const result=await onePage(copy,physicalPage,true,signal);
  if(result.state!=="native")return {state:result.state};
  const row=result.target;
  return {state:"quarantined-format-only" as const,physicalPage,physicalPageCount:result.pageCount,
    nativeText:row.state==="text",positionedRuns:row.state==="text"?row.positioned?.length??0:0,
    officialAuthority:false as const};
}
