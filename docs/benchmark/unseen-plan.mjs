// Run in the frozen checkout with desktop dependencies installed. No model or network.
import {readFileSync} from "node:fs";
import {planQuestion,questionFocus} from "../../desktop/src/question-plan.ts";
import {requestedFields} from "../../desktop/src/evidence-checks.ts";
const data=name=>JSON.parse(readFileSync(new URL(name+".json",import.meta.url),"utf8"));
const known=data("follow-up");
for(const [name,questions] of [
  ["retest",data("questions").filter(x=>Object.hasOwn(known,x.id) && x.category!=="행동")],
  ["new",data("unseen-questions")]
]){
  const rows=questions.map(({id,q})=>{
    const {topics,fields}=planQuestion(q);
    return {id,topics,fields,focus:questionFocus(q),requirements:requestedFields(q).map(x=>x.label)};
  });
  console.log(name,{
    n:rows.length,noTopic:rows.filter(r=>!r.topics.length).length,
    noField:rows.filter(r=>!r.fields.length).length,
    multipleFields:rows.filter(r=>r.fields.length>=2).length,
    hasFocus:rows.filter(r=>r.focus).length,
    hasRequirement:rows.filter(r=>r.requirements.length).length,
  });
  if(process.argv.includes("--details")) console.table(rows);
}
