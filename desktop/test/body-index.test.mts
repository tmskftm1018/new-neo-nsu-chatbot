import { fixtureEmail, fixturePhone } from "./synthetic-contact.mts";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extendBodyIndex, readBodyIndex, summarizeBody } from "../src/body-index.ts";
import { parsePublicBodies } from "../src/nsu-source.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { bodyKeys, bodyMatcher, imageKeys } from "../src/retrieval.ts";
import { officialBody, shouldReadPoster } from "../src/documents.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { runCampusInfo } from "../src/campus-info.ts";

const signal = new AbortController().signal;
const entry = { id: 9, boardId: 2, posted: "2026-12-01", modified:"2026-12-02", title: "학습지원 행사", pinned:false, number:1 };
const listing = { boardId: 2, total:1, entries:[entry], pages:1, checkedAt:entry.modified, missing:0, incomplete:false };
const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=9";
async function temp(t:TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "neo-body-"));
  t.after(() => rm(dir, { recursive:true, force:true }));
  return dir;
}

test("bulk requests retain only available, readable public entries on the requested board", () => {
  const pub = { id:9, board_id:2, registered_date:"d", last_modified_date:"m", is_always_on_top:0, title:"행사",
    is_private:0, is_readable:1, is_deleted:0, is_available:1, body:"허용" };
  const list = [pub,...[{is_readable:0},{is_readable:undefined},{is_deleted:1},{is_private:1},{is_available:0},{board_id:3}]
    .map(fields => ({...pub, body:"제외", ...fields}))];
  assert.deepEqual(parsePublicBodies({total_count:list.length,list},2).map(r=>r.html), ["허용"]);
  const hint = summarizeBody("<style>제외</style><p>학습 도우미</p><div hidden>비공개</div><img src='file' alt='포스터'><p>" + fixtureEmail + " " + fixturePhone("-") + "</p>");
  assert.ok(hint.image);
  assert.match(hint.text,/도우미/);
  assert.match(hint.text,/포스터/);
  assert.doesNotMatch(hint.text,/제외|비공개|sample|example|invalid|\d/);
});

test("index resumes missed pages, skips stale titles and prunes changed or removed entries",async t=>{
  const dir = await temp(t);
  const pinned = {...entry,id:11,pinned:true,number:undefined};
  const listings = [{...listing,total:101,entries:[entry,pinned]}];
  const calls:number[]=[];
  const fetchPage = async (_:unknown,page:number) => {
    calls.push(page);
    return [{entry: pinned,html:"<img src='a'>"}, {entry:page===1 ? {...entry,title:"예전 글"} : entry,html:"도서 대출"}];
  };
  const first = await extendBodyIndex(dir,listings,signal,1,fetchPage);
  assert.equal(first.pendingPages,1);
  assert.deepEqual(Object.keys(first.rows),["2:11"]);
  assert.equal(first.rows["2:11"].text,"");
  const retry = await extendBodyIndex(dir,listings,signal,2,async()=>{throw Error("offline")});
  assert.equal(retry.failed,1);
  assert.ok(retry.rows["2:11"].image);
  await extendBodyIndex(dir,listings,signal,2,fetchPage);
  await extendBodyIndex(dir,listings,signal,2,fetchPage);
  assert.deepEqual(calls,[1,2]);
  assert.equal((await readBodyIndex(dir))["2:9"].text,"도서 대출");
  await assert.rejects(extendBodyIndex(dir,listings,AbortSignal.abort(),2,fetchPage));
  await extendBodyIndex(dir,[{...listing,entries:[{...entry,modified:"changed"}]}],signal,2,fetchPage);
  assert.deepEqual(await readBodyIndex(dir),{});
});

test("previously unseen topics handle Korean spacing, particles and general filler words",()=>{
  const corpus = new Map([["1","점자 프린터 대여 학생"],["2","장비 신청 문의 대여"]]);
  assert.deepEqual([...bodyMatcher("점자프린터를 어디서 대여 신청해?",corpus).hits],["1"]);
  assert.equal(bodyMatcher("신청 방법과 문의",corpus).hits.size,0);
  assert.equal(bodyMatcher("가상키워드 대여",corpus).hits.size,0);
});

test("an indexed hit must survive opening the original and checking scope",async t=>{
  const dir = await temp(t);
  await extendBodyIndex(dir,[listing],signal,1,async()=>[{entry,html:"점자 프린터 대여"}]);
  let reads = 0;
  async function search(text:string, accepts=true) {
    await writeFile(join(dir,"nsu-notices.json"), JSON.stringify({listings:[listing],details:{}}));
    const catalog = createCampusCatalog(dir,sampleDependencies().reader,{
      list:async()=>({total:0,entries:[],rejected:0}),
      read:async()=>{
        reads++;
        return {entry,bundle:officialBody(text,entry.title,url),bodyRead:true,imagesRead:0,attachments:0,attachmentsRead:0,retryAttachments:false};
      },
    });
    return catalog.search("점자프린터를 알려줘",signal,undefined,{boardIds:[2],accepts:(_,hit)=>accepts && !!hit});
  }
  assert.equal((await search("점자 프린터 대여")).bundles.length,1);
  assert.equal((await search("삭제된 내용")).bundles.length,0);
  assert.equal((await search("점자 프린터 대여",false)).bundles.length,0);
  assert.equal(reads,2);
});

test("poster captions permit OCR but unverified OCR dates never become model evidence", async () => {
  const bundle = officialBody("자세한 사항은 포스터 참고",entry.title,url);
  assert.ok(shouldReadPoster(bundle));
  assert.ok(!shouldReadPoster(officialBody("길고 자세한 본문입니다. ".repeat(40),entry.title,url)));
  const poster = {...bundle.passages[0], extraction:"ocr" as const, fileName:"게시글 이미지 1", publisherUrl:url,
    text:"푸른별 특강 참가대상 학생 신청마감 2099년 12월 31일 23:59"};
  assert.equal(bodyKeys([poster]),"");
  assert.match(imageKeys([poster]),/푸른별/);
  assert.doesNotMatch(imageKeys([poster]),/\d/);
  bundle.passages = [poster];
  const result = await runCampusInfo({ search:async()=>({bundles:[bundle],departments:[],missed:0}) },
    { ask:async()=>assert.fail("OCR-only input reached the model") }, "푸른별 특강이 언제야?", signal);
  assert.equal(result.sections.length,0);
  assert.equal(result.sources[0]?.url,url);
});
