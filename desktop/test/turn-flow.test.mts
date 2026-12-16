import test from "node:test";
import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {createActions} from "../src/actions.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";
import {canReuseFreshGuide,createGuideBodyCache} from "../src/campus-guide-cache.ts";
import {htmlVersion} from "../src/html-tables.ts";
import {shareText} from "../src/renderer/share.ts";
import {presentNotes} from "../src/renderer/answer-copy.ts";
import {inQuestionTurn,intentOf} from "../src/turn-plan.ts";
import {planQuestion} from "../src/question-plan.ts";
import {requestedFacts} from "../src/event-facts.ts";
import {groundedSlots,missingSlots,singlePublication} from "../src/notice-slots.ts";
import {reconcileFields} from "../src/field-review.ts";
import {investigation} from "../src/investigation.ts";

const title="2026년 가상환경 세미나 안내";
const count="모집 인원: 40명",place="장소: 예시관 가상홀";
const question="2026년 가상환경 세미나는 몇 명이고 어디에서 진행돼?";
const body="행사 일시: 2026년 10월 14일 15:00 ○ "+place+" ○ "+count;
const posted="2026-10-01 09:00:00";
const checked="2026-11-15T03:00:00Z";
function article(text=body,id=9200){
  const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id="+id;
  return {url,title,links:[],notices:[],htmlVersion,passages:[{id:"x",kind:"official",url,title,text,postedAt:posted}]};
}
const signal=new AbortController().signal;
function mock(articles=[article()],guides?,catalog?,connected=false){
  const calls=[],log=[];
  const index=catalog??{
    async search(q,abort,scope,options){
      calls.push(options?.exclude?"retry":"search");
      const bundles=articles.filter(b=>!options?.exclude?.has(b.url)).slice(0,1);
      return {bundles,recentPosts:bundles.map(b=>({title:b.title,url:b.url,posted,bodyRead:true,bundle:b}))};
    },
    async latest(){calls.push("latest");}
  };
  const api=guides??{async search(){calls.push("guide");return {bundles:[],departments:[],missed:0};},hasLink:async()=>false};
  const app=createActions({history:()=>log,addHistory:async item=>log.push(item),
    credentials:async()=>{calls.push("credentials");throw Error("No keys");},
    connection:()=>({gemini:connected,tavily:connected,model:"mock"})},undefined,
    ()=>{throw Error("No providers")},{catalog:index,guides:api});
  return {app,calls,log,async ask(text=question){
    const r=await app.invoke("notice",[{kind:"text",text}]);
    assert.ok(r.ok,JSON.stringify(r));
    return r.value;
  }};
}
async function folder(t){
  const dir=await mkdtemp(join(tmpdir(),"neo-turn-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test("plans are shared within the investigation but isolated between questions",async()=>{
  const p=await inQuestionTurn(async()=>{
    const original=planQuestion(question);
    await Promise.resolve();
    assert.equal(original,planQuestion(question));
    return original;
  });
  assert.notEqual(p,inQuestionTurn(()=>planQuestion(question)));
  assert.ok(p.fields.includes("위치")&&p.fields.includes("인원"));
  assert.ok(!planQuestion("세미나가 언제 어디에서 진행돼?").fields.includes("신청 기간"));
  assert.deepEqual(requestedFacts("서류를 어디에 제출해?").map(f=>f.heading),["제출처"]);
  assert.equal(intentOf("어디에서 신청해?").venue,false);
});
test("different wording reaches the same source fields and opens the cited post",async()=>{
  for(const tail of ["언제 어느 홀에서 진행됐어?","언제 어디에서 진행됐어?","언제 어디서 열려?",
    "몇 명이고 장소가 어디야?","몇 명이고 어디에서 진행돼?"]){
    const app=mock();
    const saved=await app.ask("2026년 가상환경 세미나는 "+tail);
    assert.equal(saved.stats.completion.missing,0,tail);
    assert.match(shareText(saved),/가상홀/);
    assert.match(shareText(saved),tail.includes("명")?/40명/:/15:00/);
    assert.equal(saved.result.sections.length,2);
    assert.deepEqual(app.calls,["search"]);
    assert.ok((await app.app.invoke("open",[article().url])).ok);
  }
});
test("no missing location is silently treated as zero, even if display notes change",async()=>{
  const app=mock([article(count)]);
  const saved=await app.ask();
  assert.deepEqual(app.calls,["search","retry"]);
  assert.equal(saved.stats.completion.searched,true);
  assert.equal(saved.stats.completion.missing,1);
  assert.match(shareText(saved),/장소/);
  saved.result.notes=[];
  assert.deepEqual(missingSlots(saved.result),["장소"]);
});
test("second lookup must improve a whole publication and reproduce the previous value",async()=>{
  for(const [extra,expected] of [[body,0],[place,1],[body.replace("40명","41명"),2]]){
    const app=mock([article(count),article(extra,9201)]);
    const saved=await app.ask();
    assert.equal(saved.stats.completion.missing,expected);
    assert.equal(new Set(saved.result.sections.flatMap(s=>s.evidence.map(e=>e.url))).size,expected===2?0:1);
    if(!expected)assert.equal(saved.result.sources[0].url,article(extra,9201).url);
    else assert.doesNotMatch(shareText(saved),/41명/);
    if(expected===2)assert.doesNotMatch(shareText(saved),/40명/);
  }
});
test("a conflict between equally relevant posts stays unresolved",()=>{
  const r=singlePublication(question,checked,[article(),article(body.replace("40명","45명"),9201)]);
  reconcileFields(question,r);
  assert.ok(r.fieldChecks.some(f=>f.state==="conflict"&&f.name==="인원"));
  assert.ok(r.sections.every(s=>!s.text.includes("명")));
  assert.deepEqual(missingSlots(r),["인원"]);
});
test("stored-only is a restriction, not a hint; dates and empty local matches cannot unlock network calls",async()=>{
  for(const q of ["저장된 자료만 보고 2026년 도서관 대출 권수 알려줘","저장된 자료만 보고 최신 도서관 대출 권수 알려줘",
    "오프라인으로 복학 언제야?","저장본만 보고 이번 학기 장학금 알려줘","외부 검색 없이 올해의 공지 알려줘"]){
    const app=mock([], {snapshot:async()=>undefined},undefined,true);
    const item=await app.ask(q);
    assert.deepEqual(app.calls,[],q);
    assert.equal(item.result.storedOnly,true);
    assert.match(shareText(item),/현재 적용 여부 미확인/);
    assert.match(shareText(item),/찾지 못/);
  }
});
test("cache eligibility does not depend on Korean spaces",()=>{
  for(const s of ["신청기간","접수 일정","시험 기간","시험기간","연장 운영","발표 날짜","최신","마감","운영 시간","수정"]){
    assert.equal(canReuseFreshGuide(s),false,s);
    assert.equal(canReuseFreshGuide(s.replaceAll(" ","")),false,s);
  }
  assert.equal(canReuseFreshGuide("도서관 책 몇 권까지 빌릴 수 있어?"),true);
});
test("stored guide preserves original timestamp in both visible notes and copied answer",async t=>{
  const dir=await folder(t);
  const address="https://nsulib.nsu.ac.kr/local/html/service_info2";
  const guide={title:"대출규정",group:"이용안내",url:address};
  const cache=createGuideBodyCache(dir);
  await cache.ready;
  cache.remember(guide,{title:guide.title,url:address,notices:[],links:[],htmlVersion,
    passages:[{id:"g",title:guide.title,kind:"official",url:address,text:"도서관 대출 권수는 7권입니다."}]});
  await cache.save();
  let network=0;
  const guides=createCampusInfoSources({},{html:async()=>{network++;return null;}},dir);
  const app=mock([],guides);
  const item=await app.ask("저장된 자료만 보고 도서관 대출 권수 알려줘");
  assert.match(shareText(item),/7권/);
  assert.match(shareText(item),/질문 시각/);
  assert.match(shareText(item),/현재도 같은지는 확인하지 않았/);
  assert.match(presentNotes(item.result.notes).limits.join(" "),/저장한 내용/);
  assert.equal((await guides.freshGuide("도서관 대출 권수 알려줘",signal))?.url,address);
  assert.equal(await guides.freshGuide("최신 도서관 대출 권수 알려줘",signal),undefined);
  assert.equal(await guides.freshGuide("도서관 대출 권수와 연체료 알려줘",signal),undefined);
  const regular=await app.ask("도서관 대출 권수 알려줘");
  assert.match(shareText(regular),/7권/);
  assert.equal(regular.stats.reused,1);
  assert.equal(network,0);
  assert.ok(!app.calls.includes("search"));
});
test("a stored original must have an exact identity, current parser, complete listing and complete evidence",async t=>{
  const directory=await folder(t);
  const file=join(directory,"nsu-notices.json");
  const entry={id:9200,boardId:1,posted,modified:posted,title,attachments:0};
  const now=new Date().toISOString();
  const doc={entry,bodyRead:true,attachments:0,attachmentsRead:0,bundle:article()};
  const list={entries:[entry],boardId:1,total:1,missing:0,checkedAt:now,restricted:0,deleted:0,untitled:0,incomplete:false,pages:1};
  const data={listings:[list],details:{"1:9200":{document:doc,modified:posted,fetchedAt:now}}};
  for(const state of ["ok","missing","freshness","revision","partial","expired","future","wrongId"]){
    const copy=structuredClone(data);
    if(state==="revision")copy.listings[0].entries.push({...entry,id:9201,title:"정정 "+title});
    if(state==="partial")copy.listings[0].incomplete=true;
    if(state==="future")copy.details["1:9200"].fetchedAt=new Date(Date.now()+600000).toISOString();
    if(state==="expired")copy.listings[0].checkedAt=new Date(Date.now()-610000).toISOString();
    if(state==="wrongId")copy.details["1:9200"].document.entry.id=9800;
    await writeFile(file,JSON.stringify(copy));
    let calls=0;
    const cat=createCampusCatalog(directory,{},{
      list:async()=>{calls++;return {entries:[],total:0};},read:async()=>{throw Error("no remote document");}
    });
    const text=question+(state==="freshness"?" 최신":"");
    const run=investigation({stage:"",boards:0,pages:0,modelCalls:0,webCalls:0,elapsed:0});
    const result=await cat.search(text,signal,text,{boardIds:[1],accepts:()=>true,run,
      verifyCachedBody:async b=>state!=="missing"&&!missingSlots(groundedSlots(question,checked,b)).length});
    assert.equal(!!result.cacheOnly,state==="ok",state);
    assert.equal(calls===0,state==="ok",state);
    if(state==="ok"){
      const app=mock([],{},cat,true);
      const reply=await app.ask("저장된 자료만 보고 "+question);
      assert.match(shareText(reply),/가상홀/);
      assert.match(shareText(reply),/저장된 공지 본문/);
      assert.equal(calls,0);
    }
  }
});

test("a native attachment can close a missing field before the retry, preserving page and origin",async()=>{
  for(const mode of ["exact","ocr","other","year","unknownPage"]){
    const b=article(count);
    const docURL="https://www.nsu.ac.kr/api/file/get?file_id=4";
    const fileName=mode==="year"?"2025년 가상환경 세미나.pdf":"2026년 가상환경 세미나.pdf";
    b.passages.push({title,url:docURL,kind:"official",id:"f",page:mode==="unknownPage"?undefined:3,text:place,
      publisherUrl:mode==="other"?article(body,9300).url:b.url,fileName,extraction:mode==="ocr"?"ocr":undefined});
    const app=mock([b]);
    const out=await app.ask();
    if(mode==="exact"){
      assert.deepEqual(app.calls,["search"]);
      const ref=out.result.sections.flatMap(s=>s.evidence).find(e=>e.fileName);
      assert.equal(ref.page,3);
      assert.equal(ref.url,docURL);
      assert.equal(ref.publisherUrl,b.url);
      assert.equal(out.stats.completion.missing,0);
      assert.equal((await app.app.invoke("open",[docURL,3])).ok,true);
      assert.equal((await app.app.invoke("open",[docURL,4])).ok,false);
      assert.match(shareText(out),/3쪽/);
    }else{
      assert.equal(out.stats.completion.missing,1,mode);
      assert.doesNotMatch(shareText(out),/가상홀/);
    }
  }
});

test("legacy listing links retain only the matching topic, action and term; no claim comes from a title",async t=>{
  const directory=await folder(t);
  const entries=["2026-2학기 복학신청 안내","2026-2학기 복학생 기숙사 모집","2026-1학기 복학신청 안내"].map((title,i)=>
    ({title,boardId:2,id:4000+i,posted,modified:posted}));
  await writeFile(join(directory,"nsu-notices.json"),JSON.stringify({listings:[{boardId:2,entries}],details:{}}));
  const cat=createCampusCatalog(directory,{},{
    list:async()=>assert.fail("online list"),read:async()=>assert.fail("online read")
  });
  const app=mock([], {hasLink:async()=>false},cat,true);
  const saved=await app.ask("저장된 자료만 보고 2026학년도 2학기 복학 신청 기간 알려줘");
  assert.equal(saved.result.sections.length,0);
  assert.deepEqual(saved.result.sources.map(s=>s.label),[entries[0].title]);
  assert.match(shareText(saved),/제목만/);
  assert.equal((await app.app.invoke("open",[saved.result.sources[0].url])).ok,true);
  assert.deepEqual(app.calls,[]);
});

test("same document is rechecked before any additional lookup and final evidence is preserved",async()=>{
  const {recoverPartialPublication}=await import("../src/answer-completion.ts");
  const partial=groundedSlots(question,checked,article(count));
  const run=investigation({stage:"",boards:0,pages:0,modelCalls:0,webCalls:0,elapsed:0});
  const retried=await recoverPartialPublication({input:{kind:"text",text:question},result:partial,
    documents:[article()],catalog:{search:async()=>assert.fail("unnecessary lookup")},run,signal,remainingMs:10000});
  assert.equal(retried,false);
  assert.deepEqual(missingSlots(partial),[]);
  assert.equal(partial.sections.length,2);
});
