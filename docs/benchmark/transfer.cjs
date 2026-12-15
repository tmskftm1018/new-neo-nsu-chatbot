// Offline aggregation of the manual two-field marks. No user history or API keys.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
function load(name, hash) {
  const data=fs.readFileSync(path.join(__dirname,name+'.json'),'utf8').replace(/\r\n/g,'\n');
  if(hash) assert.equal(createHash('sha256').update(data).digest('hex'),hash);
  return JSON.parse(data);
}
function score(questions,marks){
  assert.deepEqual(marks.map(r=>r.id),questions.map(q=>q.id));
  for(const [i,r] of marks.entries()) {
    assert.match(r.grade,/^[CWM]{2}$/);
    assert.equal(questions[i].expect.length,2);
    assert.equal(typeof r.link,"boolean");
    for(const n of [r.ms,r.calls,r.web,r.tokens]) assert(Number.isInteger(n)&&n>=0);
  }
  const ms=marks.map(r=>r.ms).sort((a,b)=>a-b);
  const sum=k=>marks.reduce((n,r)=>n+r[k],0);
  const all=marks.map(r=>r.grade).join("");
  const [correct,wrong,missing]=["C","W","M"].map(c=>[...all].filter(x=>x===c).length);
  return {questions:marks.length, facts:all.length,correct,wrong,missing,
    percent:(100*correct/all.length).toFixed(1),complete:marks.filter(r=>r.grade==="CC").length,
    link:marks.filter(r=>r.link).length, calls:sum("calls"),web:sum("web"),reportedTokens:sum("tokens"),
    medianMs:(ms[Math.floor((ms.length-1)/2)]+ms[Math.floor(ms.length/2)])/2};
}
const original=load("unseen-questions","65b3406fbbfa298a7b7662573e67e1031ed83793b6f68a6a40654ed412a5b145");
const fresh=load("transfer-questions","0a56f6d3ba29715bea74ce6a834e96a2e431389915831ec1673b2dafa2bb721b");
const audit=load("completion-marks");
assert.equal(new Set([...original,...fresh].map(r=>r.source)).size,22);
console.table({
  before:score(original,load("unseen-marks")),
  retest:score(original,load("unseen-retest")),
  fresh:score(fresh,load("transfer-marks")),
  auditFirst:score(fresh,audit.first),
  auditRepeat:score(fresh,audit.repeat)
});
assert.deepEqual(audit.single.map(m=>m.id),["V01"]);
console.log("Separate single check (excluded from both six-question totals)",audit.single[0].grade);
