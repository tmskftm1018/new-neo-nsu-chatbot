import test from "node:test";
import assert from "node:assert/strict";
import {createRowMemo,verifiedBody,selectArticleRows} from "../src/article-rows.ts";
import {readNsuNotice,nsuBoards,boardUrl} from "../src/nsu-source.ts";
import {readHtmlNotice,htmlBoards} from "../src/campus-html-boards.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createActions} from "../src/actions.ts";
import {investigation} from "../src/investigation.ts";
const title="2026년 미디어캠프 모집";
const q="2026년 미디어캠프 신청 기간과 모집 인원 알려줘";
const now="2026-10-10T01:00:00Z", signal=new AbortController().signal;
const date="2026-09-10 10:00:00";
const body="신청 기간: 9월 11일 ~ 9월 17일\n모집 인원: 총 24명";
const board=nsuBoards.find(b=>b.id===1);
const url=boardUrl(board,230);
const entry={id:230,boardId:1,posted:date,modified:date,title,pinned:false,attachments:1};
test("a date taken from a different action does not satisfy a deadline",async()=>{
  const question="2026년 미디어캠프 신청 마감일과 서류 제출 마감일이 언제야?";
  const article=doc("신청 기간: 9월 11일 ~ 9월 17일\n서류 제출 기한: 9월 20일");
  const check=(a,b)=>selectArticleRows(question,now,article,{async ask(){return {sameTopic:true,complete:true,
    answers:[{part:"신청 마감일",rows:[a]},{part:"서류 제출 마감일",rows:[b]}]};}},signal);
  assert.ok(await check(1,2));
  assert.equal(await check(2,1),undefined);
  assert.equal(await check(1,1),undefined);
});
test("the clock at one end of a period does not verify both times",async()=>{
  const question="2026년 미디어캠프 접수 시작과 마감 날짜와 시간 알려줘";
  const a=doc("접수기간: 9월 11일 ~ 9월 17일 18:00");
  assert.equal(await selectArticleRows(question,now,a,{async ask(){return {sameTopic:true,complete:true,
    answers:[{part:"접수 시작",rows:[1]},{part:"마감 날짜와 시간",rows:[1]}]};}},signal),undefined);
});
function doc(text=body){
  return {url,title,passages:[{title,url,text,kind:"official",postedAt:date}],links:[],notices:[]};
}
function stub(t,name="안내.pdf"){
  return t.mock.method(globalThis,"fetch",async u=>{
    assert.match(u,/api\/board\/getBoardContent$/);
    return Response.json({code:10000,body:{id:230,board_id:1,title,registered_date:date,last_modified_date:date,
      is_always_on_top:0,is_private:0,is_available:1,is_deleted:0,attachment_count:1,
      body:body.split("\n").map(s=>"<p>"+s+"</p>").join(""),attachment_list:[{original_filename:name,url:"board/a.pdf"}]}});
  });
}
test("body-only optimization requires full question and unambiguous, scoped values",async()=>{
  const a=await verifiedBody(q,now,doc(),signal);
  assert.equal(a?.sections.length,2);
  for(const suffix of [" 그리고 준비물은?"," 첨부파일 내용도"," 서류 제출 기한도"," 참가비도"," 미성년자 동의서도"])
    assert.equal(await verifiedBody(q+suffix,now,doc(),signal),undefined,suffix);
  for(const s of ["신청 기간: 9월 11일 ~ 9월 17일",body+"\n모집 인원: 32명",body+"\n기간 연장",body+"\n다만, 일부 학과 제외"])
    assert.equal(await verifiedBody(q,now,doc(s),signal),undefined,s);
});
test("body meets both fields before downloading, independent full reads still load files",async t=>{
  const mock=stub(t);
  let files=0;
  const reader={async read(){files++;return null;}};
  const catalog=createCampusCatalog(undefined,reader,{async list(){return {entries:[entry]};},read:readNsuNotice});
  const actions=createActions({connection:()=>({gemini:true,model:"mock"}),history:()=>[],addHistory:async()=>{},
    credentials:async()=>{throw Error("no provider needed");}},undefined,undefined,{catalog,guides:{hasLink:async()=>false}});
  const r=await actions.invoke("notice",[{kind:"text",text:q}]);
  assert.ok(r.ok);
  assert.equal(r.value.stats.filesSkipped,1);
  assert.equal(r.value.stats.modelCalls,0);
  assert.equal(files,0);
  assert.equal(r.value.result.sections.length,2);
  assert.ok((await actions.invoke("open",[url])).ok);
  await catalog.search(q,signal,q,{boardIds:[1]});
  assert.equal(files,1);
  assert.equal(mock.mock.callCount(),2);
});
test("an amendment file must still be opened",async t=>{
  stub(t,"변경 안내.pdf");
  let files=0;
  const d=await readNsuNotice(board,230,{acceptsBody:async()=>true,read:async()=>{files++;return null;}},signal,entry);
  assert.ok(!d.bodyOnly);
  assert.equal(files,1);
});
test("HTML notices defer only when the body check passes",async()=>{
  const html='<div class="bl_boardView"><h2 class="bl_boardView_subject">행사 안내</h2><div class="bl_boardView_infos"><a href="https://www.namseoul.net/file/download.do?sfn=event.pdf&ofn=event.pdf">자료</a></div><div class="board-view__cont"><p>공식 행사 일시는 10월 5일입니다.</p></div></div>';
  const site=htmlBoards.find(b=>b.format==="admission");
  for(const accept of [true,false]){
    let files=0;
    const d=await readHtmlNotice(site,831,{acceptsBody:async()=>accept,async read(){files++;return null;}},
      signal,undefined,async url=>({url,html}));
    assert.equal(files,accept?0:1);
    assert.equal(!!d.bodyOnly,accept);
  }
});
test("only verified IDs are reused, any change to model, source or question invalidates them",async()=>{
  const memo=createRowMemo(),run=investigation({});
  let calls=0;
  const provider={async ask(){calls++;return {sameTopic:true,complete:true,answers:[
    {part:"신청 기간",rows:[1]},{part:"모집 인원",rows:[2]}]};}};
  const call=(text,query=q,model="a")=>selectArticleRows(query,now,doc(text),provider,signal,{memo,run,model});
  assert.ok(await call(body));
  assert.ok(await call(body));
  assert.equal(calls,1);
  assert.equal(run.stats.reusedAI,1);
  assert.match((await call(body.replace("24명","33명"))).sections[1].text,/33명/);
  await call(body,q,"b");
  await call(body,q+" 다시");
  memo.clear();
  await call(body);
  assert.equal(calls,5);
  await assert.rejects(selectArticleRows(q,now,doc(),provider,AbortSignal.abort(),{memo,run,model:"a"}));
});
test("long article retrieval preserves the exact selected sentences",async()=>{
  const article=doc();
  for(let i=0;i<85;i++)article.passages.unshift({...article.passages[0],text:"행사 준비 과정 기록 "+i});
  const run=investigation({},async()=>new Map());
  const result=await selectArticleRows(q,now,article,{async ask(prompt){
    const {rows}=JSON.parse(prompt.split("\n").at(-1));
    return {sameTopic:true,complete:true,answers:["신청 기간","모집 인원"].map(part=>({part,rows:[rows.find(([,s])=>s.startsWith(part))[0]]}))};
  }},signal,{run});
  assert.equal(result.sections.length,2);
  assert.ok(run.stats.passages<=32);
  assert.ok(result.sections.every(s=>body.includes(s.evidence[0].quote)));
});
