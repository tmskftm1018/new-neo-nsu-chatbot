// Read-only aggregation of reviewed marks. No profiles, API keys or model calls.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
process.chdir(__dirname);
assert.equal(createHash("sha256").update(readFileSync("questions.json")).digest("hex"),
 "638f82652cbba46038781ef5df4da3289ea33b6ffaa15754e6b70a75e89a6abd");
const questions = require("./questions.json");
const baseline = require("./marks.json");
const followup = require("./follow-up.json");
const group = questions.filter(q=>q.group==="추가" && q.category!=="행동");
assert.equal(group.length,22);
assert.deepEqual(Object.keys(followup),[...group.map(q=>q.id),"49"]);
function aggregate(rows, marks) {
 const results = rows.map(q=>{
  const r=marks[q.id];
  assert.equal(r.app.length,q.expect.length);
  assert.match(r.app,/^[CMW]+$/);
  assert.ok(r.ms>0 && Number.isInteger(r.calls));
  return r;
 });
 const decisions=results.map(r=>r.app).join("");
 const count=k=>decisions.split(k).length-1;
 const ms=results.map(r=>r.ms).sort((a,b)=>a-b);
 return {facts:decisions.length,correct:count("C"),missing:count("M"),wrong:count("W"),
   complete:results.filter(r=>/^C+$/.test(r.app)).length,
   rate:(100*count("C")/decisions.length).toFixed(1)+"%",
   calls:results.reduce((s,r)=>s+r.calls,0),
   medianMs:(ms[Math.floor((ms.length-1)/2)]+ms[Math.floor(ms.length/2)])/2};
}
for (const category of ["전체",...new Set(group.map(q=>q.category))]){
 const selected=group.filter(q=>category==="전체"||q.category===category);
 console.log(category);
 console.table({before:aggregate(selected,baseline),after:aggregate(selected,followup)});
}
console.log("49번 행동 문항",baseline["49"].app,followup["49"].app);
