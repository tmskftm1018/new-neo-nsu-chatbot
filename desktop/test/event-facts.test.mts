import { fixturePhone } from "./synthetic-contact.mts";
import test from "node:test";
import assert from "node:assert/strict";
import {readEventFacts} from "../src/event-facts.ts";
import {noticeScopeGuard} from "../src/notice-scope.ts";
import {checkedRefs} from "../src/answer-review.ts";

const title="2026년 2학기 전시해설 워크숍 안내";
const url="https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=12345";
const q="2026년 2학기 전시해설 워크숍은 총 몇 회고 몇 명이 참여해?";
function bundle(text,t=title,patch={}){
  return {title:t,url,links:[],notices:[],passages:[{id:"p1",url,title:t,kind:"official",postedAt:"2026-09-07",text,...patch}]};
}
const run=(text,question=q,t=title,patch={},extra={})=>readEventFacts({
  search:async()=>({bundles:[bundle(text,t,patch)],...extra})
},{kind:"text",seen:"unknown",text:question},new AbortController().signal,"2026-12-12T11:00:00+09:00");
test("unfamiliar program retains units and verifies each individual quote",async()=>{
  const s="진행 계획은 총 7회입니다. ○ 모집 정원은 31명입니다.";
  const result=await run(s);
  assert.equal(result?.sections.length,2);
  for(const section of result.sections){
    assert.ok(s.includes(section.text));
    assert.equal(section.text,section.evidence[0].quote);
    assert.equal(section.evidence[0].url,url);
  }
});
test("provide the confirmed value when the second value conflicts",async()=>{
  const result=await run("총 5회 운영합니다. ○ 정원 18명 ○ 정원 30명");
  assert.equal(result?.sections.length,1);
  assert.match(result.sections[0].text,/5회/);
  assert.match(result.notes.join(" "),/인원/);
});
test("refuse future, untrusted, unreviewed, or conflicting notice candidates",async()=>{
  const body="총 5회 운영합니다. ○ 정원 25명";
  for(const p of [{postedAt:"2027-11-09"},{kind:"user"},{extraction:"ocr"},{fileName:"old.pdf"},{title:"다른 행사"},{publisherUrl:"https://example.org"}])
    assert.equal(await run(body,q,title,p),undefined);
  for(const t of ["2025년 2학기 전시해설 워크숍","2026년 1학기 전시해설 워크숍",title+" (변경)",title+" 선발결과 명단"])
    assert.equal(await run(body,q,t),undefined);
  assert.equal(await run(body,q,title,{},{more:true}),undefined);
  assert.equal(await run(body,q,title,{},{bundles:[bundle(body),bundle(body.replace("25","32"))]}),undefined);
  assert.equal(await run("담당자 " + fixturePhone(" ") + " 정원 15명"),undefined);
});
test("reject wrong short year, exact day and session even on an official site",()=>{
  const rule=noticeScopeGuard("2026년 9월 7일 전시해설 3차 공지 내용");
  for(const t of ["25.9.7(월) 안내","26.9.6 공지","2026.09.07. 2차 공지","2026-09-07 13차"])assert.equal(rule.validTitle(t),false);
  assert.ok(rule.validBundle(bundle("내용","전시해설 3차 (26.9.7)")));
  assert.ok(!rule.validBundle(bundle("일시 2025-09-07","전시해설 3차")));
  assert.ok(!rule.validBundle(bundle("일시 2026-09-07","전시해설")));
  assert.ok(rule.validQuote("3차 09시부터"));
  assert.ok(!rule.validQuote("2차 10시부터"));
  assert.ok(!rule.validQuote("2차 10시, 3차 09시"));
  assert.ok(!noticeScopeGuard("2027년 1학기 안내").validTitle("26-1학기 신청"));
});
test("a verbatim quote for the wrong round cannot authorize an answer",()=>{
  const quote="4차 교육 기간은 10월 1일부터 5일까지입니다.";
  const passage=bundle(quote,"2026년 전시해설 워크숍").passages[0];
  const refs=[{passageId:"p1",quote}];
  assert.equal(checkedRefs(refs,new Map([["p1",passage]]),"2026년 전시해설 워크숍 4차 기간").length,1);
  assert.equal(checkedRefs(refs,new Map([["p1",passage]]),"2026년 전시해설 워크숍 3차 기간").length,0);
});
test("choose the requested audience and session only",async()=>{
  const result=await run("대학생 수업 일시 9월 1일 10:30 ○ 대학원생 수업 일시 9월 9일 14:30",
    "2026년 2학기 전시해설 워크숍 대학원생 수업 몇 시?");
  assert.match(result?.sections[0].text,/14:30/);
  const wrong=await run("1회차 일시 9월 1일 10:30 ○ 3회차 일시 9월 9일 14:30",
    "2026년 2학기 전시해설 워크숍 2회차 일시 알려줘");
  assert.equal(wrong,undefined);
});
