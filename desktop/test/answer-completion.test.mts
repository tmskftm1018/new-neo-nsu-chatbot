import { fixtureEmail } from "./synthetic-contact.mts";
import assert from "node:assert/strict";
import test from "node:test";
import {completeSchoolAnswer} from "../src/answer-completion.ts";
import {investigation} from "../src/investigation.ts";
import {createActions} from "../src/actions.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";
import {shareText} from "../src/renderer/share.ts";

const title="2026년 2학기 창작캠프 모집";
const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=12000";
const fee="참가비는 한 사람당 12,000원입니다.";
const count="캠프 정원은 20명입니다.";
const q="2026년 2학기 창작캠프 정원과 참가비는 얼마야?";
function doc(text,link=url,name=title){
  return {title:name,url:link,links:[],notices:[],passages:[{id:"a",title:name,kind:"official",url:link,postedAt:"2026-09-01",text}]};
}
const ref={part:"참가비",passageId:"p1",quote:fee};
function fixture(){
  const result={kind:"campus-info",format:"list",checkedAt:"2026-10-02T00:00:00Z",title,question:q,
    sections:[{heading:"모집 인원",text:count,evidence:[{title,kind:"official",url,quote:count}]}],
    notes:[],sources:[{label:title,url}]};
  const controller=new AbortController();
  const prompts=[],searches=[];
  const response=[{topic:"창작캠프",missing:[ref]}];
  const ctx={input:{kind:"text",text:q},result,signal:controller.signal,remainingMs:60000,documents:[doc(count+" "+fee)],
    run:investigation({stage:"",modelCalls:0}),providers:{
      async ask(prompt,schema){prompts.push(prompt);return schema.parse(response.shift());}
    },catalog:{async search(...args){searches.push(args);return {bundles:[]};}}};
  return {ctx,result,prompts,searches,response,controller};
}
test("the agent can identify an unanticipated missing field and credit the original source",async()=>{
  const f=fixture();
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.prompts.length,1);
  assert.equal(f.searches.length,0);
  assert.deepEqual(f.result.sections.map(x=>x.text),[count,fee]);
  assert.equal(f.result.sections[1].evidence[0].url,url);
  assert.deepEqual(f.ctx.run.stats.completion,{state:"done",missing:1,filled:1,searched:false});
});
test("the next request is restricted to the actual gaps, not the full draft",async()=>{
  const f=fixture();
  f.ctx.documents=[doc(count)];
  const other=url+"1";
  f.response[0].missing=[{part:"참가비"}];
  f.response.push({found:[{...ref,passageId:"p2"},{...ref,part:"정원"}]});
  f.ctx.catalog.search=async(query,signal,scope,options)=>{
    assert.ok(options.exclude.has(url));
    assert.equal(scope,q);
    assert.equal(options.keyword,"창작캠프");
    assert.equal(options.accepts({title:"2025년 2학기 창작캠프 모집"}),false);
    assert.equal(options.accepts({title:"2026년 2학기 요리교실 모집"}),false);
    return {bundles:[doc(fee,other)]};
  };
  const ask=f.ctx.providers.ask;
  f.ctx.providers.ask=async(prompt,schema)=>{
    if(prompt.startsWith("누락 항목 추가 조사")){
      const data=JSON.parse(prompt.split("\n").at(-1));
      assert.deepEqual(data.parts,["참가비"]);
      f.response[0].found[0].passageId=data.passages.find(p=>p.text===fee).id;
    }
    return ask(prompt,schema);
  };
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.prompts.length,2);
  assert.equal(f.result.sections.length,2);
  assert.equal(f.result.sources[1].url,other);
  assert.equal(f.result.sections[1].text,fee);
});
test("no fabricated quotes, unsupported authority, OCR, out-of-scope terms or conflicting fees",async()=>{
  for(const variant of ["invented","ocr","conflicting","older","private","other","wrong field","other round","agency"]){
    const f=fixture();
    const b=f.ctx.documents[0];
    if(variant==="invented") f.response[0].missing[0]={...ref,quote:fee.replace("12","25")};
    if(variant==="ocr") b.passages[0].extraction="ocr";
    if(variant==="conflicting")b.passages[0].text="참가비는 12,000원입니다. 참가비는 13,000원입니다.";
    if(variant==="conflicting")f.response[0].missing=[{...ref,quote:"참가비는 12,000원입니다."}];
    if(variant==="older") b.title="2025년 2학기 창작캠프 모집";
    if(variant==="private")b.passages[0].kind="user";
    if(variant==="other")f.response[0].missing=[{...ref,quote:count}];
    if(variant==="wrong field")f.response[0].missing=[{...ref,part:"비밀번호"}];
    if(variant==="other round"){f.ctx.input.text=q+" 2차";b.title=title+" 3차";}
    if(variant==="agency")b.url=b.passages[0].url="https://www.nsu.ac.kr.invalid/path";
    await completeSchoolAnswer(f.ctx);
    assert.equal(f.result.sections.length,1,variant);
    assert.equal(f.prompts.length,1,variant);
    assert.ok(f.searches.length<=1);
  }
});
test("stop, errors and privacy exclusions keep confirmed claims intact",async()=>{
  for(const input of [{kind:"kakao"},{kind:"public"},{attachment:{}},{verify:true},{text:"학번 20260001 성적과 장학금 조회"}]){
    const f=fixture();
    Object.assign(f.ctx.input,input);
    await completeSchoolAnswer(f.ctx);
    assert.equal(f.prompts.length,0);
  }
  const f=fixture();
  f.response[0].missing=[];
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.searches.length,0);
  assert.equal(f.ctx.run.stats.completion.state,"done");
  const second=fixture();
  second.ctx.providers.ask=async()=>{throw Error("offline");};
  await completeSchoolAnswer(second.ctx);
  assert.equal(second.ctx.run.stats.completion.state,"stopped");
  assert.deepEqual(second.result.sections.map(s=>s.text),[count]);
  second.controller.abort();
  await assert.rejects(completeSchoolAnswer(second.ctx),{name:"AbortError"});
});
test("no action on arbitrary model-supplied search terms, and no stale notes on recovery",async()=>{
  const f=fixture();
  f.response[0]={topic:"secret.invalid",missing:[{part:"참가비"}]};
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.searches.length,0);
  assert.match(f.result.notes.join(" "),/참가비/);
  f.response.push({topic:"창작캠프",missing:[ref]});
  await completeSchoolAnswer(f.ctx);
  assert.deepEqual(f.result.notes,[]);
});
test("the notice path only updates an unresolved item with a verified quotation",async()=>{
  const f=fixture();
  f.ctx.result={kind:"notice",title,items:[{id:"1",label:"참가비",status:"unknown",reason:"",evidence:[]}],conditions:[],
    checkedAt:f.result.checkedAt,notes:[]};
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.ctx.result.items.length,1);
  assert.equal(f.ctx.result.items[0].status,"supported");
  assert.equal(f.ctx.result.items[0].reason,fee);
});
test("contact details are omitted in prompts without losing eligible facts on the same page",async()=>{
  const f=fixture();
  f.ctx.documents=[doc(fee+" 문의 담당자 " + fixtureEmail)];
  await completeSchoolAnswer(f.ctx);
  assert.doesNotMatch(f.prompts[0],/contact@example/);
  assert.ok(f.prompts[0].includes(fee));
  assert.equal(f.result.sections[1].text,fee);
});
test("a failed second pass retains the successful part and marks only unresolved fields",async()=>{
  const f=fixture();
  f.ctx.input.text+=" 장소도 알려줘";
  f.response[0].missing=[ref,{part:"장소"}];
  f.ctx.catalog.search=async()=>{throw new Error("timeout");};
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.ctx.run.stats.completion.state,"stopped");
  assert.deepEqual(f.result.sections.map(s=>s.text),[count,fee]);
  assert.match(f.result.notes.join(" "),/장소/);
  assert.doesNotMatch(f.result.notes.join(" "),/참가비/);
});
test("the same evidence is not searched indefinitely and cancellation is propagated",async()=>{
  const f=fixture();
  f.response[0].missing=[{part:"참가비"}];
  f.ctx.catalog.search=async()=>({bundles:f.ctx.documents});
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.prompts.length,1);
  assert.equal(f.ctx.run.stats.completion.state,"incomplete");
  const g=fixture();
  g.ctx.providers.ask=async()=>{g.controller.abort();return g.response[0];};
  await assert.rejects(completeSchoolAnswer(g.ctx),{name:"AbortError"});
  assert.equal(g.result.sections.length,1);
});
test("an empty answer cannot pass as complete even if the model reports no gaps",async()=>{
  const f=fixture();
  f.result.sections=[];
  f.ctx.documents=[];
  f.response[0]={topic:"창작캠프",missing:[]};
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.searches.length,1);
  assert.equal(f.ctx.run.stats.completion.state,"incomplete");
  assert.equal(f.result.sections.length,0);
});
test("recover verified rows from a numbered event even when the audit is unavailable",async()=>{
  const f=fixture();
  f.result.sections=[];
  f.ctx.input.text="2026년 2학기 창작캠프(4) 장소와 마일리지 알려줘";
  f.ctx.documents=[doc("장소: 산림관 강의실 ○ 혜택: 마일리지 9점",url,title+"(4)"),
    doc("장소: 미래관 강의실 ○ 혜택: 마일리지 30점",url+"2",title+"(3)")];
  f.ctx.providers.ask=async()=>{throw Error("unavailable");};
  await completeSchoolAnswer(f.ctx);
  assert.equal(f.ctx.run.stats.completion.state,"stopped");
  assert.equal(f.ctx.run.stats.completion.recovered,2);
  assert.match(f.result.sections.map(x=>x.text).join(" "),/산림관.*9점/);
});
test("ignore a different program's amendment, but never ignore the named event's revision",async()=>{
  for(const revision of ["창작 공예 워크숍", "창작캠프 행사"]){
    const f=fixture();
    f.ctx.input.text="2026년 2학기 창작캠프 작품전 공예 창작 부문은 몇 명이 참여해?";
    f.result.sections=[];
    f.ctx.documents=[doc(count,url,"2026년 2학기 창작캠프 작품전"), doc("정원은 50명입니다.",url+"2","2026년 2학기 "+revision+" 정정 안내")];
    f.response[0]={topic:"",missing:[]};
    await completeSchoolAnswer(f.ctx);
    assert.equal(f.result.sections.length,revision.startsWith("창작캠프")?0:1);
  }
});
test("fast answers pass through the same audit before history, sharing and link authorization",async()=>{
  const b=doc(count+" "+fee);
  const catalog=createCampusCatalog(undefined,{});
  const guides=createCampusInfoSources({});
  catalog.search=async()=>({bundles:[b]});
  const saved=[];
  const actions=createActions({connection:()=>({gemini:true,tavily:false}),credentials:async()=>({}),history:()=>saved,
    addHistory:async i=>saved.push(i)},undefined,()=>({
      async ask(prompt,schema){
        if(prompt.startsWith("답변 누락 점검"))return schema.parse({topic:"창작캠프",missing:[ref]});
        throw Error("unexpected prompt");
      }
    }),{catalog,guides});
  const r=await actions.invoke("notice",[{kind:"text",text:q}]);
  assert.ok(r.ok);
  assert.equal(saved.length,1);
  assert.equal(saved[0].stats.completion.filled,1);
  assert.match(shareText(saved[0]),/12,000원/);
  assert.equal((await actions.invoke("open",[url])).ok,true);
});
