import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {makeExactStaticMenuValidator} from "../scripts/exact-static-menu.mts";

const owner="https://www.nsu.ac.kr", navigationUrl=owner+"/?m1=home";
const canonicalPage=owner+"/?m1=page%25&menu_id=809912%25", bodyEndpoint=owner+"/api/website/getMenu";
const title="장학안내", nativeHtml="<h1>장학안내</h1><p>개발용 모의 원문</p>";
const nodes=[{id:809900,title:"모의 학생서비스"},{id:809910,title:"모의 장학 지원"},{id:809912,title}];
const scope={family:"scholarship-guide",browserRole:"public-student-aid"};
const sha=x=>createHash("sha256").update(x).digest("hex");
const now=Date.parse("2026-09-30T12:00:00Z"), revision="2026-09-30T11:40:00Z";
const plan=(changes={})=>({version:1,mode:"fresh",owner,navigationUrl,canonicalPage,nodes,leafType:5,scope,
  expectedRevision:revision,expectedHtmlSha256:sha(nativeHtml),registeredAt:now-360_000,expiresAt:now+1_800_000,...changes});
const packet=record=>{const b=Buffer.from(JSON.stringify(record));return [b,sha(b)];};
const selected=(record=plan())=>makeExactStaticMenuValidator(...packet(record),()=>now);
const navCapture=(changes={})=>({requested:navigationUrl,final:navigationUrl,at:now-250_000,
  credentials:"omit",redirected:false,status:200,role:"ordinary-public-navigation",method:"GET",...changes});
const bodyCapture=(changes={})=>({requested:bodyEndpoint,final:bodyEndpoint,at:now-240_000,
  credentials:"omit",redirected:false,status:200,role:"public-static-menu-response",method:"POST",...changes});
const envelope=(changes={})=>({code:10000,body:{id:809912,title,is_available:1,is_deleted:0,is_restrictable:0,
  last_modified_date:revision,content:{type_code:5,data:{html:nativeHtml}},...changes}});
const tree=()=>[
  {...nodes[0],child_list:[{...nodes[1],child_list:[{...nodes[2],content:{type_code:5}}]}]},
  {id:909900,title:"모의 소식 모음",child_list:[{id:909912,title,content:{type_code:6}}]},
];
const anchor='<nav aria-label="현행 공개안내"><a href="/?m1=page%25&amp;menu_id=809912%25">'+title+'</a></nav>';
const html=(list=tree(),link=anchor)=>link+"<script>var MENU_LIST = "+JSON.stringify({list})+";</script>";

test("exact static menu: two same-title menus, one complete pinned path, public visibility and unchanged revision",()=>{
  const v=selected(), hit=v.select(navCapture(),html(),scope);
  assert.deepEqual(hit,{state:"navigation-selected",id:809912,canonicalPage,observedAt:now-250_000,canAssertCurrent:false});
  const body=v.confirm(hit,bodyCapture(),envelope(),scope);
  assert.deepEqual(body,{state:"fresh-public-static-body",id:809912,canonicalPage,observedAt:now-240_000,canAssertCurrent:false});
  // The selector emits metadata only, never an answer or body text.
  assert.equal(JSON.stringify(body).includes("모의 원문"),false);
});

test("exact static menu: no partial, missing, expired, wrong-role, aliased, or guessed anchor pin",()=>{
  const [source]=packet(plan()), v=selected();
  assert.throws(()=>makeExactStaticMenuValidator(source,"0".repeat(64),()=>now),/pin/);
  assert.throws(()=>selected(plan({nodes:[nodes[2]]})));
  assert.throws(()=>selected(plan({canonicalPage:"http://www.nsu.ac.kr/?m1=page&menu_id=809912"})),/owner/);
  assert.throws(()=>selected(plan({canonicalPage:"https://other.nsu.ac.kr/?m1=page&menu_id=809912"})),/owner/);
  assert.throws(()=>selected(plan({canonicalPage:canonicalPage.replace("809912","909912")})),/owner/);
  assert.equal(selected(plan({registeredAt:now-5_000_000,expiresAt:now-1})).select(navCapture(),html(),scope).state,"expired-pin");
  assert.equal(v.select(navCapture({at:now-600_001}),html(),scope).state,"not-fresh");
  assert.equal(v.select(navCapture({at:now+1}),html(),scope).state,"not-fresh");
  assert.equal(v.select(navCapture(),html(),{family:"academic-guide",browserRole:"public-academic-information"}).state,"scope-mismatch");
  assert.equal(v.select(navCapture({role:"public-static-menu-response"}),html(),scope).state,"transport-mismatch");
  assert.equal(v.select(navCapture({requested:navigationUrl.replace("https:","http:")}),html(),scope).state,"transport-mismatch");
  assert.equal(v.select(navCapture({final:"https://other.nsu.ac.kr/?m1=home"}),html(),scope).state,"transport-mismatch");
  assert.equal(v.select(navCapture({redirected:true}),html(),scope).state,"transport-mismatch");
  assert.equal(v.select(navCapture({credentials:"include"}),html(),scope).state,"transport-mismatch");
  assert.equal(v.select(navCapture(),html(tree(),"<!-- no visible anchor -->"),scope).state,"no-canonical-anchor");
  assert.equal(v.select(navCapture(),html(tree(),anchor.replace("<a ","<a style='display:none' ")),scope).state,"no-canonical-anchor");
  assert.equal(v.select(navCapture(),html(tree(),anchor.replaceAll("%25","")),scope).state,"no-canonical-anchor");
  assert.equal(v.select(navCapture(),html([tree()[1]]),scope).state,"ancestry-mismatch");
});

test("exact static menu: reject reparenting, changed breadcrumbs, stable-ID duplication/cycles and nonstatic/hidden type",()=>{
  const v=selected(), check=(list,expected)=>assert.equal(v.select(navCapture(),html(list),scope).state,expected);
  const moved=tree();
  const movedLeaf=moved[0].child_list[0].child_list.pop();
  moved[1].child_list.push(movedLeaf);
  check(moved,"ancestry-mismatch");
  const titled=tree();titled[0].child_list[0].title="모의 생활 지원";
  check(titled,"ancestry-mismatch");
  const hidden=tree();hidden[0].child_list[0].is_available=0;
  check(hidden,"visibility-or-identity");
  const switched=tree();switched[0].child_list[0].child_list[0].content.type_code=6;
  check(switched,"visibility-or-identity");
  const unkeyed=tree();delete unkeyed[0].child_list[0].id;
  check(unkeyed,"invalid-navigation");
  const duplicated=tree();duplicated[1].child_list[0].id=809912;
  check(duplicated,"invalid-navigation");
  const cycle=tree();cycle[0].child_list[0].child_list[0].child_list=[nodes[0]];
  check(cycle,"invalid-navigation");
  assert.equal(v.select(navCapture(),html()+html(),scope).state,"invalid-navigation");
  assert.equal(v.select(navCapture(),html().replace('"id":809912','"id":909912,"id":809912'),scope).state,"invalid-navigation");
});

test("exact static menu: public body must match the same navigation, numeric identity, flags, exact revision and content",()=>{
  const v=selected(), nav=v.select(navCapture(),html(),scope);
  assert.equal(v.confirm({...nav},bodyCapture(),envelope(),scope).state,"unverified-navigation");
  assert.equal(v.confirm(nav,bodyCapture({requested:canonicalPage,final:canonicalPage,method:"GET"}),envelope(),scope).state,"transport-mismatch");
  assert.equal(v.confirm(nav,bodyCapture({at:now-250_001}),envelope(),scope).state,"not-fresh");
  for(const changes of [{id:909912},{id:"809912"},{title:"다른 안내"},{is_restrictable:1},{is_deleted:1},
    {is_available:0},{content:{type_code:6,data:{html:nativeHtml}}}]){
    assert.equal(v.confirm(nav,bodyCapture(),envelope(changes),scope).state,"visibility-or-identity");
  }
  assert.equal(v.confirm(nav,bodyCapture(),envelope({last_modified_date:"2026-09-30T11:41:00Z"}),scope).state,"revision-mismatch");
  assert.equal(v.confirm(nav,bodyCapture(),envelope({content:{type_code:5,data:{html:nativeHtml+" "}}}),scope).state,"revision-mismatch");
});

test("exact static menu: dated archived capture has its own receipt and never passes the current lane",()=>{
  const frozenAsOf=now-86_400_000, oldNav=navCapture({at:frozenAsOf-40_000}), oldBody=bodyCapture({at:frozenAsOf-30_000});
  const historicalRevision="2026-09-29T11:58:00Z", archive=selected(plan({mode:"archived",asOf:frozenAsOf,
    expectedRevision:historicalRevision}));
  const archived=archive.select(oldNav,html(),scope);
  assert.equal(archived.state,"archived-navigation-selected");
  assert.equal(archived.canAssertCurrent,false);
  assert.equal(archive.select(navCapture(),html(),scope).state,"not-fresh");
  const historical=envelope({last_modified_date:historicalRevision});
  assert.equal(archive.confirm(archived,oldBody,historical,scope).state,"archived-public-static-body");
  const current=selected();
  assert.equal(current.select(oldNav,html(),scope).state,"not-fresh");
  assert.equal(current.confirm(archived,bodyCapture(),envelope(),scope).state,"unverified-navigation");
});
