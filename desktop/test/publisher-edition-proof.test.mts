import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {documentWorkers} from "../src/documents.ts";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {build} from "esbuild";
import {boardUrl,nsuBoards} from "../src/nsu-source.ts";
import {makePublisherEditionLane} from "../scripts/publisher-edition-proof.mts";
import {makeOfflineEvidenceBatch} from "../scripts/offline-evidence-batch.mts";
import {openOfflineEvidenceBookmarks} from "../scripts/offline-evidence-bookmarks.mts";
import {createActions} from "../src/actions.ts";
import {bindLocalEditionForDevelopment} from "../src/local-edition-action.ts";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import {createCampusInfoSources} from "../src/campus-info-sources.ts";

const source=new URL("../src/pdf-worker.ts",import.meta.url);
let work,worker;
before(async()=>{
  // Bundle the actual app PDF worker even when npm test runs before build.
  // Text-only fixture embeds the entire ToUnicode map; no fonts or OCR download.
  work=await mkdtemp(fileURLToPath(new URL("../.edition-worker-",import.meta.url)));
  worker=pathToFileURL(join(work,"pdf-worker.mjs"));
  await build({entryPoints:[fileURLToPath(source)],outfile:fileURLToPath(worker),
    bundle:true,format:"esm",platform:"node",target:"node22",packages:"external"});
});
after(async()=>{if(work)await rm(work,{recursive:true,force:true});});

const title="2025학년도 2학기 수강신청 편람";
const deadline="최초 신청 마감: 2025년 9월 2일 17:20";
const other="최초 신청 마감: 2025년 9월 2일 18:10";
const wrongRole="서류 제출 마감: 2025년 9월 2일 18:10";
const q={mode:"fixed-edition",question:"2025학년도 2학기 수강신청 편람에서 최초 신청 마감은 몇 시였어?"};
const board=nsuBoards.find(b=>b.id===2);
const signal=new AbortController().signal;
const endline="\n";
const hex=(n,width)=>n.toString(16).padStart(width,"0").toUpperCase();

// A real PDF assembled in memory. The embedded ToUnicode map, not a stubbed
// parser or passage, carries the invented Korean text and literal clock values.
function sample(pages,padding=0,tall=false,coverImage){
  const glyphs=[...new Set(pages.map(p=>Array.isArray(p)?p.map(r=>r.text).join(""):p).join("").replaceAll("\n",""))];
  assert.ok(glyphs.length<205);
  const codes=new Map(glyphs.map((c,i)=>[c,i+32]));
  const cmap="/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"+
    "/CIDSystemInfo << /Registry (Fixture) /Ordering (Unicode) /Supplement 0 >> def\n"+
    "/CMapName /SyntheticUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n"+
    glyphs.length+" beginbfchar\n"+glyphs.map(c=>"<"+hex(codes.get(c),2)+"> <"+hex(c.charCodeAt(0),4)+">").join(endline)+
    "\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
  const stream=(s)=>"<< /Length "+Buffer.byteLength(s,"ascii")+" >>\nstream\n"+s+"\nendstream";
  const kids=pages.map((_,i)=>(5+i*2)+" 0 R").join(" ");
  const objects=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count "+pages.length+" /Kids ["+kids+"] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 4 0 R >>",
    stream(cmap),
  ];
  for(const [i,page] of pages.entries()){
    const encoded=value=>"<"+[...value].map(c=>hex(codes.get(c),2)).join("")+"> Tj";
    const commands=i===0&&coverImage?"q 580 0 0 400 0 0 cm /Im0 Do Q":Array.isArray(page)?"BT /F1 10 Tf "+page.map(({x,y,text})=>
      "1 0 0 1 "+x+" "+y+" Tm "+encoded(text)).join(" ")+" ET":
      page?("BT /F1 10 Tf 24 "+(tall?2750:760)+" Td "+page.split(endline).map((line,i)=>
      (i?"0 -18 Td ":"")+encoded(line)).join(" ")+" ET"):"";
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+(tall?"1500 3000":"612 792")+"] /Resources << /Font << /F1 3 0 R >> "+(i===0&&coverImage?"/XObject << /Im0 "+(5+pages.length*2)+" 0 R >> ":"")+">> /Contents "+(6+i*2)+" 0 R >>",stream(commands));
  }
  if(coverImage)objects.push("<< /Type /XObject /Subtype /Image /Width 1450 /Height 1000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+coverImage.length+" >>\nstream\n"+coverImage.toString("latin1")+"\nendstream");
  if(padding)objects.push(stream("X".repeat(padding))); // valid unused stream, counted by the original xref
  let raw="%PDF-1.4\n";const offsets=[];
  for(const [i,value] of objects.entries()){offsets.push(raw.length);raw+=(i+1)+" 0 obj\n"+value+"\nendobj\n";}
  const xref=raw.length;
  raw+="xref\n0 "+(offsets.length+1)+"\n0000000000 65535 f \n"+offsets.map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+
    "trailer\n<< /Size "+(offsets.length+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  return Buffer.from(raw,"latin1");
}
const id="toy-reg-2025-2";
const approve=(bytes,changes={})=>({id,trust:"synthetic-fixture",publisher:"남서울대학교",kind:"course-registration-guide",
  year:2025,semester:2,title,pdfName:"fixture-edition.pdf",
  parent:boardUrl(board,942653),pdf:"https://www.nsu.ac.kr/_File/bbs/fiction-edition-fixture.pdf",
  sha256:createHash("sha256").update(bytes).digest("hex"),observedAt:"2026-02-11T00:00:00Z",...changes});

test("real text-only PDF worker yields a literal Korean page quote with exact fixed-edition source provenance",async()=>{
  const bytes=sample([title,deadline,wrongRole]);
  const lane=makePublisherEditionLane([approve(bytes)],worker), result=await lane.importEdition(id,bytes,signal);
  assert.equal(result.state,"verified-edition",JSON.stringify(result));
  const receipt=result.receipt;
  assert.equal(receipt.pageCount,3);
  assert.equal(receipt.currentPolicy,"unverified");
  assert.equal(receipt.passages[1].text,deadline);
  const proof=lane.cite(receipt,q,{page:2,quote:deadline});
  assert.equal(proof.state,"archived-evidence",JSON.stringify(proof));
  assert.equal(proof.trust,"synthetic-fixture");
  assert.deepEqual([proof.evidence.page,proof.evidence.quote,proof.evidence.url,proof.evidence.publisherUrl],
    [2,deadline,approve(bytes).pdf,approve(bytes).parent]);
  assert.equal(lane.cite(receipt,q,{page:1,quote:deadline}).state,"not-literal");
  assert.equal(lane.cite(receipt,q,{page:3,quote:wrongRole}).state,"not-typed-proof");
  assert.equal(lane.cite({...receipt},q,{page:2,quote:deadline}).state,"outside-scope");
  for(const question of [q.question.replace("2학기","1학기"),q.question.replace("2025","2026"),q.question+" 지금도 이게 현행이야?"])
    assert.equal(lane.cite(receipt,{...q,question},{page:2,quote:deadline}).state,"outside-scope");
});

test("two role-matched exact values within one approved edition suppress the conflicting answer",async()=>{
  const bytes=sample([title,deadline,other]);
  const lane=makePublisherEditionLane([approve(bytes)],worker), r=await lane.importEdition(id,bytes,signal);
  assert.equal(r.state,"verified-edition");
  for(const [page,quote] of [[2,deadline],[3,other]])
    assert.equal(lane.cite(r.receipt,q,{page,quote}).state,"conflicting-evidence");
});

test("ordinary input metadata cannot approve arbitrary bytes, another publisher, or a mismatched cover",async()=>{
  const bytes=sample([title,deadline]), a=approve(bytes), lane=makePublisherEditionLane([a],worker);
  assert.equal((await lane.importEdition("other-edition",bytes,signal)).state,"unapproved");
  assert.equal((await lane.importEdition(id,sample([title,other]),signal)).state,"content-mismatch");
  assert.throws(()=>makePublisherEditionLane([approve(bytes,{pdf:a.pdf.replace("www.nsu.ac.kr","outside.example")})],worker));
  assert.throws(()=>makePublisherEditionLane([approve(bytes,{parent:a.parent+"&fake=1"})],worker));
  const bad=sample([title.replace("2학기","1학기"),deadline]);
  assert.equal((await makePublisherEditionLane([approve(bad)],worker).importEdition(id,bad,signal)).state,"cover-mismatch");
});

test("the existing page cap or an opaque page reports coverage-limited instead of an answer",async()=>{
  for(const pages of [[title,"",deadline],[title,...Array(45).fill(deadline)]]){
    const bytes=sample(pages);
    const result=await makePublisherEditionLane([approve(bytes)],worker).importEdition(id,bytes,signal);
    assert.deepEqual(result,{state:"coverage-limited",pageCount:pages.length});
  }
});

const fallScope={publisher:"남서울대학교",kind:"course-registration-guide",year:2025,semester:2};
const fall={...q,scope:fallScope};
test("local batch automatically indexes multiple independently approved editions, rejects bad inputs, and retrieves an exact physical page",async()=>{
  const standard=sample([title,deadline,wrongRole]);
  const springTitle=title.replace("2학기","1학기"), springDeadline=deadline.replace("9월","3월");
  const springBytes=sample([springTitle,wrongRole,springDeadline]);
  const a=approve(standard), spring=approve(springBytes,{id:"toy-reg-spring",title:springTitle,semester:1,
    parent:boardUrl(board,942659)});
  const local=makeOfflineEvidenceBatch([a,spring],worker);
  const results=await local.batch([
    {kind:"pdf",approvedId:id,bytes:standard},
    {kind:"pdf",approvedId:spring.id,bytes:springBytes},
    {kind:"pdf",approvedId:"unknown",bytes:standard},
    {kind:"pdf",approvedId:id,bytes:springBytes},
    {kind:"native-html",approvedId:"unsupported-layout"},
  ],signal);
  assert.equal(results.state,"processed");
  assert.deepEqual(results.items.map(x=>x.state),["added","added","unapproved","content-mismatch","unsupported-receipt"]);
  const inventory=local.counts();
  assert.equal(inventory.editions,2);
  assert.equal(inventory.pages,6);
  const found=local.query(fall), earlier=local.query({...q,question:q.question.replace("2학기","1학기"),scope:{...fallScope,semester:1}});
  assert.equal(found.state,"archived-evidence",JSON.stringify(found));
  assert.equal(found.proof.page,2);
  assert.equal(found.proof.quote,deadline);
  assert.equal(earlier.state,"archived-evidence",JSON.stringify(earlier));
  assert.equal(earlier.proof.page,3);
  assert.equal(earlier.proof.quote,springDeadline);
  assert.equal(local.query({...fall,question:q.question+" 그리고 신청 장소는 어디야?"}).state,"unsupported-query");
  assert.equal(local.query({...fall,question:q.question+" 지금도 같아?"}).state,"outside-scope");
  assert.equal(local.query({...fall,original:{parent:spring.parent,pdf:a.pdf}}).state,"not-indexed");
});

test("replaying an exact batch is idempotent and rollbacks remove only their own registrations",async()=>{
  const bytes=sample([title,deadline]), a=approve(bytes);
  const local=makeOfflineEvidenceBatch([a],worker);
  const input={kind:"pdf",approvedId:a.id,bytes};
  const first=await local.batch([input,input],signal), expected=local.counts();
  assert.deepEqual(first.items.map(x=>x.state),["added","reused"]);
  const second=await local.batch([input],signal);
  assert.equal(second.items[0].state,"reused");
  assert.deepEqual(local.counts(),expected);
  assert.equal(local.rollback(first.handle),true);
  assert.equal(local.rollback(first.handle),false);
  assert.deepEqual(local.counts(),expected);
  assert.ok(local.rollback(second.handle));
  assert.deepEqual(local.counts(),{editions:0,sources:0,pages:0,literalRows:0});
  await assert.rejects(local.batch([input],AbortSignal.abort()),{name:"AbortError"});
  assert.equal(local.counts().editions,0);
});

test("different captured hashes stay separate, a newer capture cannot choose a revision, and evidence cannot be stitched",async()=>{
  const prior=sample([title,deadline]), later=sample([title,other]);
  const a=approve(prior), b=approve(later,{id:"later-pinned-bytes",observedAt:"2026-03-14T02:00:00Z"});
  const c=approve(later,{id:"another-parent-edition",parent:boardUrl(board,942654)});
  const local=makeOfflineEvidenceBatch([a,b,c],worker);
  await local.batch([{kind:"pdf",approvedId:a.id,bytes:prior},{kind:"pdf",approvedId:b.id,bytes:later}],signal);
  assert.equal(local.query(fall).state,"historical-version-ambiguous");
  const explicit=local.query({...fall,original:{parent:a.parent,pdf:a.pdf,sha256:a.sha256}});
  assert.equal(explicit.state,"archived-evidence",JSON.stringify(explicit));
  assert.equal(explicit.proof.quote,deadline);
  assert.equal(explicit.currentPolicy,"unverified");
  await local.batch([{kind:"pdf",approvedId:c.id,bytes:later}],signal);
  assert.equal(local.query(fall).state,"source-ambiguous");
  assert.deepEqual([...new Set([explicit.source.parent,explicit.proof.publisherUrl])],[a.parent]);
});

test("field disagreement and insufficient coverage remain explicit and do not contaminate an independent edition",async()=>{
  const incompatible=sample([title,deadline,other]), opaque=sample([title,"",deadline]);
  const outsideTitle=title.replace("2025","2024");
  const outside=sample([outsideTitle,"최초 신청 마감: 2024년 9월 2일 16:30"]);
  const good=approve(outside,{id:"toy-older-edition",title:outsideTitle,year:2024});
  const limited=approve(opaque,{id:"toy-opaque",parent:boardUrl(board,942660)});
  const divergent=approve(incompatible);
  const local=makeOfflineEvidenceBatch([good,limited,divergent],worker);
  const r=await local.batch([{kind:"pdf",approvedId:good.id,bytes:outside},{kind:"pdf",approvedId:limited.id,bytes:opaque},
    {kind:"pdf",approvedId:divergent.id,bytes:incompatible}],signal);
  assert.deepEqual(r.items.map(x=>x.state),["added","coverage-limited","added"]);
  assert.equal(local.query(fall).state,"conflicting-evidence");
  assert.equal(local.query({...q,question:q.question.replace("2025","2024"),scope:{...fallScope,year:2024}}).state,"archived-evidence");
  assert.equal(local.query({...fall,original:{parent:limited.parent,pdf:limited.pdf}}).state,"not-indexed");
});

const snapshotName="offline-evidence-bookmarks-v1.json";
async function withIsolatedBookmarkFolder(run){
  const directory=await mkdtemp(join(tmpdir(),"neo-evidence-sandbox-"));
  try{return await run(directory);}finally{await rm(directory,{recursive:true,force:true});}
}
const pinText=(raw)=>createHash("sha256").update(raw).digest("hex");

test("an atomic bookmark contains only approval ID and digest and exact proof is rebuilt from the original after restart",async()=>{
  const bytes=sample([title,deadline]), a=approve(bytes);
  await withIsolatedBookmarkFolder(async directory=>{
    const existing=join(directory,"nsu-notices.json");
    await writeFile(existing,"{\"untouched\":true}");
    const started=await openOfflineEvidenceBookmarks(directory,[a],worker);
    await started.workspace.index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
    const pinned=await started.workspace.checkpoint(), raw=await readFile(join(directory,snapshotName),"utf8");
    assert.deepEqual(JSON.parse(raw),{version:1,entries:[{id,sha256:a.sha256}]});
    assert.equal(pinned.sha256,pinText(raw));
    assert.ok(!/https|2025년|기관|page|17:20/.test(raw));
    assert.equal(await readFile(existing,"utf8"),"{\"untouched\":true}");
    assert.deepEqual((await readdir(directory)).sort(),["nsu-notices.json",snapshotName]);
    const afterRestart=await openOfflineEvidenceBookmarks(directory,[a],worker), asked=[];
    assert.equal(afterRestart.workspace.index.query(fall).state,"not-indexed");
    const restored=await afterRestart.restore(pinned.sha256,async approvedId=>{asked.push(approvedId);return bytes;},signal);
    assert.equal(restored.state,"restored");
    assert.deepEqual(asked,[id]);
    assert.deepEqual(restored.items,[{state:"added",pageCount:2}]);
    const result=restored.workspace.index.query(fall);
    assert.equal(result.proof.page,2);
    assert.equal(result.proof.quote,deadline);
    assert.equal((await restored.workspace.checkpoint()).sha256,pinned.sha256);
    assert.equal(await readFile(existing,"utf8"),"{\"untouched\":true}");
  });
});

test("unsigned, modified, legacy-shaped, duplicated, or wrong-scope bookmarks do not resolve originals",async()=>{
  const bytes=sample([title,deadline]), a=approve(bytes);
  await withIsolatedBookmarkFolder(async directory=>{
    const tool=await openOfflineEvidenceBookmarks(directory,[a],worker);
    await tool.workspace.index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
    const pin=await tool.workspace.checkpoint(), file=join(directory,snapshotName);
    const deny=()=>assert.fail("invalid or unsigned snapshot requested a local file");
    assert.equal((await tool.restore("",deny,signal)).state,"unpinned");
    const changed=JSON.stringify({version:1,entries:[{id:"another-unknown",sha256:a.sha256}]});
    await writeFile(file,changed);
    assert.equal((await tool.restore(pin.sha256,deny,signal)).state,"snapshot-mismatch");
    assert.equal((await tool.restore(pinText(changed),deny,signal)).state,"approval-mismatch");
    for(const o of [
      {version:0,entries:[{id,sha256:a.sha256}]},
      {version:1,entries:[{id,sha256:a.sha256,text:deadline}]},
      {version:1.1,entries:[{id,sha256:a.sha256}]},
      {version:1,entries:[{id,sha256:a.sha256},{id,sha256:a.sha256}]},
      {version:1,entries:[{id,sha256:a.sha256}],url:a.pdf},
    ]){
      const raw=JSON.stringify(o);
      await writeFile(file,raw);
      assert.equal((await tool.restore(pinText(raw),deny,signal)).state,"invalid-bookmarks");
    }
    const latest=await tool.workspace.checkpoint();
    const newApproval=approve(sample([title,other]));
    const changedRegistry=await openOfflineEvidenceBookmarks(directory,[newApproval],worker);
    assert.equal((await changedRegistry.restore(latest.sha256,deny,signal)).state,"approval-mismatch");
  });
});

test("the caller must re-open still-trusted matching bytes; stale receipt files alone never serve evidence",async()=>{
  const bytes=sample([title,deadline]), a=approve(bytes);
  await withIsolatedBookmarkFolder(async directory=>{
    const tool=await openOfflineEvidenceBookmarks(directory,[a],worker);
    await tool.workspace.index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
    const pin=await tool.workspace.checkpoint();
    for(const [supplied,reason] of [[undefined,"original-unavailable"],[sample([title,other]),"content-mismatch"]]){
      const reloaded=await tool.restore(pin.sha256,async()=>supplied,signal);
      assert.equal(reloaded.state,"restored");
      assert.equal(reloaded.items[0].state,reason);
      assert.equal(reloaded.workspace.index.counts().editions,0);
      assert.equal(reloaded.workspace.index.query(fall).state,"not-indexed");
      assert.equal(tool.workspace.index.query(fall).state,"archived-evidence");
    }
    const deny=()=>assert.fail("canceled restore must not access an original");
    await assert.rejects(tool.restore(pin.sha256,deny,AbortSignal.abort()),{name:"AbortError"});
  });
});

const desktopQuestion="저장된 남서울대 2025학년도 2학기 수강신청 편람에서 최초 신청 마감은 몇 시였어?";
function desktopHarness(archive){
  const trace={transport:0,credentials:0,gemini:0,history:[]};
  const noResult=async()=>{trace.transport++;return null;};
  const reader={read:noResult,image:async()=>undefined,localPdf:async()=>[]};
  const catalog=createCampusCatalog(undefined,reader,{
    async list(){trace.transport++;return {entries:[],total:0,rejected:0};},
    async read(){trace.transport++;throw Error("Unexpected source");},
  });
  const guides=createCampusInfoSources(reader,{html:noResult,menu:noResult});
  const app=createActions({
    history:()=>trace.history,addHistory:async item=>{trace.history.push(item);},
    connection:()=>({gemini:false,model:"fixture"}),credentials:async()=>{trace.credentials++;return {};},
  },undefined,()=>({async ask(){trace.gemini++;assert.fail("no Gemini");},async search(){assert.fail("no model search");}}),
  {catalog,guides,localEdition:archive});
  return {app,trace};
}
const askOffice=(app,question=desktopQuestion)=>app.invoke("notice",[{kind:"text",text:question,seen:"unknown"}]);

test("desktop real question action: digest-pinned archived contents survive restart, exact PDF page is quoted, no network/provider, and removing capability rolls back",async t=>{
  t.mock.method(globalThis,"fetch",()=>assert.fail("fixture cannot use the real network"));
  const bytes=sample([title,deadline,wrongRole]), a=approve(bytes);
  await withIsolatedBookmarkFolder(async directory=>{
    const started=await openOfflineEvidenceBookmarks(directory,[a],worker);
    await started.workspace.index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
    const pin=await started.workspace.checkpoint();
    const afterRestart=await openOfflineEvidenceBookmarks(directory,[a],worker);
    let originals=0;
    const verified=await afterRestart.restore(pin.sha256,async requested=>{assert.equal(requested,id);originals++;return bytes;},signal);
    assert.equal(verified.state,"restored");

    const before=desktopHarness(), run1=await askOffice(before.app);
    assert.equal(run1.ok,true,JSON.stringify(run1));
    assert.ok(before.trace.transport>0,"default still uses the existing legacy route");
    assert.equal(run1.value.result.sections.some(s=>s.evidence.some(e=>e.quote===deadline)),false);

    const decision=[];
    const on=desktopHarness(verified.workspace.index.desktopCapability(status=>decision.push(status)));
    const out=await askOffice(on.app);
    assert.equal(out.ok,true,JSON.stringify(out));
    assert.deepEqual(decision,["archived-evidence"]);
    assert.equal(out.value.result.title,title);
    assert.match(out.value.result.scopeLabel,/2025학년도 2학기/);
    assert.equal(out.value.result.sections.length,1);
    assert.equal(out.value.result.sections[0].text,deadline);
    const rec=out.value.result.sections[0].evidence[0];
    assert.equal(rec.page,2);
    assert.equal(rec.url,a.pdf);
    assert.equal(rec.publisherUrl,a.parent);
    assert.equal(rec.externalPdf,true);
    assert.ok(out.value.result.notes.some(n=>n.includes("실제 학교 안내가 아니에요")));
    assert.deepEqual([on.trace.transport,on.trace.credentials,on.trace.gemini,originals],[0,0,0,1]);
    assert.deepEqual([out.value.stats.boards,out.value.stats.modelCalls,out.value.stats.webCalls],[0,0,0]);
    assert.deepEqual(await on.app.invoke("open",[a.pdf,2]),{ok:true,value:a.pdf+"#page=2"});
    assert.equal((await on.app.invoke("open",[a.pdf,1])).ok,false);

    const after=desktopHarness(), run2=await askOffice(after.app);
    assert.equal(run2.ok,true);
    const noClock=({checkedAt,...result})=>result;
    assert.deepEqual(noClock(run2.value.result),noClock(run1.value.result));
    assert.equal(after.trace.transport,before.trace.transport);
  });
});

test("admitted wrong term, hash-mismatched original, and conflicting field are honest local misses on the desktop action",async t=>{
  t.mock.method(globalThis,"fetch",()=>assert.fail("fixture cannot use the real network"));
  const exact=sample([title,deadline]), conflicting=sample([title,deadline,other]);
  for(const [a,bytes,question,expected] of [
    [approve(exact),exact,desktopQuestion.replace("2학기","1학기"),"not-indexed"],
    [approve(exact),sample([title,other]),desktopQuestion,"not-indexed"],
    [approve(conflicting),conflicting,desktopQuestion,"conflicting-evidence"],
  ]){
    const index=makeOfflineEvidenceBatch([a],worker);
    await index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
    const states=[];
    const {app,trace}=desktopHarness(index.desktopCapability(status=>states.push(status)));
    const out=await askOffice(app,question);
    assert.equal(out.ok,true,JSON.stringify(out));
    assert.deepEqual(states,[expected]);
    assert.deepEqual(out.value.result.sections,[]);
    assert.deepEqual(out.value.result.sources,[]);
    assert.deepEqual([trace.transport,trace.credentials,trace.gemini],[0,0,0]);
    assert.equal((await app.invoke("open",[a.pdf,2])).ok,false);
  }
});

test("current, wrong-authority, compound and unbranded requests are NOT switched to local edition processing",async t=>{
  t.mock.method(globalThis,"fetch",()=>assert.fail("fixture cannot use the real network"));
  const bytes=sample([title,deadline]), index=makeOfflineEvidenceBatch([approve(bytes)],worker);
  await index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
  const states=[], known=index.desktopCapability(status=>states.push(status));
  for(const question of [
    desktopQuestion+" 지금도 같아?",
    desktopQuestion.replace("남서울대","동해대"),
    desktopQuestion+" 그리고 장소는 어디야?",
  ]){
    const {app,trace}=desktopHarness(known);
    const out=await askOffice(app,question);
    assert.equal(out.ok,true,JSON.stringify(out));
    assert.deepEqual(states,[]);
    assert.ok(trace.transport>0);
  }
  const forged=desktopHarness({purpose:"developer-local-edition"});
  const fallback=await askOffice(forged.app);
  assert.equal(fallback.ok,true);
  assert.ok(forged.trace.transport>0);
  assert.deepEqual(states,[]);
});

test("admitted desktop route cannot emit a switched PDF, mismatched provenance or wrong-valued atom",async t=>{
  t.mock.method(globalThis,"fetch",()=>assert.fail("fixture cannot use the real network"));
  const bytes=sample([title,deadline]), a=approve(bytes), index=makeOfflineEvidenceBatch([a],worker);
  await index.batch([{kind:"pdf",approvedId:id,bytes}],signal);
  const valid=index.query(fall);
  assert.equal(valid.state,"archived-evidence");
  for(const mutate of [
    proof=>({...proof,proof:{...proof.proof,publisherUrl:boardUrl(board,942654)}}),
    proof=>({...proof,source:{...proof.source,pdf:"https://invalid.example/not.pdf"}}),
    proof=>({...proof,scope:{...proof.scope,semester:1}}),
    proof=>({...proof,value:"different-role-or-value"}),
    proof=>({...proof,trust:"unknown"}),
  ]){
    const decisions=[];
    const capability=bindLocalEditionForDevelopment(()=>mutate(valid),state=>decisions.push(state));
    const {app,trace}=desktopHarness(capability);
    const result=await askOffice(app);
    assert.equal(result.ok,true);
    assert.deepEqual(decisions,["invalid-proof"]);
    assert.deepEqual(result.value.result.sections,[]);
    assert.deepEqual(result.value.result.sources,[]);
    assert.deepEqual([trace.transport,trace.credentials,trace.gemini],[0,0,0]);
  }
});

const qaScript=fileURLToPath(new URL("../scripts/local-edition-qa.mts",import.meta.url));
async function withQaFixture(run){
  const {runLocalEditionQa}=await import("../scripts/local-edition-qa.mts");
  const directory=await realpath(await mkdtemp(join(work,"fixture-qa-")));
  const originals=join(directory,"verified-originals"), registry=join(directory,"independent-pinned-registry.json");
  await mkdir(originals);
  const first=sample([title,deadline,wrongRole]);
  const designation=approve(first), sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
  const args=(hash,semester="2",trust="synthetic-fixture")=>["--registry",registry,"--registry-sha256",hash,
    "--originals",originals,"--trust",trust,"--year","2025","--semester",semester];
  const writeRegistry=async (...items)=>{
    const bytes=Buffer.from(JSON.stringify({schema:1,editions:items}));
    await writeFile(registry,bytes);return sha256(bytes);
  };
  const original=join(originals,designation.id+".pdf");
  await writeFile(original,first);
  const hash=await writeRegistry(designation);
  const launch=args=>runLocalEditionQa(args,worker);
  try{await run({launch,args,hash,designation,writeRegistry,original,originals,first});}
  finally{await rm(directory,{recursive:true,force:true});}
}
function safeReport(raw,...sensitive){
  for(const text of sensitive)assert.equal(raw.includes(text),false);
  const report=JSON.parse(raw);
  assert.deepEqual([report.transportAttempts,report.providerAttempts,report.credentialAttempts],[0,0,0]);
  return report;
}

test("offline CLI core verifies only digest-pinned originals, compares the same desktop question and checks open for the exact page",async()=>{
  await withQaFixture(async({launch,args,hash,designation,originals})=>{
    // Arbitrary file and directory names are neither enumerated nor read.
    await writeFile(join(originals,"unknown-do-not-read.pdf"),"%PDF-not-approved");
    const result=safeReport(JSON.stringify(await launch(args(hash))),deadline,designation.pdf,designation.parent,
      designation.id,originals,"unknown-do-not-read");
    assert.deepEqual([result.state,result.registered,result.verified,result.pages,result.proofs,result.decision,
      result.comparison,result.link],["ready",1,1,3,1,"archived-evidence","proof-added","page-authorized"]);
    const other=await launch(args(hash,"1"));
    assert.deepEqual([other.state,other.proofs,other.decision,other.comparison,other.link],
      ["ready",0,"not-indexed","no-proof-in-either","not-run"]);
  });
});

test("offline CLI fails before evidence on unpinned, mixed-mode, path-injected, tampered or missing official originals",async()=>{
  await withQaFixture(async({launch,args,hash,designation,writeRegistry,original,first})=>{
    assert.equal((await launch(args("0".repeat(64)))).state,"registry-pin-mismatch");
    assert.equal((await launch(args(hash,"2","curator-verified"))).state,"registry-invalid");
    const edited=await writeRegistry({...designation,title:designation.title+" extra"});
    assert.notEqual(edited,hash);
    assert.equal((await launch(args(hash))).state,"registry-pin-mismatch");
    const bad=await writeRegistry({...designation,id:"../outside"});
    assert.equal((await launch(args(bad))).state,"registry-invalid");
    assert.equal(await writeRegistry(designation),hash);
    await writeFile(original,sample([title,other]));
    let rejected=await launch(args(hash));
    assert.deepEqual([rejected.state,rejected.intake,rejected.decision,rejected.proofs],
      ["intake-incomplete","content-rejected","not-run",0]);
    await writeFile(original,first);
    const competitor=await writeRegistry(designation,{...designation,id:"unavailable-other-edition",
      sha256:"2".repeat(64)});
    rejected=await launch(args(competitor));
    assert.deepEqual([rejected.state,rejected.intake,rejected.verified,rejected.decision,rejected.proofs],
      ["intake-incomplete","missing-or-unsafe-original",0,"not-run",0]);
    if(process.platform!=="win32"){
      assert.equal(await writeRegistry(designation),hash);
      await rm(original);
      await symlink("/dev/zero",original);
      assert.equal((await launch(args(hash))).intake,"missing-or-unsafe-original");
    }
  });
});

test("offline CLI closes an actual desktop question when the pinned registry contains competing editions",async()=>{
  await withQaFixture(async({launch,args,designation,writeRegistry,originals})=>{
    const counterpart=sample([title,other]);
    const different=approve(counterpart,{id:"second-approved-edition"});
    await writeFile(join(originals,different.id+".pdf"),counterpart);
    const hash=await writeRegistry(designation,different);
    const result=safeReport(JSON.stringify(await launch(args(hash))),deadline,other,designation.pdf,designation.parent);
    assert.deepEqual([result.state,result.verified,result.decision,result.proofs,result.comparison,result.link],
      ["ready",2,"historical-version-ambiguous",0,"no-proof-in-either","not-run"]);
  });
});

test("offline QA executable emits a single sanitized record from the normal desktop action",{
  skip:!existsSync(documentWorkers.pdf)&&"Run npm run build once to verify the executable with the production PDF worker",
},async()=>{
  const {promisify}=await import("node:util");
  const {execFile}=await import("node:child_process");
  const run=promisify(execFile);
  await withQaFixture(async({args,hash,designation,originals})=>{
    const res=await run(process.execPath,[qaScript,...args(hash)],{timeout:30_000});
    assert.equal(res.stderr,"");
    assert.equal(res.stdout.trim().split("\n").length,1);
    const result=safeReport(res.stdout,deadline,designation.pdf,designation.parent,designation.id,originals,hash);
    assert.deepEqual([result.state,result.comparison,result.link],["ready","proof-added","page-authorized"]);
    await assert.rejects(run(process.execPath,[qaScript,...args("0".repeat(64))],{timeout:30_000}),
      err=>err.code===1&&err.stderr===""&&JSON.parse(err.stdout).state==="registry-pin-mismatch");
  });
});

test("annual guide: year-only student guide uses the existing annual archive contract, not a semester",async()=>{
  const yearTitle="2023학년도 대학생활 가이드북", row="최초 신청 마감: 2023년 4월 4일 16:30";
  const bytes=sample([yearTitle,row]), approval=approve(bytes,{id:"toy-annual-2023",title:yearTitle,year:2023,
    kind:"student-life-guide",semester:undefined});
  const lane=makePublisherEditionLane([approval],worker);
  const result=await lane.importEdition(approval.id,bytes,signal);
  assert.equal(result.state,"verified-edition");
  assert.equal(result.receipt.semester,undefined);
  assert.equal(result.receipt.trust,"synthetic-fixture");
  const input=q=>({mode:"fixed-edition",question:q});
  const proof=question=>lane.cite(result.receipt,input(question),{page:2,quote:row});
  const yearQuestion=yearTitle+"에서 최초 신청 마감은 몇 시였어?";
  assert.deepEqual([proof(yearQuestion).state,proof(yearQuestion).evidence.page,proof(yearQuestion).evidence.quote],
    ["archived-evidence",2,row]);
  assert.equal(proof(yearQuestion).trust,"synthetic-fixture");
  for(const mismatch of [yearQuestion.replace("2023학년도","2023학년도 2학기"),
    yearQuestion.replace("2023학년도","2026학년도"),yearQuestion+" 지금도 같아?",
    yearQuestion.replace("2023학년도","2학기"),yearQuestion.replace("대학생활 가이드북","그 자료")]){
    assert.equal(proof(mismatch).state,"outside-scope",mismatch);
  }
  const index=makeOfflineEvidenceBatch([approval],worker);
  await index.batch([{kind:"pdf",approvedId:approval.id,bytes}],signal);
  const scope={publisher:"남서울대학교",kind:"student-life-guide",year:2023};
  assert.equal(index.query({...input(yearQuestion),scope}).state,"archived-evidence");
  assert.equal(index.query({...input(yearQuestion),scope:{...scope,semester:2}}).state,"outside-scope");
  assert.throws(()=>makePublisherEditionLane([{...approval,title:"2023학년도 대학생활 안내"}],worker),/invalid/);
});


test("annual guide: standalone/contradictory terms and unbound cohorts cannot become verified evidence",async()=>{
  const yearTitle="2023학년도 대학생활 가이드북", row="최초 신청 마감: 2023년 4월 4일 16:30";
  const bytes=sample([yearTitle,row]), a=approve(bytes,{id:"toy-unqualified-annual-2023",title:yearTitle,
    year:2023,kind:"student-life-guide",semester:undefined});
  const lane=makePublisherEditionLane([a],worker), receipt=await lane.importEdition(a.id,bytes,signal);
  assert.equal(receipt.state,"verified-edition");
  const index=makeOfflineEvidenceBatch([a],worker);
  await index.batch([{kind:"pdf",approvedId:a.id,bytes}],signal);
  const scope={publisher:"남서울대학교",kind:"student-life-guide",year:2023};
  for(const question of [
    "2023학년도 대학생활 가이드북에서 2학기 최초 신청 마감은 몇 시였어?",
    "2023학년도 1학기, 2023학년도 2학기 대학생활 가이드북에서 최초 신청 마감은 몇 시였어?",
    "2023학년도 대학생활 가이드북에서 2023-2 최초 신청 마감은 몇 시였어?",
    "2023학년도 신입생 대학생활 가이드북에서 최초 신청 마감은 몇 시였어?",
    "2023학년도 편입생 대학생활 가이드북에서 최초 신청 마감은 몇 시였어?",
    "2023학년도 신·편입생 대학생활 가이드북에서 최초 신청 마감은 몇 시였어?",
    "2023학년도 대학생활 가이드북에서 23학번의 최초 신청 마감은 몇 시였어?",
    "2023년 대학생활 가이드북에서 최초 신청 마감은 몇 시였어?",
  ]){
    const input={mode:"fixed-edition",question};
    assert.deepEqual(lane.cite(receipt.receipt,input,{page:2,quote:row}),{state:"outside-scope"},question);
    assert.deepEqual(index.query({...input,scope}),{state:"outside-scope"},question);
  }
  for(const title of [
    "2023학년도 신입생 대학생활 가이드북","2023학년도 편입생 대학생활 가이드북",
    "2023학년도 신·편입생 대학생활 가이드북","2023학년도 대학생활 가이드북 2학기",
    "2023학년도 1학기 2학기 대학생활 가이드북","2023학년도 2026학년도 대학생활 가이드북",
  ]){
    assert.throws(()=>makePublisherEditionLane([{...a,title}],worker),/invalid/,title);
  }
});

const windowScope={mode:"fixed-edition",publisher:"남서울대학교",kind:"course-registration-guide",year:2025,semester:2};
const windowRequest=(start,end,scope=windowScope)=>({scope,start,end});
test("bounded PDF window: original >8 MiB and 58 pages preserves early and late physical pages without full-edition claims",async()=>{
  const {makePublisherWindowReader}=await import("../scripts/publisher-window.mts");
  const leaves=Array.from({length:58},()=>"다른 쪽 안내");
  leaves[0]=title;
  leaves[3]=wrongRole;
  leaves[49]=deadline;
  leaves[50]=""; // image-only or empty page is opaque without OCR.
  leaves[55]=other;
  const bytes=sample(leaves,8*1024*1024+2000), a=approve(bytes);
  assert.ok(bytes.byteLength>8*1024*1024);
  const limited=await makePublisherEditionLane([a],worker).importEdition(a.id,bytes,signal);
  assert.deepEqual(limited,{state:"coverage-limited"});
  const compact=sample(leaves);
  assert.deepEqual(await makePublisherEditionLane([approve(compact)],worker).importEdition(a.id,compact,signal),
    {state:"coverage-limited",pageCount:58});
  const dev=makePublisherWindowReader([a]);
  const early=await dev.readWindow(a.id,bytes,windowRequest(4,4),signal);
  const late=await dev.readWindow(a.id,bytes,windowRequest(50,51),signal);
  assert.equal(early.state,"partial-window",JSON.stringify(early));
  assert.equal(late.state,"partial-window",JSON.stringify(late));
  assert.deepEqual(late.receipt.pages,[{page:50,state:"text"},{page:51,state:"opaque"}]);
  assert.deepEqual([early.receipt.physicalPageCount,late.receipt.physicalPageCount,late.receipt.inspectedWindow,
      late.receipt.wholeDocumentClaims,late.receipt.currentPolicy,late.receipt.sha256],
    [58,58,{start:50,end:51},"disabled","unverified",a.sha256]);
  // The cover was checked but is not published outside the requested window.
  for(const page of [1,49,51,56])assert.equal(dev.excerpt(late.receipt,{page,quote:deadline}).state,"page-unavailable");
  assert.equal(dev.excerpt(early.receipt,{page:4,quote:wrongRole}).physicalPage,4);
  const literal=dev.excerpt(late.receipt,{page:50,quote:deadline});
  assert.deepEqual([literal.state,literal.physicalPage,literal.literal,literal.pdf,literal.publisherNotice,literal.sha256,
    literal.coverage,literal.trust,literal.wholeDocumentClaims],
    ["page-excerpt",50,deadline,a.pdf,a.parent,a.sha256,"partial-page-window","synthetic-fixture","disabled"]);
  assert.equal(dev.excerpt({...late.receipt},{page:50,quote:deadline}).state,"unverified-window");
  assert.equal(dev.excerpt(late.receipt,{page:50,quote:other}).state,"not-literal");
  // The different later value can exist in another window. There is no
  // method to merge these observations into a selected or "only" answer.
  const different=await dev.readWindow(a.id,bytes,windowRequest(56,56),signal);
  assert.equal(different.state,"partial-window");
  assert.equal(dev.excerpt(different.receipt,{page:56,quote:other}).literal,other);
  assert.equal("value" in literal,false);
  assert.equal("cite" in dev,false);
  assert.equal((await dev.readWindow(a.id,bytes,windowRequest(50,50),signal)).state,"session-limit");
});

test("bounded PDF window: identity, length, invalid bounds, actual out-of-range, and deadline all fail closed",async()=>{
  const {makePublisherWindowReader,publisherWindowLimits}=await import("../scripts/publisher-window.mts");
  const bytes=sample([title,deadline]), a=approve(bytes), dev=makePublisherWindowReader([a]);
  for(const [id,data,req,expected] of [
    ["unknown-original",bytes,windowRequest(2,2),"unapproved"],
    [a.id,sample([title,other]),windowRequest(2,2),"content-mismatch"],
    [a.id,new Uint8Array(publisherWindowLimits.fileBytes+1),windowRequest(2,2),"file-limit"],
    [a.id,bytes,windowRequest(2,1),"invalid-window"],
    [a.id,bytes,windowRequest(0,1),"invalid-window"],
    [a.id,bytes,windowRequest(2,10),"invalid-window"],
    [a.id,bytes,windowRequest(3,3),"out-of-range"],
    [a.id,bytes,windowRequest(2,2,{...windowScope,semester:1}),"outside-scope"],
    [a.id,bytes,windowRequest(2,2,{...windowScope,mode:"current"}),"outside-scope"],
  ])assert.equal((await dev.readWindow(id,data,req,signal)).state,expected);
  assert.equal((await dev.readWindow(a.id,bytes,windowRequest(2,2),AbortSignal.abort())).state,"cancelled");
  const timeout=makePublisherWindowReader([a],{timeoutMs:1});
  assert.deepEqual(await timeout.readWindow(a.id,bytes,windowRequest(2,2),signal),{state:"timeout"});
  assert.throws(()=>makePublisherWindowReader([{...a,pdf:"https://invalid.example/windows.pdf"}]),/Invalid edition/);
});

test("bounded PDF window: cover and selected page limits do not turn clipped or restricted bytes into excerpts",async()=>{
  const {makePublisherWindowReader}=await import("../scripts/publisher-window.mts");
  const partly=sample([title,Array.from({length:126},()=>"가".repeat(100)).join("\n"),"비밀번호: 임의의 모의 자료",deadline],0,true);
  const a=approve(partly), dev=makePublisherWindowReader([a]);
  const out=await dev.readWindow(a.id,partly,windowRequest(2,4),signal);
  assert.equal(out.state,"partial-window",JSON.stringify(out));
  assert.deepEqual(out.receipt.pages,[{page:2,state:"page-limit"},{page:3,state:"restricted"},{page:4,state:"text"}]);
  assert.equal(dev.excerpt(out.receipt,{page:2,quote:"가"}).state,"page-unavailable");
  assert.equal(dev.excerpt(out.receipt,{page:3,quote:"모의 자료"}).state,"page-unavailable");
  const mismatch=sample(["관계없는 표지",deadline]), wrong=approve(mismatch);
  assert.equal((await makePublisherWindowReader([wrong]).readWindow(wrong.id,mismatch,windowRequest(2,2),signal)).state,
    "cover-mismatch");
  const opaque=sample(["",deadline]), noCover=approve(opaque);
  assert.equal((await makePublisherWindowReader([noCover]).readWindow(noCover.id,opaque,windowRequest(2,2),signal)).state,
    "cover-unverified");
});

test("bounded PDF window: discarded pages consume the cumulative character budget",async()=>{
  const {makePublisherWindowReader}=await import("../scripts/publisher-window.mts");
  const long=Array.from({length:126},()=>"가".repeat(100)).join("\n");
  const bytes=sample([title,long,long,long,long,deadline],0,true), a=approve(bytes);
  const dev=makePublisherWindowReader([a]);
  const res=await dev.readWindow(a.id,bytes,windowRequest(2,6),signal);
  assert.equal(res.state,"partial-window",JSON.stringify(res));
  assert.deepEqual(res.receipt.pages.map(p=>p.state),["page-limit","page-limit","page-limit","window-limit","window-limit"]);
  assert.equal(dev.excerpt(res.receipt,{page:6,quote:deadline}).state,"page-unavailable");
});

const tableSection="신청자 분류별 일정표", tableClose="기타 유의사항";
const tableHeaders=["구분","입실 시각","집결 장소"];
const tableKeys=["가반","나반"];
const tableSelector=(page=2,headers=tableHeaders)=>({page,section:tableSection,closing:tableClose,headers,rowKeys:tableKeys,rowKey:tableKeys[0]});
const tableRuns=(headers=tableHeaders)=>{
  const anchors=[24,190,380];
  const line=(y,texts)=>texts.map((text,i)=>({x:anchors[i],y,text}));
  // PDF content stream order intentionally alternates columns; x/y, not
  // the adjacent flattened string, is the witness. Each content cell is local.
  return [
    ...line(700,[tableSection]),...line(670,headers),...line(640,["가반","16:20","서쪽 강의실"].slice(0,headers.length)).reverse(),
    ...line(610,["나반","18:45","동쪽 강의실"].slice(0,headers.length)),...line(580,[tableClose]),
  ];
};
async function tableObservation(runs,pick=tableSelector(),tablePage=2){
  const {makePublisherWindowReader}=await import("../scripts/publisher-window.mts");
  const bytes=sample([title,runs]), a=approve(bytes), reader=makePublisherWindowReader([a]);
  const out=await reader.readWindow(a.id,bytes,{...windowRequest(2,2),tablePage},signal);
  assert.equal(out.state,"partial-window",JSON.stringify(out));
  return {out,a,reader,proof:reader.tableRow(out.receipt,pick)};
}
test("publisher PDF table: real two/three-column rows pin exact headers and literals to original physical page",async()=>{
  const {out,a,reader,proof}=await tableObservation(tableRuns());
  assert.deepEqual([proof.state,proof.physicalPage,proof.section,proof.rowKey,proof.sha256,proof.trust,
    proof.wholeDocumentClaims,proof.currentPolicy],
    ["positioned-row-observation",2,tableSection,"가반",a.sha256,"synthetic-fixture","disabled","unverified"]);
  assert.deepEqual(proof.cells.map(({header,literal})=>[header,literal]),[["입실 시각","16:20"],["집결 장소","서쪽 강의실"]]);
  const other=reader.tableRow(out.receipt,{...tableSelector(),rowKey:"나반"});
  assert.deepEqual(other.cells.map(({header,literal})=>[header,literal]),[["입실 시각","18:45"],["집결 장소","동쪽 강의실"]]);
  assert.equal(reader.tableRow({...out.receipt},tableSelector()).state,"unverified-window");
  assert.equal(reader.tableRow(out.receipt,{...tableSelector(),page:1}).state,"layout-unavailable");
  assert.equal(reader.tableRow(out.receipt,tableSelector(2,["구분","집결 장소","입실 시각"])).state,"ambiguous-table");
  assert.equal(reader.tableRow(out.receipt,{...tableSelector(),rowKey:"가반 서쪽 강의실"}).state,"ambiguous-table");
  const two=tableHeaders.slice(0,2), short=await tableObservation(tableRuns(two),tableSelector(2,two));
  assert.deepEqual(short.proof.cells.map(({header,literal})=>[header,literal]),[["입실 시각","16:20"]]);
});

test("publisher PDF table: reject neighbor placement, duplicate headers, wrapping, overlap, and missing cells",async()=>{
  const moved=tableRuns().map(r=>r.text==="서쪽 강의실"?{...r,y:610}:r);
  const duplicate=tableRuns(["구분","입실 시각","입실 시각"]);
  const missing=tableRuns().filter(r=>r.text!=="18:45");
  const wrapped=tableRuns().map(r=>r.text==="서쪽 강의실"?{...r,y:634}:r);
  const merged=tableRuns().filter(r=>r.text!=="16:20").map(r=>
    r.text==="서쪽 강의실"?{...r,x:190,text:"16:20 서쪽 강의실"}:r);
  const overlapping=tableRuns().map(r=>r.text==="서쪽 강의실"?{...r,x:191}:r);
  for(const bad of [moved,duplicate,missing,wrapped,merged,overlapping]){
    const {proof}=await tableObservation(bad);
    assert.deepEqual(proof,{state:"ambiguous-table"});
  }
  // A whole native page with no position request still permits a page
  // excerpt (when literal) but is never a table proof.
  const bytes=sample([title,tableRuns()]), a=approve(bytes);
  const {makePublisherWindowReader}=await import("../scripts/publisher-window.mts");
  const reader=makePublisherWindowReader([a]);
  const out=await reader.readWindow(a.id,bytes,windowRequest(2,2),signal);
  assert.equal(out.state,"partial-window");
  assert.equal(reader.tableRow(out.receipt,tableSelector()).state,"layout-unavailable");
});

async function syntheticKoreanImage(lines){
  const {createCanvas,GlobalFonts}=await import("@napi-rs/canvas");
  // Use only a local installed Korean font; no font is fetched or bundled in
  // this fixture. These are ordinary system fonts on test cloud/Windows.
  const font=process.platform==="win32"?
    join(process.env.WINDIR??"C:/Windows","Fonts","malgunbd.ttf"):
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc";
  assert.ok(existsSync(font),"Install a local Korean font before verifying synthetic OCR");
  assert.ok(GlobalFonts.registerFromPath(font,"SyntheticKoreanCover"));
  const canvas=createCanvas(1450,1000),ctx=canvas.getContext("2d");
  ctx.fillStyle="white";ctx.fillRect(0,0,1450,1000);
  ctx.fillStyle="black";ctx.font="72px SyntheticKoreanCover";
  for(let i=0;i<lines.length;i++)ctx.fillText(lines[i],115,350+i*160);
  return canvas.toBuffer("image/jpeg");
}
async function syntheticRasterPdf(lines){
  const image=await syntheticKoreanImage(lines);
  const ascii=value=>Buffer.from(value,"ascii");
  const raster=ascii("q 580 0 0 400 0 0 cm /Im0 Do Q");
  const objects=[
    ascii("<< /Type /Catalog /Pages 2 0 R >>"),
    ascii("<< /Type /Pages /Count 1 /Kids [3 0 R] >>"),
    ascii("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 580 400] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>"),
    Buffer.concat([ascii("<< /Length "+raster.length+" >>\nstream\n"),raster,ascii("\nendstream")]),
    Buffer.concat([ascii("<< /Type /XObject /Subtype /Image /Width 1450 /Height 1000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+image.length+" >>\nstream\n"),image,ascii("\nendstream")]),
  ];
  const pieces=[ascii("%PDF-1.4\n")], offsets=[];
  let offset=pieces[0].length;
  for(const [i,value] of objects.entries()){
    offsets.push(offset);
    const object=Buffer.concat([ascii((i+1)+" 0 obj\n"),value,ascii("\nendobj\n")]);
    pieces.push(object);offset+=object.length;
  }
  pieces.push(ascii("xref\n0 "+(offsets.length+1)+"\n0000000000 65535 f \n"+
    offsets.map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+
    "trailer\n<< /Size "+(offsets.length+1)+" /Root 1 0 R >>\nstartxref\n"+offset+"\n%%EOF\n"));
  return Buffer.concat(pieces);
}

test("offline Korean OCR cover: exact pinned image-only edition corroborates but never becomes evidence",async()=>{
  const {makeOcrCoverObservation}=await import("../scripts/publisher-cover-observation.mts");
  const yearTitle="2023학년도 대학생활 가이드북";
  const pdf=await syntheticRasterPdf([yearTitle]), a=approve(pdf,{title:yearTitle,kind:"student-life-guide",year:2023,semester:undefined});
  const window=await (await import("../scripts/publisher-window.mts")).makePublisherWindowReader([a]).readWindow(a.id,pdf,
    windowRequest(1,1,{...windowScope,kind:"student-life-guide",year:2023,semester:undefined}),signal);
  assert.equal(window.state,"cover-unverified");
  const ocr=makeOcrCoverObservation(a,14_000);
  const out=await ocr.observe(a.id,pdf,signal);
  assert.deepEqual(out,{state:"corroborated",physicalPage:1,kind:"ocr-cover-observation",
    grantsAuthority:false,usableForCitation:false,currentPolicy:"unverified"});
  assert.equal(JSON.stringify(out).includes(yearTitle),false);
  assert.equal(JSON.stringify(out).includes(a.pdf),false);
  assert.equal("cite" in ocr,false);
  assert.equal((await ocr.observe(a.id,pdf,signal)).state,"limit");
});

test("offline Korean OCR cover: an unrelated or contradictory cover, mismatch, over-cap and timeout never grant authority",async()=>{
  const {makeOcrCoverObservation}=await import("../scripts/publisher-cover-observation.mts");
  const yearTitle="2023학년도 대학생활 가이드북", approval=bytes=>approve(bytes,
    {title:yearTitle,kind:"student-life-guide",year:2023,semester:undefined});
  const unrelated=await syntheticRasterPdf(["2026학년도 대학생활 가이드북"]);
  const contradictory=await syntheticRasterPdf([yearTitle,"2026학년도 대학생활 가이드북"]);
  const a=approval(unrelated), observer=makeOcrCoverObservation(a);
  assert.equal((await observer.observe(a.id,contradictory,signal)).state,"content-mismatch");
  assert.equal((await observer.observe(a.id,new Uint8Array(32*1024*1024+1),signal)).state,"file-limit");
  assert.equal((await observer.observe(a.id,unrelated,AbortSignal.abort())).state,"cancelled");
  const result=await observer.observe(a.id,unrelated,signal);
  assert.equal(result.state,"unverified");
  assert.equal(result.usableForCitation,false);
  const b=approval(contradictory);
  assert.equal((await makeOcrCoverObservation(b).observe(b.id,contradictory,signal)).state,"unverified");
  assert.equal((await makeOcrCoverObservation(a,1).observe(a.id,unrelated,signal)).state,"timeout");
});

const nativeAnnualTitle="2023학년도 대학생활 가이드북", nativePublisher="발행기관: 남서울대학교";
const nativeLater="가반 안내: 최초 신청 마감 2023년 4월 4일 16:30";
const witnessPlan=(bytes,changes={})=>{
  const a=approve(bytes,{title:nativeAnnualTitle,kind:"student-life-guide",year:2023,semester:undefined});
  return {version:1,approval:a,witnessPage:4,witnessPublisherLine:nativePublisher,observationPage:25,
    attestation:{kind:"independent-publisher-parent-attachment",publisher:a.publisher,parent:a.parent,pdf:a.pdf,
      sha256:a.sha256,editionTitle:a.title,observedAt:a.observedAt},...changes};
};
const planPin=plan=>{
  const bytes=Buffer.from(JSON.stringify(plan));
  return [bytes,createHash("sha256").update(bytes).digest("hex")];
};
const witnessPages=(override={})=>{
  const pages=Array.from({length:25},()=>"모의 자료");
  pages[0]="";pages[3]=nativeAnnualTitle+"\n"+nativePublisher;pages[24]=nativeLater;
  for(const [page,text] of Object.entries(override))pages[Number(page)-1]=text;
  return pages;
};
test("native pinned interior edition: image-only physical p1 stays opaque, exact native p4 unlocks only pinned synthetic p25",async()=>{
  const {makeNativePublisherWitness,inspectQuarantinedPdfPage}=await import("../scripts/native-publisher-witness.mts");
  const image=await syntheticKoreanImage([nativeAnnualTitle]);
  const bytes=sample(witnessPages(),0,false,image), plan=witnessPlan(bytes), a=plan.approval;
  const standard=await (await import("../scripts/publisher-window.mts")).makePublisherWindowReader([a]).readWindow(a.id,
    bytes,windowRequest(4,4,{...windowScope,kind:"student-life-guide",year:2023,semester:undefined}),signal);
  assert.equal(standard.state,"cover-unverified");
  const dev=makeNativePublisherWitness(...planPin(plan));
  const outcome=await dev.verify(bytes,signal);
  assert.equal(outcome.state,"native-witness",JSON.stringify(outcome));
  const {receipt}=outcome;
  assert.deepEqual([receipt.physicalWitnessPage,receipt.pageCount,receipt.trust,receipt.currentPolicy,receipt.originalDigest],
    [4,25,"synthetic-fixture","unverified",a.sha256]);
  assert.equal((await dev.observe({...receipt},bytes,nativeLater,signal)).state,"unapproved");
  const altered=sample(witnessPages({25:"다른 모의 자료"}),0,false,image);
  assert.equal((await dev.observe(receipt,altered,nativeLater,signal)).state,"content-mismatch");
  const later=await dev.observe(receipt,bytes,nativeLater,signal);
  assert.deepEqual([later.state,later.physicalPage,later.literal,later.publisherNotice,later.pdf,later.wholeDocumentClaims],
    ["archived-page-observation",25,nativeLater,a.parent,a.pdf,"disabled"]);

  const quarantine=await inspectQuarantinedPdfPage(bytes,a.sha256,25,signal);
  assert.equal(quarantine.state,"quarantined-format-only");
  assert.equal(quarantine.officialAuthority,false);
  assert.ok(quarantine.positionedRuns>0);
  assert.equal(JSON.stringify(quarantine).includes(nativeLater),false);
  assert.equal(JSON.stringify(quarantine).includes(a.pdf),false);
  assert.equal((await dev.observe(quarantine,bytes,nativeLater,signal)).state,"unapproved");
});

test("native pinned interior edition: refuse missing/wrong independent parent, page, title, publisher, revision and contradictory native cover",async()=>{
  const {makeNativePublisherWitness}=await import("../scripts/native-publisher-witness.mts");
  const image=await syntheticKoreanImage([nativeAnnualTitle]);
  const defaultBytes=sample(witnessPages(),0,false,image), plan=witnessPlan(defaultBytes);
  assert.throws(()=>makeNativePublisherWitness(planPin(plan)[0],"0".repeat(64)),/pin/);
  const missing={...plan};delete missing.attestation;
  assert.throws(()=>makeNativePublisherWitness(...planPin(missing)));
  assert.throws(()=>makeNativePublisherWitness(...planPin({...plan,attestation:{...plan.attestation,
    parent:"https://wrong.example/not-an-attested-parent"}})),/publisher association/);
  const wrongPage=makeNativePublisherWitness(...planPin({...plan,witnessPage:7}));
  assert.equal((await wrongPage.verify(defaultBytes,signal)).state,"witness-unverified");
  const revised=sample(witnessPages({4:nativeAnnualTitle+" 정정본\n"+nativePublisher}),0,false,image);
  assert.equal((await makeNativePublisherWitness(...planPin(plan)).verify(revised,signal)).state,"content-mismatch");
  assert.equal((await makeNativePublisherWitness(...planPin(witnessPlan(revised))).verify(revised,signal)).state,"witness-unverified");
  for(const [text,expected] of [
    ["2026학년도 대학생활 가이드북\n"+nativePublisher,"witness-unverified"],
    [nativeAnnualTitle+"\n발행기관: 다른대학교","witness-unverified"],
    [nativeAnnualTitle+"\n2023학년도 신입생 대학생활 가이드북\n"+nativePublisher,"witness-unverified"],
    [nativeAnnualTitle+"\n"+nativePublisher+"\n발행기관: 다른대학교","witness-unverified"],
  ]){
    const bytes=sample(witnessPages({4:text}),0,false,image);
    assert.equal((await makeNativePublisherWitness(...planPin(witnessPlan(bytes))).verify(bytes,signal)).state,expected);
  }
  const coverConflict=sample(witnessPages({1:"2026학년도 대학생활 가이드북"}));
  assert.equal((await makeNativePublisherWitness(...planPin(witnessPlan(coverConflict))).verify(coverConflict,signal)).state,
    "cover-conflict");
});
