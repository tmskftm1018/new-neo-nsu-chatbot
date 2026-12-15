// Synthetic adapter rehearsal only. It uses the real menu parser and notice
// action, not the installed profile, a supplied cached Bundle, or web I/O.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import {syncBuiltinESMExports} from "node:module";
import {createActions} from "../src/actions.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources,menuTargets} from "../src/campus-info-sources.ts";
import {guideCacheAddress} from "../src/campus-guide-cache.ts";
import {academicTerm} from "../src/academic-notices.ts";
import {verifiedNsuPublicMenu} from "../src/nsu-source.ts";
import {checkRef} from "../src/documents.ts";
import {publicNsuMenuEndpoint} from "../src/nsu-source.ts";
import {makeExactStaticMenuValidator} from "../scripts/exact-static-menu.mts";

const owner="https://www.nsu.ac.kr", root=owner+"/?m1=home", role="모의 신청 행정", menuId=910007;
const menu=owner+"/?m1=page%25&menu_id="+menuId+"%25";
const title="2026학년도 2학기 남서울대학교 모의 접수비 안내";
const caption="모의 지원 대상별 접수 조건", effective="적용기간: 2026-09-01 ~ 2026-12-31";
const audience="일반지원자", alternate="특별지원자";
const headers=["지원 대상","접수 마감일","접수비"];
const original=[audience,"2026년 10월 15일 16:20","12,300원"];
const another=[alternate,"2026년 10월 18일 18:45","45,600원"];
const sampleQuery="남서울대 2026학년도 2학기 모의 접수비 안내에서 일반지원자 마감 날짜와 접수비는 얼마야?";
const verifiedAt=Date.parse("2026-09-30T11:55:00Z"), asOf=Date.parse("2026-09-30T12:00:00Z"), modified="2026-09-30T11:50:00Z";
const validFrom=Date.parse("2026-09-01T00:00:00+09:00"), validThrough=Date.parse("2026-12-31T23:59:59+09:00");
function dateCell(text){
  const found=/^(20\d{2})년 (0?[1-9]|1[0-2])월 (0?[1-9]|[12]\d|3[01])일 ((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(text);
  if(!found)return;
  const [,y,m,d,clock]=found;
  const check=new Date(Date.UTC(+y,+m-1,+d));
  if(check.getUTCMonth()+1!==+m||check.getUTCDate()!==+d)return;
  return Date.parse(y+"-"+m.padStart(2,"0")+"-"+d.padStart(2,"0")+"T"+clock+":00+09:00");
}

const staticMenu=(ownerRole=role,dynamic=false)=>"<script>var MENU_LIST = "+
  JSON.stringify({list:[{id:910006,title:ownerRole,child_list:[{id:menuId,title,content:{type_code:dynamic?6:5}}]}]})+";</script>";
const table=(rows=[original,another])=>"<main><h1>"+title+"</h1><p>"+effective+"</p><table><caption>"+caption+
  "</caption><thead><tr>"+headers.map(h=>"<th scope='col'>"+h+"</th>").join("")+"</tr></thead><tbody>"+
  rows.map(row=>"<tr><th scope='row'>"+row[0]+"</th>"+row.slice(1).map(c=>"<td>"+c+"</td>").join("")+"</tr>").join("")+
  "</tbody></table></main>";
const sha=html=>createHash("sha256").update(html).digest("hex");
const envelope=(html=table())=>({id:menuId,title,is_available:1,is_deleted:0,is_restrictable:0,last_modified_date:modified,
  content:{type_code:5,data:{html}}});
const attested=(html=table())=>({owner,canonical:menu,role,id:menuId,title,modified,verifiedAt,asOf,
  term:{year:"2026",semester:"2"},effective,cohort:audience,hash:sha(html)});

function isolatedFixture(t,opts={}){
  const plan=attested(opts.approvedHtml), body=opts.body??envelope(opts.approvedHtml);
  const phase={network:0,provider:0,html:0,menu:0,proof:"not-run",history:[],exactBody:"not-run"};
  const off=()=>{phase.network++;throw Error("No outgoing test transport");};
  const old={fetch:globalThis.fetch,http:http.request,https:https.request,dns:dns.lookup};
  globalThis.fetch=off;http.request=off;https.request=off;dns.lookup=off;syncBuiltinESMExports();
  t.after(()=>{globalThis.fetch=old.fetch;http.request=old.http;https.request=old.https;dns.lookup=old.dns;syncBuiltinESMExports();});
  const noReader={read:async()=>null,image:async()=>undefined,localPdf:async()=>[]};
  const route=opts.registration??staticMenu(), land=opts.landing??root;
  let navigationReceipt;
  const reader=createCampusInfoSources(noReader,{
    async html(raw){
      phase.html++;
      if(raw!==root)return null;
      return {url:land,html:route};
    },
    async menu(host,id){
      phase.menu++;
      if(opts.confirmNavigation){
        phase.exactBody=opts.confirmNavigation(navigationReceipt,{code:10000,body}).state;
        if(phase.exactBody!=="fresh-public-static-body")return null;
      }
      if(host!==new URL(plan.owner).hostname||id!==plan.id)return null;
      const native=verifiedNsuPublicMenu(body,id);
      if(!native||native.title!==plan.title||native.last_modified_date!==plan.modified||
        sha(native.content.data.html)!==plan.hash){phase.proof="changed-or-restricted";return null;}
      return native;
    },
  });
  const catalogue=createCampusCatalog(undefined,noReader,{
    async list(){return {entries:[],total:0,rejected:0};},
    async read(){throw Error("No board transport in test");},
  });
  const empty=()=>({bundles:[],departments:[],missed:0});
  const guides={...reader,async search(question,signal){
    // The caller's independently attested scope is a fixture precondition,
    // not a claim inferred from a title index or date-only cache.
    const checked=opts.asOf??plan.asOf;
    const term=academicTerm(question,true);
    if(!term||term.year!==plan.term.year||term.semester!==plan.term.semester||
      !question.includes(plan.cohort)||question.includes(alternate)||
      /현재|지금|최신|개정|변경|정정|연장/.test(question)){
      phase.proof="scope-mismatch";return empty();
    }
    if(checked<plan.verifiedAt||checked-plan.verifiedAt>10*60_000||
      checked<validFrom||checked>validThrough){
      phase.proof="stale";return empty();
    }
    if(land!==root||new URL(plan.canonical).origin!==plan.owner){
      phase.proof="unregistered";return empty();
    }
    // The actual metadata produced by the same registered menu parser.
    const parsed=menuTargets(route,land);
    const target=parsed.filter(x=>x.menu===plan.id&&x.title===plan.title&&x.group===plan.role&&!x.dynamic&&
      x.url===plan.canonical&&guideCacheAddress(x.url)===guideCacheAddress(plan.canonical));
    if(target.length!==1||parsed.filter(x=>x.menu===plan.id).length!==1){phase.proof="unregistered";return empty();}
    // The existing official menu adapter decodes the verified type-5 HTML,
    // creates the actual Bundle and keeps native grid coordinates/evidence.
    if(opts.selectNavigation){
      navigationReceipt=opts.selectNavigation(route);
      if(navigationReceipt.state!=="navigation-selected"){phase.proof="exact-navigation-rejected";return empty();}
    }
    const discovered=await reader.search(question,signal);
    const matching=discovered.bundles.filter(b=>b.url===plan.canonical);
    const bundle=matching.length===1?matching[0]:undefined;
    if(!bundle||bundle.url!==plan.canonical||bundle.title!==plan.title){
      if(phase.proof!=="changed-or-restricted")phase.proof="unverified-native-menu";
      return empty();
    }
    const joined=bundle.passages.map(p=>p.text).join(" ");
    if(!joined.includes(title+" "+plan.effective)){phase.proof="effective-witness-missing";return empty();}
    const native=bundle.passages.flatMap(p=>(p.tableRows??[]).map(line=>({p,line})));
    const candidates=native.filter(({line})=>!line.heading&&line.grid.caption===caption&&
      line.grid.cells[0]===plan.cohort);
    if(candidates.length!==1){phase.proof="no-unique-cohort-row";return empty();}
    const [{p,line}]=candidates, g=line.grid;
    if(g.merged?.length||g.columns.length!==headers.length||g.columns.some((h,i)=>h!==headers[i])||
      g.cells.some(c=>!c)||line.text!==g.cells.join(" ")||
      p.text.slice(line.start,line.start+line.text.length)!==line.text){
      phase.proof="invalid-table-row";return empty();
    }
    const deadline=dateCell(g.cells[1]);
    if(!Number.isFinite(deadline)||deadline<validFrom||deadline>validThrough||
      !/^(?:0|[1-9]\d{0,2}(?:,\d{3})*)원$/.test(g.cells[2])){
      phase.proof="unverified-date-or-amount";return empty();
    }
    const exact={...p,id:"scoped-fixture-row",text:line.text,tableRows:undefined,tableRow:g,
      url:plan.canonical,publisherUrl:plan.canonical};
    const proof=checkRef({passageId:exact.id,quote:line.text,translation:""},new Map([[exact.id,exact]]));
    if(!proof||proof.quote!==line.text){phase.proof="not-literal";return empty();}
    phase.proof="native-scoped-row";
    return {bundles:[{...bundle,passages:[exact],links:[],notices:["개발용 모의 자료. 현재 적용 여부는 확인하지 않았어요."]}],departments:[],missed:0};
  }};
  const app=createActions({
    history:()=>phase.history,addHistory:async v=>{phase.history.push(v);},
    credentials:async()=>{phase.provider++;throw Error("No credentials");},
    connection:()=>({gemini:false,tavily:false,model:"mock"}),
  },undefined,()=>{phase.provider++;throw Error("No provider");},{catalog:catalogue,guides});
  return {phase,app,ask:async (question=sampleQuery)=>app.invoke("notice",[{kind:"text",text:question,seen:"unknown"}])};
}

test("attested HTML fixture reaches the actual desktop notice action with one native cohort row, no OCR or paid model",async t=>{
  const {phase,ask,app}=isolatedFixture(t);
  const out=await ask();
  assert.equal(out.ok,true,JSON.stringify(out));
  const result=out.value.result;
  assert.equal(phase.proof,"native-scoped-row");
  assert.deepEqual([phase.network,phase.provider,phase.html,phase.menu],[0,0,1,1]);
  const evidence=result.sections.flatMap(section=>section.evidence);
  assert.ok(evidence.some(e=>e.quote===original.join(" ")&&e.publisherUrl===menu&&!e.page&&!e.extraction&&
    e.tableRow?.cells.join(" ")===original.join(" ")),JSON.stringify(result));
  assert.ok(evidence.every(e=>!e.quote.includes(another[1])&&!e.quote.includes(another[2])));
  assert.deepEqual(await app.invoke("open",[menu]),{ok:true,value:menu});
});

test("attested HTML fixture refuses wrong actor/term, stale or changed capture, foreign/dynamic role and duplicate cohort",async t=>{
  for(const [opts,question,proof] of [
    [{},sampleQuery.replace(audience,alternate),"scope-mismatch"],
    [{},sampleQuery.replace("2학기","1학기"),"scope-mismatch"],
    [{},sampleQuery+" 지금도 같아?","scope-mismatch"],
    [{asOf:asOf+600_000},sampleQuery,"stale"],
    [{body:envelope(table([["일반지원자","2026년 10월 22일 16:20","33,300원"],another]))},sampleQuery,"changed-or-restricted"],
    [{body:{...envelope(),is_restrictable:1}},sampleQuery,"changed-or-restricted"],
    [{landing:"https://other.nsu.ac.kr/?m1=home"},sampleQuery,"unregistered"],
    [{registration:staticMenu(role,true)},sampleQuery,"unregistered"],
    [{registration:staticMenu("다른 부서")},sampleQuery,"unregistered"],
    [{approvedHtml:table([original,another,[audience,"2026년 10월 22일 16:20","33,300원"]])},sampleQuery,"no-unique-cohort-row"],
    [{approvedHtml:table().replace(effective,"적용기간: 2025-09-01 ~ 2025-12-31")},sampleQuery,"effective-witness-missing"],
    [{approvedHtml:table().replace("<th scope='col'>"+headers[2]+"</th>","<th scope='col'>지원조건</th>")},sampleQuery,"invalid-table-row"],
    [{approvedHtml:table([[audience,"2025년 10월 15일 16:20",original[2]],another])},sampleQuery,"unverified-date-or-amount"],
    [{approvedHtml:table([[audience,original[1],"별도 안내"],another])},sampleQuery,"unverified-date-or-amount"],
  ]){
    await t.test(proof,async t=>{
      const {phase,ask}=isolatedFixture(t,opts);
      const out=await ask(question);
      assert.equal(out.ok,true,JSON.stringify(out));
      assert.equal(phase.proof,proof);
      assert.deepEqual([phase.network,phase.provider],[0,0]);
      assert.deepEqual(out.value.result.sections,[]);
    });
  }
});

test("exact static menu receipt gates real desktop same-row HTML output with duplicate title, zero outgoing calls",async t=>{
  const registration='<nav><a href="'+menu.replace("&","&amp;")+'">'+title+'</a></nav><script>var MENU_LIST = '+
    JSON.stringify({list:[
      {id:910006,title:role,child_list:[{id:menuId,title,content:{type_code:5}}]},
      {id:910008,title:"다른 메뉴 분류",child_list:[{id:910009,title,content:{type_code:6}}]},
    ]})+";</script>";
  const scope={family:"scholarship-guide",browserRole:"public-student-aid"};
  const plan=Buffer.from(JSON.stringify({version:1,mode:"fresh",owner,navigationUrl:root,canonicalPage:menu,
    nodes:[{id:910006,title:role},{id:menuId,title}],leafType:5,scope,expectedRevision:modified,
    expectedHtmlSha256:sha(table()),registeredAt:verifiedAt-30_000,expiresAt:asOf+30_000}));
  const pinned=makeExactStaticMenuValidator(plan,sha(plan),()=>asOf);
  const capture={at:verifiedAt,credentials:"omit",redirected:false,status:200};
  const endpoint=owner+publicNsuMenuEndpoint;
  const {phase,ask}=isolatedFixture(t,{
    registration,
    selectNavigation:html=>pinned.select({...capture,requested:root,final:root,role:"ordinary-public-navigation",method:"GET"},html,scope),
    confirmNavigation:(nav,body)=>pinned.confirm(nav,{...capture,requested:endpoint,final:endpoint,
      role:"public-static-menu-response",method:"POST"},body,scope),
  });
  const outcome=await ask();
  assert.equal(outcome.ok,true);
  assert.deepEqual([phase.network,phase.provider,phase.menu,phase.exactBody,phase.proof],
    [0,0,1,"fresh-public-static-body","native-scoped-row"]);
  assert.ok(outcome.value.result.sections.flatMap(r=>r.evidence).some(e=>
    e.publisherUrl===menu&&e.quote===original.join(" ")&&e.tableRow?.cells.join(" ")===original.join(" ")));
});
