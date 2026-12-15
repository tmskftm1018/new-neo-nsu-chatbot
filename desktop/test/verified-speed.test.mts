import test from "node:test";
import assert from "node:assert/strict";
import {createActions} from "../src/actions.ts";
import {coveredEvent} from "../src/answer-completion.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";
import {extractEventFacts} from "../src/event-facts.ts";
import {investigation} from "../src/investigation.ts";
import {noticeScopeGuard} from "../src/notice-scope.ts";
import {runCampusInfo} from "../src/campus-info.ts";
import {officialBody} from "../src/documents.ts";
import {ModelUnavailableError,createRequestWindow,createProviders} from "../src/providers.ts";
import {z} from "zod";
test("the 16th local request waits only until the oldest expires",()=>{
  const reserve=createRequestWindow();
  for(let i=0;i<15;i++)assert.deepEqual(reserve("gemini-3.5-flash-lite",1000*i),{used:i+1,wait:0});
  assert.deepEqual(reserve("gemini-3.5-flash-lite",15200),{used:15,wait:45});
  assert.deepEqual(reserve("gemini-3.1-flash-lite",15200),{used:1,wait:0});
  assert.deepEqual(reserve("gemini-3.5-flash-lite",60000),{used:15,wait:0});
});
test("distinguish quota from temporary service failures without retries",async t=>{
  const p=createProviders({gemini:"mock",tavily:"",model:"mock"});
  let status=429;
  const fake=t.mock.method(globalThis,"fetch",async()=>new Response("",{status}));
  await assert.rejects(p.ask("",z.object({}),new AbortController().signal),/사용 한도.*429/);
  status=503;
  await assert.rejects(p.ask("",z.object({}),new AbortController().signal),/일시적.*503/);
  assert.equal(fake.mock.callCount(),2);
});

const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=9200";
const title="2026년 창작캠프 안내";
const now="2026-12-01T03:00:00Z";
const q="2026년 창작캠프 장소와 마일리지 알려줘";
test("exclude a mismatched short semester title before downloading any files",()=>{
  const guard=noticeScopeGuard("2026년 2학기 창작캠프 신청 기간");
  assert.equal(guard.validTitle("[모집] 2026-1 창작캠프"),false);
  assert.equal(guard.validTitle("2026-2 창작캠프"),true);
  assert.equal(guard.validTitle("2026-1-18 창작캠프"),true);
  assert.equal(guard.validTitle("2026-1 월간 소식"),true);
});
test("an outage cannot blend two unrelated notices into one set of directions",async()=>{
  const a=officialBody("<p>대여 규정에 따라 실습장비 대여 신청서는 공학관에서 제출합니다.</p>","실습장비 대여 규정",url);
  const b=officialBody("<p>기숙사 신청서는 온라인으로 제출하고 실습장비는 반입할 수 없습니다.</p>","기숙사",url+"1");
  const sources={async search(){return {bundles:[a,b],departments:[],missed:0};}};
  const r=await runCampusInfo(sources,{async ask(){throw new ModelUnavailableError("offline");}},
    "남서울대 실습장비 대여 규정에 신청서는 어디로 제출해?",new AbortController().signal);
  assert.match(r.sections[0].text,/공학관/);
  assert.doesNotMatch(r.sections[0].text,/기숙사/);
});
test("specific titles avoid weak attachment reads only if the requested fields exist",async()=>{
  for(const complete of [true,false]){
    const reads=[];
    const names=["창의디자인 학습공동체 모집","창의디자인 행사 모집","창의디자인 자료 모집"];
    const entries=names.map((title,i)=>({title,id:i+1,boardId:1,posted:"2026-02-01",modified:"2026-02-01",pinned:false}));
    const catalog=createCampusCatalog(undefined,{},{
      async list(){return {entries};},
      async read(board,id,reader,signal,e){
        reads.push(id);
        const text=complete?"신청 기간 2026년 3월 1일 ~ 4월 1일":"참여 안내";
        return {entry:e,bodyRead:true,bundle:officialBody("<p>"+text+"</p>",e.title,url+id)};
      }
    });
    const question="2026년 창의디자인 학습공동체 신청 기간";
    await catalog.search(question,new AbortController().signal,question,{boardIds:[1],preferNamed:true});
    if(complete)assert.deepEqual(reads,[1]);else assert.ok(reads.length>1);
  }
});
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
