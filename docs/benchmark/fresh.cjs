const {createHash}=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const raw=fs.readFileSync(path.join(__dirname,"fresh-questions.json"),"utf8").replace(/\r\n/g,"\n");
const data=require("./fresh-marks.json");
const questions=JSON.parse(raw);
const previous=require("./completion-marks.json").repeat;
const check=require("node:assert/strict");
check.equal(createHash("sha256").update(raw).digest("hex"),data.sha256);
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const median=xs=>{
 const a=[...xs].sort((a,b)=>a-b);
 return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};
function score(rows,ids){
 check.deepEqual(rows.map(x=>x.id),ids);
 for(const row of rows){
   check.match(row.grade,/^[CWM]{2}$/);
   if(row.failure)check.ok(row.ms===null && row.grade==="MM");
   else check.ok(Number.isFinite(row.ms)&&row.ms>0&&row.ms>=(row.waitMs??0));
 }
 const count=k=>sum(rows.map(r=>r.grade.split(k).length-1));
 const correct=count("C"),wrong=count("W"),missing=count("M");
 const timed=rows.filter(r=>!r.failure);
 return {questions:rows.length,correct,wrong,missing,percent:100*correct/(2*rows.length),
   complete:rows.filter(r=>r.grade==="CC").length,
   link:rows.filter(r=>r.link).length,calls:sum(rows.map(r=>r.calls)),web:sum(rows.map(r=>r.web??0)),
   tokens:sum(rows.map(r=>r.tokens)),timed:timed.length,medianMs:median(timed.map(r=>r.ms)),
   netMedianMs:timed.every(r=>r.waitMs!=null)?median(timed.map(r=>r.ms-r.waitMs)):null,
   maxMs:Math.max(...timed.map(r=>r.ms))};
}
const fresh=questions.map(q=>q.id);
const old=previous.map(q=>q.id);
const table={plain:score(data.plain,fresh),neo:score(data.neo,fresh),before:score(previous,old),after:score(data.speed,old)};
table.plain.calls+=data.plainAdditionalStatus.length;
const fields=require("./field-marks.json");
table.fieldRetest=score(fields,fresh);
check.ok(fields.every(row=>row.matched<=row.citations && row.status.length===row.calls));
const quoteCounts={matched:sum(fields.map(r=>r.matched)),citations:sum(fields.map(r=>r.citations))};
if(require.main===module)console.log("Literal quote matches",quoteCounts);
if(require.main===module)console.table(table);
module.exports=table;
