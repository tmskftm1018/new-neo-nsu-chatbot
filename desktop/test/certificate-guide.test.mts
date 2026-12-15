import { test } from "node:test";
import assert from "node:assert/strict";
import { certificateGuide } from "../src/certificate-guide.ts";
import { relatedGuide } from "../src/renderer/answer-copy.ts";
import { shareText } from "../src/renderer/share.ts";
import { createActions } from "../src/actions.ts";

const q = "재학증명서나 휴학증명서 어디서 뽑아";
const title = "학생 재학증명서, 졸업증명서 등 증명발급 안내";
const url = "https://www.nsu.ac.kr/?menu_id=187&board_content_id=123";
const now = "2026-12-15T10:00:00Z";
const text = "○:발급, ×:발급불가 종류 내용 국문 영문 재학증명서 ○ ○ 재적증명서(휴학증명서) 휴학사실에 대한 증명 ○ ○ 성적증명서 ○ ○ " +
  "2.증명발급 및 수수료 구분 인터넷 팩스민원 무인증명발급 장소 인터넷 주민센터 학생회관 2층, 본관 3층 방법 1.인터넷증명발급센터(테스트) 2.로그인";
const bundle = (body = text) => ({url,title,links:[],notices:[],passages:[
  { id:"",kind:"official" as const, title,url,text:body,postedAt:"2026-03-10" }
]});

test("location answer uses names, aliases and locations from the same table", () => {
  for (const question of [q, "휴학증명서 어디서 발급받나요?", "성적 증명서 발급 위치 알려줘"]) {
    const result = certificateGuide(question,[bundle()],now);
    assert.ok(result);
    assert.match(result.sections[0].text,/학생회관 2층, 본관 3층/);
    assert.match(result.sections[0].text,/인터넷증명발급센터\(테스트\)/);
    assert.ok(result.sections.flatMap(s=>s.evidence).every(e=>e.url===url && text.includes(e.quote)));
    if(question.includes("휴학"))assert.match(result.sections[1].text,/재적증명서\(휴학증명서\)/);
  }
});

test("avoid guesses about other fields, unavailable certificates, stale or changed tables", () => {
  for (const question of ["재학증명서 어디서 뽑아 수수료는?", "성적증명서 어디서 제출해", "졸업증명서 어디서 뽑아", "영문 재학증명서 어디서 뽑아"])
    assert.equal(certificateGuide(question,[bundle()],now),undefined);
  for (const body of [text.replace("○ ○","× ×"), text.replace("인터넷 팩스민원","팩스민원 인터넷"), text+" 발급 중단", text.replace("휴학증명서","다른이름")])
    assert.equal(certificateGuide(q,[bundle(body)],now),undefined);
  assert.equal(certificateGuide(q,[bundle(),bundle()],now),undefined);
  assert.equal(certificateGuide(q,[bundle()],"2030-01-01"),undefined);
});

test("a matching title can offer navigation only when an answer was rejected", () => {
  const result = {kind:"campus-info" as const, title:"학교 정보 확인", question:q, checkedAt:now, format:"overview" as const,
    sections:[],notes:["공식 자료에서 인용으로 확인된 답변을 만들지 못했어요."],sources:[{url,label:title}]};
  assert.equal(relatedGuide(result)?.url,url);
  assert.match(shareText({id:"test",result}),/관련 학교 안내/);
  assert.equal(relatedGuide({...result,question:"기숙사 입주 안내"}),undefined);
  assert.equal(relatedGuide({...result,question:"2027학년도 재학증명서 발급"}),undefined);
  assert.equal(relatedGuide({...result,sources:[{url:"https://nsu.ac.kr.example.org/",label:title}]}),undefined);
  assert.equal(relatedGuide({...result,question:"도서관 이용시간",sources:[{url,label:"도서관 이용시간 안내"}]})?.url,url);
  assert.equal(result.sections.length,0);
});

test("app uses no model or web provider for a complete school table and permits the original link",async()=>{
  const postedAt = new Date(Date.now()-86400000).toISOString();
  const b = bundle();
  b.passages[0].postedAt = postedAt;
  let calls=0;
  const fail=async()=>{calls++;throw Error("unexpected provider")};
  const actions=createActions({connection:()=>({gemini:true,tavily:true}),credentials:fail,history:()=>[],addHistory:async()=>{}},
    undefined,()=>({ask:fail,search:fail}),{
      catalog:{async latest(){return null},async search(){return {bundles:[b],recentPosts:[{title,url,bodyRead:true}],note:""}}},
      guides:{hasLink:async()=>false,async search(){return {bundles:[],departments:[],missed:0}}}
    });
  const r=await actions.invoke("notice",[{kind:"text",text:q}]);
  assert.ok(r.ok);
  assert.equal(r.value.stats.completion.state,"verified");
  assert.equal(calls,0);
  assert.equal((await actions.invoke("open",[url])).value,url);
});
