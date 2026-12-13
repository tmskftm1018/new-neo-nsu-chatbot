// Run with Node.js. Input comprises reviewed marks, never keys or answer logs.
const fs=require("node:fs"),assert=require("node:assert/strict");
process.chdir(__dirname);
const questions=require("./questions.json"),review=require("./marks.json");
assert.equal(require("node:crypto").createHash("sha256").update(fs.readFileSync("questions.json")).digest("hex"),"638f82652cbba46038781ef5df4da3289ea33b6ffaa15754e6b70a75e89a6abd");
const arms=["plain","web","app","solo"],labels=["Gemini 기본 질문","Gemini + Tavily","New Neo","Gemini 공통 지시"];
const local=["07","15","24","50"];
const all=questions.filter(q=>!local.includes(q.id)).map(q=>({...q,...review[q.id]}));
const facts=all.filter(q=>q.category!=="행동"),beh=all.filter(q=>q.category==="행동");
assert.equal(facts.length,43);assert.equal(beh.length,3);
const pct=(x,n)=>n?(100*x/n).toFixed(1)+"%":"산출 불가";
const csv=(file,rows)=>fs.writeFileSync(file,"\uFEFF"+rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(",")).join("\n")+"\n");
const count=(s,c)=>s.split(c).length-1;
for(const q of all){
 assert.ok(Number.isFinite(q.ms)&&q.ms>0);
 for(const key of arms){
 assert.match(q[key],/^[CMW]+$/);
 assert.equal(q[key].length,q.expect.length,q.id+key);
 assert.ok((q[key+"Ref"]??0)<=count(q[key],"C"));
 }
}
function summary(group,key) {
 const s=group.map(q=>q[key]).join("");
 const c=count(s,"C"),w=count(s,"W"),m=count(s,"M"),n=s.length;
 const ref=group.reduce((a,q)=>a+(q[key+"Ref"]??0),0);
 const full=group.filter(q=>/^C+$/.test(q[key])).length;
 return [n,c,w,m,pct(c,n),pct(w,c+w),ref,full,group.length,pct(m,n)];
}
const table=[["문항군","조건","필수 사실","정답","오답","미제공","정답률","답한 항목 중 오류율","공식 근거 동반 정답","완전 정답 문항","사실 문항","미제공률"]];
for(const name of ["전체","기존","추가",...new Set(facts.map(q=>q.category))]){
 const group=facts.filter(q=>name==="전체"||q.group===name||q.category===name);
 arms.forEach((k,i)=>table.push([name,labels[i],...summary(group,k)]));
}
csv("summary.csv",table);
console.table(table.slice(0,13));
const detail=[["번호","구분","유형","질문","정답 기준",...labels,"검색 근거 정답 수","New Neo 근거 정답 수","New Neo 밀리초","검토 메모","기준 문서","두 번째 문서"]];
let md="# 문항별 채점과 원문\n\n[결과 요약](README.md) · [채점표 CSV](results.csv) · [분야별 집계](summary.csv)\n\n정답 기준 순서대로 **C**는 정답, **W**는 잘못된 단정, **M**은 미제공 또는 일부만 제공한 답이다. 행동 문항에서 C는 요구된 행동을 충족했다는 뜻이다. 링크는 정답 기준을 정할 때 참고한 자료다. 응답에 실제로 공식 근거가 붙었는지는 CSV에 따로 표시했다.\n";
for(const [title,group] of [["사실 질문",facts],["확인과 되묻기",beh]]){
 md+="\n## "+title+"\n\n번호 | 질문과 기준 | 기본 | 검색 | New Neo | 공통 지시 | 검토 메모\n---|---|---|---|---|---|---\n";
 for(const q of group){
 const marks=arms.map(k=>q[k]);
 detail.push([q.id,q.group,q.category,q.q,q.expect.join(" / "),...marks,q.webRef??0,q.appRef??0,q.ms,q.note,q.source,q.also??""]);
 md+=[q.id,q.q+"<br>**"+q.expect.join(" · ")+"**<br>[원문]("+q.source+")"+(q.also?" [원문 2]("+q.also+")":"")+" · "+q.locator,...marks,q.note].join(" | ")+"\n";
 }
}
csv("results.csv",detail);fs.writeFileSync("results.md",md);
const times=all.map(q=>q.ms).sort((x,y)=>x-y);
console.log("ms median, p90 nearest rank, max", (times[22]+times[23])/2,times[Math.ceil(.90*times.length)-1],times.at(-1));
console.log("behavior",arms.map(k=>beh.map(q=>q[k]).join("")));
let svg='<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="800" viewBox="0 0 1440 800" role="img" aria-labelledby="title desc"><title id="title">남서울대 질문 43개, 필수 사실 85개</title><desc id="desc">정답, 오답, 미제공 개수를 조건별로 비교</desc><rect width="1440" height="800" fill="#10182b"/><g font-family="Pretendard, Malgun Gothic, sans-serif" fill="#f5f8ff">';
function label(x,y,t,size=28,color="#f5f8ff",weight=500){svg+='<text x="'+x+'" y="'+y+'" font-size="'+size+'" font-weight="'+weight+'" fill="'+color+'">'+t+'</text>'}
label(80,78,"NEW NEO    /    2026. 12. 14.",24,"#86e4cc",700);
label(80,158,"학교 질문 43개에서 필수 사실 85개를 확인했어요",49,"white",700);
const colors=["#5ee0bc","#ff937f","#64748b"];
["정답","오답","미제공"].forEach((t,i)=>label(80+165*i,225,"■ "+t,26,colors[i],700));
for(let i=0;i<3;i++){
 const [n,c,w,m,p]=summary(facts,arms[i]);
 const y=288+i*136;
 label(80,y+34,labels[i],32,"white",700);
 let x=420;
 [c,w,m].forEach((v,j)=>{let width=765*v/n;svg+='<rect x="'+x+'" y="'+y+'" width="'+width+'" height="42" fill="'+colors[j]+'"/>';x+=width});
 label(1210,y+35,p,36,"#ffffff",700);
 label(420,y+85,"정답 "+c+"개     오답 "+w+"개     미제공 "+m+"개",26,"#dce6fc");
}
label(80,727,"막대 오른쪽은 필수 사실 정답률입니다. 미제공에는 부분 답변도 포함됩니다.",26,"#c5d0e7");
label(80,767,"Gemini 3.5 Flash-Lite  ·  학교 특화 개발 표본  ·  검색 조건은 Tavily 발췌 5개까지 제공",23,"#a8badc");
fs.writeFileSync("chart.svg",svg+"</g></svg>\n");
