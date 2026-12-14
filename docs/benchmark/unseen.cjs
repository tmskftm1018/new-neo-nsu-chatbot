// Run with Node.js. Recomputes scores from human marks without calling any API.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const path = require("node:path");
const bytes = fs.readFileSync(path.join(__dirname,"unseen-questions.json"),"utf8").replace(/\r\n/g,"\n");
assert.equal(createHash("sha256").update(bytes).digest("hex"),"65b3406fbbfa298a7b7662573e67e1031ed83793b6f68a6a40654ed412a5b145");
const questions = JSON.parse(bytes);
const marks = require("./unseen-marks.json");
assert.equal(questions.length,16);
assert.equal(new Set(questions.map(q=>q.source)).size,16);
assert.deepEqual(marks.map(m=>m.id),questions.map(q=>q.id));
const rows = marks.map((m,i)=>{
  assert.match(m.grade,/^[CWM]{2}$/);
  assert.equal(questions[i].expect.length,2);
  assert.equal(typeof m.link,"boolean");
  for(const n of [m.ms,m.calls,m.web,m.tokens]) assert(Number.isSafeInteger(n) && n>=0);
  return {...m,category:questions[i].category};
});
const ratio = (a,b) => b ? a+"/"+b+" ("+(100*a/b).toFixed(1)+"%)" : "산출 불가";
function summarize(group) {
  const all = group.map(m=>m.grade).join("");
  const [c,w,m] = [..."CWM"].map(v=>[...all].filter(ch=>ch===v).length);
  return {
    correct: ratio(c,all.length), wrong:w, missing:m,
    complete: ratio(group.filter(r=>r.grade==="CC").length,group.length),
    answered: ratio(c+w,all.length), errorAmongAnswered:ratio(w,c+w),
    source:ratio(group.filter(r=>r.link).length,group.length),
  };
}
const by = key=>Object.fromEntries([...new Set(rows.map(r=>r[key]))].map(v=>[v,summarize(rows.filter(r=>r[key]===v))]));
const times = rows.map(r=>r.ms).sort((a,b)=>a-b);
const sum = field=>rows.reduce((acc,m)=>acc+m[field],0);
console.log(JSON.stringify({
  total:summarize(rows), byCategory:by("category"), byLink:by("link"),
  byWarning:by("modelWarning"),
  sensitivityExcludingPreviouslyLinkedOrReposted:summarize(rows.filter(r=>!["U07","U11"].includes(r.id))),
  calls:sum("calls"),web:sum("web"),tokens:sum("tokens"),
  medianMs:(times[7]+times[8])/2,maxMs:times[15]
},null,2));
