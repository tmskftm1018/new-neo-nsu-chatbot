import { test } from "node:test";
import assert from "node:assert/strict";
import { officialBody, checkRef, selectContext } from "../src/documents.ts";
import { uniqueChunks } from "../src/context-chunks.ts";
import { certificateGuide } from "../src/certificate-guide.ts";
import { cellAt } from "../src/html-tables.ts";
import { reviewText } from "../src/answer-review.ts";

const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=12";
const page = (s: string) => officialBody(s, "학교 안내", url);
const tr = (...cells: string[]) => "<tr><td>" + cells.join("</td><td>") + "</td></tr>";
const table = (...rows: string[]) => "<table>" + rows.join("") + "</table>";
const cite = (passageId: string, quote: string) => ({passageId,quote,translation:""});

test("a neighbouring price cannot verify a different named column", () => {
  const b = page(table(tr("구분","재학생","졸업생"),tr("이용료","1000원","3000원")));
  const ctx = selectContext([b],[],"재학생 이용료",5,"");
  const [p] = ctx.data.passages;
  const proof = checkRef(cite(p.id,p.text),ctx.passages)!;
  assert.ok(reviewText("재학생","이용료 1000원",[proof]));
  assert.equal(reviewText("재학생","이용료 3000원",[proof]),undefined);
});

test("CMS header cells and blank fields survive search without flat duplicate passages", () => {
  const b = page("<p>장학금 안내</p>" + table(tr("구분","접수","마감"),tr("학부생","","17시"),tr("대학원생","10시","19시")) + "<p>토요일 제외</p>");
  const c = selectContext([b],[],"학부생 마감",10,"");
  const rows = c.data.passages;
  assert.equal(rows.length,4);
  const row = rows.find(p => p.text === "학부생 17시")!;
  assert.deepEqual(row.tableRow?.cells,["학부생","","17시"]);
  assert.deepEqual(row.tableRow?.columns,["구분","접수","마감"]);
  assert.ok(rows.some(p=>p.text==="토요일 제외"));
  assert.equal(checkRef(cite(row.id,"학부생 19시"),c.passages),undefined);
  assert.equal(checkRef(cite(row.id,"마감 17시"),c.passages),undefined);
  assert.equal(checkRef(cite(row.id,row.text),c.passages)?.tableRow?.row,2);
  assert.equal(checkRef(cite("a","17시 대학원생"),new Map([["a",b.passages[0]]])),undefined);
});

test("multi-level column headings, merged data and row groups retain physical origins", () => {
  const b = page(`<table><caption>전형 일정</caption>
    <thead><tr><th rowspan="2">전형</th><th colspan="2">원서 접수</th></tr>
    <tr><th>시작</th><th>종료</th></tr></thead>
    <tbody><tr><td rowspan="0">수시</td><td>월요일</td><td>화요일</td></tr>
    <tr><td colspan="2">수요일</td></tr></tbody>
    <tbody>${tr("정시","금요일","토요일")}</tbody></table>`);
  const ctx = selectContext([b],[],"수시 원서 접수",10,"");
  const p = ctx.data.passages.find(r=>r.text==="수요일")!;
  assert.deepEqual(p.tableRow?.columns,["전형","원서 접수 / 시작","원서 접수 / 종료"]);
  assert.deepEqual(p.tableRow?.cells,[null,"수요일",null]);
  assert.deepEqual(p.tableRow?.merged,[
    {column:1,fromRow:3,fromColumn:1,value:"수시"},
    {column:3,fromRow:4,fromColumn:2,value:"수요일"}]);
  assert.equal(p.tableRow?.caption,"전형 일정");
  assert.equal(checkRef(cite(p.id,"수시 수요일"),ctx.passages),undefined);
  assert.equal(checkRef(cite(p.id,"수요일"),ctx.passages)?.quote,"수요일");
  assert.equal(ctx.data.passages.find(r=>r.text.startsWith("정시"))?.tableRow?.merged,undefined);
});

test("identical values in separate tables keep distinct headings and coordinates", () => {
  const b = page(table(tr("구분","대출 한도"),tr("학부생","10권")) + table(tr("구분","신청 한도"),tr("학부생","10권")));
  const chunks = uniqueChunks(JSON.parse(JSON.stringify(b.passages)));
  assert.deepEqual(chunks.map(p=>p.tableRow?.table),[1,2]);
  assert.deepEqual(chunks.map(p=>p.tableHeader),["구분 | 대출 한도","구분 | 신청 한도"]);
});

test("long tables split only between rows, including rows exceeding the usual chunk size", () => {
  const data = Array.from({length:68},(_,i)=>tr("프로그램"+i,"신청 방법 안내 ".repeat(i===14?80:6)+i));
  const b = page(table(tr("항목","상세 내용"),...data));
  const chunks = uniqueChunks(b.passages);
  assert.ok(b.passages.length>2);
  assert.equal(chunks.length,data.length);
  for(const [i,p] of chunks.entries()){
    assert.equal(p.tableRow?.row,i+2);
    assert.equal(p.tableRow?.cells[0],"프로그램"+i);
    assert.equal(p.tableHeader,"항목 | 상세 내용");
    assert.ok(p.text.endsWith(" "+i));
    assert.ok(b.passages.some(r=>r.text.includes(p.text)));
  }
});

test("no inferred first-row header for ordinary data, malformed spans keep plain text", () => {
  const body = table(tr("도서관","오전 9시"),tr("식당","오전 8시"));
  const b = page(body);
  assert.deepEqual(uniqueChunks(b.passages)[0].tableRow?.columns,["1열","2열"]);
  const broken = page(body.replace("<td>",'<td colspan="1000000000">'));
  assert.ok(!broken.passages[0].tableRows);
  assert.match(broken.passages[0].text,/도서관/);
  const nested=page("<table><tr><td>"+body+"</td></tr></table>");
  assert.equal(uniqueChunks(nested.passages).length,2);
});

test("certificate locations use column labels even if the site reorders its columns", () => {
  const html = "○:발급, ×:발급불가" + table(tr("종류","내용","영문","국문"),tr("재학증명서","","×","○")) +
    table(tr("구분","무인증명발급","인터넷","팩스민원"),tr("장소","미래관 3층","인터넷","주민센터"),
      tr("방법","기기","인터넷증명발급센터(테스트)","방문"));
  const b = officialBody(html,"학생 증명발급 안내",url);
  b.passages[0].postedAt="2026-10-01";
  const result=certificateGuide("재학증명서 어디서 뽑아",[b],"2026-12-15");
  assert.equal(cellAt(b.passages[0].tableRows![3],"무인증명발급"),"미래관 3층");
  assert.match(result!.sections[0].text,/무인증명발급기 · 미래관 3층/);
  assert.ok(result!.sections.flatMap(s=>s.evidence).every(e=>e.tableRow));
});
