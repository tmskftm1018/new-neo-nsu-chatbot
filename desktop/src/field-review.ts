import {hasAspect} from "./question-plan.ts";
import {requestedFields,fieldAnswered} from "./evidence-checks.ts";
import type {CampusInfoResult, HistoryItem, ResearchStats} from "./contracts.ts";
import {identifiableSlots} from "./notice-slots.ts";
import {requestedFacts} from "./event-facts.ts";
import {planned} from "./turn-plan.ts";

const prefix="공식 원문으로 확인하지 못한 항목이 있어요. ";
const aliases=new Map([
  ["일시","행사 일시"],["위치","장소"],["점수","마일리지"],["접수처","제출처"],
  ["횟수","운영 횟수"],["신청 기간","신청·접수 일정"],
]);
function identity(name:string){return aliases.get(name)??name;}
const requirements=planned((q:string)=>{
  const tests=new Map<string,(value:string)=>boolean>();
  for(const f of requestedFacts(q))tests.set(identity(f.heading),f.test);
  for(const slot of identifiableSlots(q))tests.set(identity(slot.name),slot.test);
  return tests;
});

// Only apply to answers from a fact extractor. A policy overview or a
// request to compare forms must not be turned into an event questionnaire.
export function reconcileFields(q:string,answer:CampusInfoResult){
  if(!answer.fieldChecks)return;
  const tests=answer.checkSource?new Map<string,(s:string)=>boolean>():requirements(q);
  const known=new Map(answer.fieldChecks.map(f=>[identity(f.name),f]));
  const target=new Map(known);
  for(const [name] of tests){
    // Avoid describing a single schedule as two missing periods.
    if(name==="행사 일시"&&[...tests.keys()].some(k=>/운영 시간|요일·시간|신청·접수 일정|서류 제출 마감/.test(k)))continue;
    if(!target.has(name))target.set(name,{name,state:"missing"});
  }
  const checks=Array.from(target,([id,field])=>{
    if(field.state==="conflict")return field;
    if(answer.checkSource==="aspects"){
      const requirement=requestedFields(q).find(f=>f.label===field.name);
      const present=answer.sections.some(s=>requirement?fieldAnswered(requirement,s.heading,s.text,s.evidence):
        hasAspect(field.name,{kind:"official",text:s.heading+" "+s.text})&&
        s.evidence.some(e=>hasAspect(field.name,{...e,text:e.quote})));
      return {name:field.name,state:present?"verified" as const:"missing" as const};
    }
    const match=tests.get(id);
    const ok=answer.sections.some(s=>s.evidence.some(e=>e.kind==="official"&&!e.extraction&&e.quote&&
      ((answer.checkSource==="rule"&&s.heading===field.name)||(match?.(e.quote)&&match(s.text))||
       (field.state==="verified" && s.heading.split(" · ").some(n=>identity(n)===id)&&s.text===e.quote))));
    return {name:field.name,state:ok?"verified" as const:"missing" as const};
  });
  answer.fieldChecks=checks;
  const missing=checks.filter(f=>f.state!=="verified").map(f=>f.name);
  // Preserve unrelated model-discovered gaps. Text only affects presentation.
  const extras=answer.notes.filter(n=>n.startsWith(prefix)).flatMap(n=>n.slice(prefix.length).split(" · "))
    .filter(name=>!target.has(identity(name)));
  answer.notes=answer.notes.filter(n=>!n.startsWith(prefix));
  const labels=[...new Set([...missing,...extras])];
  if(labels.length)answer.notes.push(prefix+labels.join(" · "));
  if(checks.some(f=>f.state==="conflict")&&!answer.notes.some(n=>/서로 달라|서로 일치하지|충돌/.test(n)))
    answer.notes.push("같은 항목의 근거가 서로 달라 한 가지 값으로 확정하지 않았어요.");
}

export function recordCoverage(q:string,result:HistoryItem["result"],stats:ResearchStats) {
  if(result.kind==="campus-info")reconcileFields(q,result);
  const checks=result.kind==="campus-info"?result.fieldChecks:
    result.items.map(i=>({name:i.label,state:i.status==="supported"||i.status==="contradicted"?"verified":"missing"}));
  if(!checks?.length)return;
  const missing=checks.filter(f=>f.state!=="verified").length;
  const old=stats.completion;
  const state=old?.state==="stopped"?"stopped":missing?"incomplete":old?.state??"done";
  stats.completion={...old,state,missing,filled:old?.filled??(checks.length-missing),searched:old?.searched??false};
}
