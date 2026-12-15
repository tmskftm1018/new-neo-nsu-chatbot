const rows = require("./final8.json");
const assert = require("node:assert/strict");
assert.equal(rows.length,8);
assert.equal(new Set(rows.map(x=>x.source)).size,8);
const total = a => a.reduce((s,n)=>s+n,0);
const medianSeconds = a => {
  const sorted = [...a].sort((a,b)=>a-b);
  return (sorted[3]+sorted[4])/2000;
};
for (const method of ["plain","neo"]) {
  const answers = rows.map(r=>r[method]);
  assert.ok(answers.every(r=>/^[CWM]{2}$/.test(r.grade)));
  const [correct,wrong,missing] = [..."CWM"].map(tag=>answers.map(a=>a.grade).join("").split(tag).length-1);
  console.log(method,{correct,wrong,missing,percent:correct/16*100,
    complete:answers.filter(a=>a.grade==="CC").length,links:answers.filter(a=>a.link).length,
    citations:total(answers.map(a=>a.citations)),calls:total(answers.map(a=>a.status.length)),
    tokens:total(answers.map(a=>a.tokens)),errors:answers.flatMap(a=>a.status).filter(n=>n!==200),
    median:medianSeconds(answers.map(a=>a.ms)),adjusted:medianSeconds(answers.map(a=>a.ms-a.waitMs))});
}
