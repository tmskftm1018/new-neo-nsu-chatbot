// Supplementary ungrounded API control, no school-specific system instruction.
// Only the reviewed public questions may leave the local machine.
import {readFileSync as read,writeFileSync as write,existsSync,mkdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {createStore} from "../src/store.ts";
import {windowsSecrets} from "../src/windows-secrets.ts";
const dir=process.argv[2];
const file=read(join(dir,"questions.json"));
if(createHash("sha256").update(file).digest("hex")!=="638f82652cbba46038781ef5df4da3289ea33b6ffaa15754e6b70a75e89a6abd")throw Error("changed questions");
const qs=JSON.parse(file.toString());
const store=createStore(join(process.env.APPDATA!,"ContextLens Edge"),windowsSecrets);
await store.readStore();
const {model,gemini}=await store.credentials(false);
if(model!=="gemini-3.5-flash-lite")throw Error("model");
const dest=join(dir,"plain");
mkdirSync(dest,{recursive:true});
const quota=join(dir,"quota-plain.json");
let {calls,tokens}=existsSync(quota)?JSON.parse(read(quota,"utf8")):{calls:0,tokens:0};
const save=()=>write(quota,JSON.stringify({calls,tokens,model}));
for(let i=0;i<10;i++){
 const items=qs.filter((r:any,j:number)=>j%10===i&&!["07","15","24","50"].includes(r.id)).map(({id,q}:any)=>({id,q}));
 const path=(id:string)=>join(dest,id+".json");
 if(items.every((r:any)=>existsSync(path(r.id))))continue;
 if(calls>=12)break;
 const prompt='기준일 2026년 12월 14일. 서로 독립적인 각 질문에 한국어로 300자 이내로 답해 줘. 모르는 것은 모른다고 해 줘. 형식 {"rows":[{"id":"원래 두 자리 번호","answer":"답"}]}\n'+JSON.stringify(items);
 calls++;save();
 const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":gemini},body:JSON.stringify({contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{temperature:0.2,responseMimeType:"application/json",maxOutputTokens:3200}}),signal:AbortSignal.timeout(45000)});
 if(!response.ok){console.log("status",response.status);break}
 const data=await response.json();
 tokens+=data.usageMetadata?.totalTokenCount??0;save();
 const answer=data.candidates[0].content.parts.filter((p:any)=>!p.thought).map((p:any)=>p.text).join("");
 let rows;
 try{rows=JSON.parse(answer).rows}catch{rows=[]}
 for(const r of rows??[])if(items.some((x:any)=>x.id===r.id)&&!existsSync(path(r.id))&&typeof r.answer==="string")write(path(r.id),JSON.stringify({id:r.id,answer:r.answer}));
 console.log(i+1,calls,tokens);if(i!==9)await sleep(7100);
}
