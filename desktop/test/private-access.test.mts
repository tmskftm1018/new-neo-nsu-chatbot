import assert from "node:assert/strict";
import test from "node:test";
import { privateCampusRecordAnswer as check } from "../src/campus-info.ts";

test("개인 조회는 공개 검색 전에 차단하고 일반 절차 질문은 통과시킨다", () => {
 const lookup=(text:string)=>check({kind:"text",text,seen:"unknown"});
 for(const q of ["내 남서울대 2026학년도 2학기 성적표에서 전공 평점이 몇 점인지 확인해줘.",
   "내 남서울대 도서관 계정의 대출조회에서 지금 반납 안 한 책이 몇 권인지 확인해줘.",
   "남서울대 2027학년도 1학기 엘림생활관에 내가 최종 합격했는지 챗봇에서 확인해줘.",
   "남서울대 2027학년도 1학기 내 복학 신청이 승인됐어? 내 포털에서 처리 상태 확인해줘."]){
   const result=lookup(q);
   assert.match(result?.notes[0]??"",/확인할 수 없/);
   assert.equal(result?.sections.length,0);
   assert.ok(result?.sources[0]?.url.startsWith("https://"));
 }
 assert.equal(lookup("내 복학 신청 승인 여부는 어디서 확인해?"),undefined);
 assert.equal(lookup("복학 신청 처리 상태 확인 방법은?"),undefined);
});
