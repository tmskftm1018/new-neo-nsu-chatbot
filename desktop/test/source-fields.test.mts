import { fixtureEmail } from "./synthetic-contact.mts";
import assert from "node:assert/strict";
import test from "node:test";
import {completeSchoolAnswer} from "../src/answer-completion.ts";
import {investigation} from "../src/investigation.ts";
import {extractEventFacts,readEventFacts} from "../src/event-facts.ts";
import {noticeScopeGuard} from "../src/notice-scope.ts";
import {planQuestion} from "../src/question-plan.ts";
import {sourceLines,sourceFields} from "../src/source-fields.ts";

const now="2026-11-08T08:30:00Z";
const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=12030";
const title="2026년 하반기 창작지원단 모집";
function doc(text,name=title){
  return {title:name,url,links:[],notices:[],passages:[{id:"x",kind:"official",url,title:name,text,postedAt:"2026-09-17"}]};
}
test("income and continuous residence must retain all limits from the right period",()=>{
  const q="2026년 하반기 창작지원단 얼마나 거주해야 하고 소득 몇 구간까지야?";
  const b=doc("지원조건 ○ 주민등록 후 18개월 이상 계속 거주 ○ 소득 4구간 이하만 가능");
  const other=doc("지원조건 ○ 주민등록 후 3년 이상 계속 거주 ○ 소득 6구간 이하",title.replace("하반기","상반기"));
  assert.ok(!planQuestion(q).fields.includes("금액"));
  const r=extractEventFacts(q,now,[b,other]);
  assert.deepEqual(r.sections.map(s=>s.text),["주민등록 후 18개월 이상 계속 거주","소득 4구간 이하만 가능"]);
  for(const s of r.sections)assert.ok(b.passages[0].text.includes(s.evidence[0].quote));
  assert.equal(extractEventFacts(q,now,[other]),undefined);
});
test("conflicting values with one label stay unresolved while independent facts survive",()=>{
  const b=doc("대상: 전체 학부 재학생 ○ 소요 시간: 약 12분 ○ 소요 시간: 약 9분");
  const r=extractEventFacts("2026년 창작지원단 누가 참여하고 몇 분 걸려?",now,[b]);
  assert.deepEqual(r.sections.map(s=>s.heading),["대상"]);
  assert.match(r.notes.join(" "),/소요 시간/);
});
test("session identity must survive a missing year and a shared title",()=>{
  const q="창작지원단 8기는 몇 팀을 모집하고 총 몇 회야?";
  const b=doc("창작지원단 8기 모집 ○ 대상: 총 12팀 ○ 활동: 총 4회");
  const g=noticeScopeGuard(q);
  const old=doc("창작지원단 7기 모집 ○ 대상: 총 4팀 ○ 활동: 총 8회");
  assert.equal(g.validBundle(old),false);
  assert.equal(g.otherCohort(title,"7기와 8기 모집"),false);
  assert.equal(g.validBundle(doc("8기와 7기 비교")),false);
  assert.equal(g.validBundle(doc("기수 확인 불가")),false);
  assert.deepEqual(extractEventFacts(q,now,[b,old]).sections.map(s=>s.text).sort(),["대상: 총 12팀","활동: 총 4회"].sort());
});
test("an extracurricular title is not a comparison and session numbers constrain the full source",()=>{
  const guard=noticeScopeGuard("2026년 비교과 워크숍 4회차는?");
  assert.equal(guard.year,"2026");
  assert.equal(guard.validTitle("2026년 워크숍 14회차"),false);
  assert.equal(guard.validTitle("2025년 비교과 워크숍 4회차"),false);
  assert.equal(guard.validQuote("4회차는 3시, 5회차는 1시"),false);
  assert.equal(noticeScopeGuard("2025년과 2026년 비교").year,undefined);
  assert.equal(noticeScopeGuard("2026년 3월 4일 중단 시작 시각").validQuote("일시 : 2026.3.4 10:30 ~ 2026.3.5 11:00"),true);
  assert.equal(noticeScopeGuard("2026년 3월 4일 중단 시작 시각").validQuote("일시 : 2026.3.4 10:30, 2026.3.5 11:00"),false);
});
test("separate application windows from covered periods without cutting dates",()=>{
  const s="1. 지원범위 : 2026. 2. 1. ~ 3. 2. 발생액 2. 신청 기간 : 2026. 4. 2. ~ 5. 1. 15:00";
  const fields=sourceFields("지원 대상 기간이랑 신청 마감 일시");
  assert.deepEqual(fields.map(f=>sourceLines(s).filter(f.test).length),[1,1]);
  assert.equal(fields[1].test("신청기간 : 4월 1일 ~ 4월 2일"),false);
});
test("a year alone cannot qualify a notice as an event",async()=>{
  const input={kind:"text",text:"2027학년도 창작지원단 참여 기간과 참여 방법",seen:"unknown"};
  let searched=false;
  await readEventFacts({async search(q,s,t,options){
    searched=true;
    assert.equal(options.accepts({title:"2027학년도 등록안내",posted:"2026-10-30"}),false);
    assert.ok(options.discoveryScore({title:"2027학년도 창작지원단 참여 안내",posted:"2026-09-30"})>0);
    return {bundles:[]};
  }},input,new AbortController().signal,now);
  assert.ok(searched);
});
test("the audit can select an original row without regenerating its digits",async()=>{
  for(const mode of ["valid","forged","wrong","unknown","ocr","private","duplicate"]){
    const q="2026년 하반기 창작지원단 장소와 참가비 알려줘";
    const fee="참가비 : 18,500원 (재료비 포함)";
    const b=doc("장소 : 미래관 301호 ○ "+fee+" ○ 연락처 : " + fixtureEmail+(mode==="duplicate"?" ○ "+fee:""));
    if(mode==="ocr")b.passages[0].extraction="ocr";
    if(mode==="private")b.passages[0].kind="user";
    const r={kind:"campus-info",title,format:"list",checkedAt:now,notes:[],sources:[{label:title,url}],
       sections:[{heading:"장소",text:"미래관 301호",evidence:[{title,url,kind:"official",quote:"장소 : 미래관 301호"}]}]};
    let seen="";
    await completeSchoolAnswer({input:{text:q,kind:"text"},result:r,documents:[b],signal:new AbortController().signal,
      remainingMs:60000,run:investigation({}),catalog:{},providers:{async ask(prompt,schema){
        seen=prompt;
        const id=prompt.match(/\[(r\d+)\]참가비/)?.[1]??"r99";
        return schema.parse({missing:[{part:"참가비",passageId:mode==="wrong"?"r1":mode==="unknown"?"r100":id,quote:mode==="forged"?"참가비 : 1원":""}]});
      }}});
    assert.ok(!seen.includes(fixtureEmail));
    assert.equal(r.sections.length,mode==="valid"?2:1,mode);
    if(mode==="valid")assert.equal(r.sections[1].evidence[0].quote,fee);
  }
});
test("a paraphrased gap must not contradict an already verified section",async()=>{
  const q="2026년 창작지원단 지원 대상 기간과 참여 방법";
  const b=doc("지원범위 : 2026. 4. 1. ~ 5. 30. ○ 참여 방법 : 온라인 신청");
  const result=extractEventFacts(q,now,[b]);
  assert.equal(result.sections.length,2);
  const run=investigation({});
  let searches=0;
  await completeSchoolAnswer({input:{text:q,kind:"text"},result,documents:[b],signal:new AbortController().signal,
    remainingMs:60000,run,catalog:{search:async()=>{searches++;return {bundles:[]};}},
    providers:{async ask(prompt,schema){
      return schema.parse({topic:"창작지원단",missing:[{part:"지원 대상 기간"}]});
    }}});
  assert.equal(searches,0);
  assert.equal(run.stats.completion.missing,0);
  assert.equal(run.stats.completion.state,"done");
  assert.doesNotMatch(result.notes.join(" "),/확인하지 못/);
});
test("question endings update one unresolved claim without overwriting another deadline",async()=>{
  const quote="서류 제출 마감은 10월 20일 오후 5시까지입니다.";
  const q="2026년 창작지원단 서류 제출 마감은 언제였고 납부 마감은 언제야?";
  const result={kind:"notice",title,checkedAt:now,notes:["공식 원문으로 확인하지 못한 항목이 있어요. 서류 제출 마감 · 납부 마감"],
    items:["서류 제출 마감","납부 마감"].map(label=>({label,status:"unknown",evidence:[]}))};
  await completeSchoolAnswer({input:{text:q,kind:"text"},result,documents:[doc(quote)],signal:new AbortController().signal,
    remainingMs:60000,run:investigation({}),catalog:{},providers:{async ask(prompt,schema){
      return schema.parse({topic:"창작지원단",missing:[{part:"서류 제출 마감은 언제였고",passageId:"p1",quote}]});
    }}});
  assert.deepEqual(result.items.map(s=>s.status),["supported","unknown"]);
  assert.equal(result.items[0].reason,quote);
  assert.deepEqual(result.notes,["공식 원문으로 확인하지 못한 항목이 있어요. 납부 마감"]);
});
test("a cited interval covers its start time, not a request for a separate deadline",async()=>{
  const q="2026년 창작지원단 행사 몇 시에 시작했고 장소는 어디야?";
  const b=doc("일시 : 2026.10.1 10:00 ~ 2026.10.2 13:00 ○ 장소: 본관 302호");
  const result=extractEventFacts(q,now,[b]);
  const run=investigation({});
  await completeSchoolAnswer({input:{text:q,kind:"text"},result,documents:[b],signal:new AbortController().signal,
    remainingMs:60000,run,catalog:{},providers:{async ask(prompt,schema){
      return schema.parse({topic:"창작지원단",missing:[{part:"몇 시에 시작했"}]});
    }}});
  assert.equal(run.stats.completion.state,"done");
  assert.equal(run.stats.completion.missing,0);
});
