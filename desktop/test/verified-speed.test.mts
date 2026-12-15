import test from "node:test";
import assert from "node:assert/strict";
import {createActions} from "../src/actions.ts";
import {coveredEvent} from "../src/answer-completion.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";
import {extractEventFacts} from "../src/event-facts.ts";
import {investigation} from "../src/investigation.ts";

const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=9200";
const title="2026년 창작캠프 안내";
const now="2026-12-01T03:00:00Z";
const q="2026년 창작캠프 장소와 마일리지 알려줘";
const article=(text="장소: 창의관 강의실 ○ 마일리지 7점")=>({url,title,links:[],notices:[],
  passages:[{id:"x",kind:"official",url,title,text,postedAt:"2026-10-01"}]});
test("skip only a complete exact match and keep auditing unparsed requests",()=>{
  const b=article();
  const r=extractEventFacts(q,now,[b]);
  assert.ok(r);
  assert.ok(coveredEvent(q,r,[b]));
  for(const tail of ["준비물","하지만 참가비도", "몇 팀", "예외 조건", "신청 방법", "몇 학점", "저녁 식사는 줘?"]){
    assert.equal(coveredEvent(q+" "+tail,r,[b]),false,tail);
  }
  assert.equal(coveredEvent(q,r,[article("장소: 별관")]),false);
  assert.equal(coveredEvent(q,{...r,sections:r.sections.slice(1)},[b]),false);
  assert.equal(coveredEvent(q,{...r,notes:["일부 게시판은 저장된 자료를 사용했어요."]},[b]),false);
  b.passages[0].extraction="ocr";
  assert.equal(coveredEvent(q,r,[b]),false);
});
test("a duration or the second endpoint cannot be inferred from a single clock",()=>{
  const b=article("일시: 2026년 10월 5일 15:00");
  const query="2026년 창작캠프 몇 시부터 몇 분";
  const r=extractEventFacts(query,now,[b]);
  assert.ok(r);
  assert.equal(coveredEvent(query,r,[b]),false);
  assert.equal(coveredEvent("2026년 창작캠프 시작과 종료 날짜·시각",r,[b]),false);
});
test("a verified event uses no Gemini calls and still authorizes evidence",async()=>{
  const catalog=createCampusCatalog(undefined,{});
  catalog.search=async()=>({bundles:[article()]});
  let attempts=0;
  const saved=[];
  const actions=createActions({connection:()=>({gemini:true,tavily:false}),credentials:async()=>({}),history:()=>saved,
    addHistory:async i=>saved.push(i)},undefined,()=>({ask:async()=>{attempts++;throw Error("offline");}}),
    {catalog,guides:createCampusInfoSources({})});
  const r=await actions.invoke("notice",[{kind:"text",text:q}]);
  assert.ok(r.ok);
  assert.equal(saved[0].stats.completion.state,"verified");
  assert.equal(attempts,0);
  assert.ok((await actions.invoke("open",[url])).ok);
});
test("listing cache is scoped to a run, board and term, honours abort and retries errors",async()=>{
  let calls=0,fail=false;
  const catalog=createCampusCatalog(undefined,{},{
    async list(){calls++; if(fail)throw Error("transient");return {entries:[]};},
    async read(){throw Error("unexpected");}
  });
  const controller=new AbortController();
  const run=investigation({});
  const search=(keyword,scope=run)=>catalog.search(q,controller.signal,q,{keyword,boardIds:[1],run:scope});
  await search("창작캠프");
  assert.equal(calls,1);
  await search("창작캠프");
  assert.equal(calls,1);
  assert.equal(run.stats.reusedLists,1);
  await search("창작캠프",investigation({}));
  assert.equal(calls,2);
  fail=true;
  await search("창작");
  fail=false;
  await search("창작");
  assert.equal(calls,4);
  controller.abort();
  await assert.rejects(search("창작캠프"),{name:"AbortError"});
});
