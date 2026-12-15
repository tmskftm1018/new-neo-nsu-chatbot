import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {makeOfflineAcquisitionPlanner} from "../scripts/offline-acquisition-plan.mts";

const now=Date.parse("2026-10-10T12:00:00Z");
const older="2026-09-17T00:00:00Z",prior="2026-10-09T00:00:00Z",latest="2026-10-10T11:00:00Z";
const officeA={id:"registrar",owner:"https://www.nsu.ac.kr"}, officeB={id:"academic-center",owner:"https://studentlife.nsu.ac.kr"};
const makeSource=(n,office=officeA)=>({sourceId:"fixture-"+n,authority:office.id,owner:office.owner,
  canonical:office.owner+"/?m1=page%25&menu_id=8200"+n+"%25",kind:"public-static-menu",versionKind:"publisher-revision"});
const from=s=>({sourceId:s.sourceId,authority:s.authority,owner:s.owner,canonical:s.canonical});
const version=value=>({kind:"publisher-revision",value});
const seen=(s,r=latest,options={})=>({...from(s),visibility:"public-verified",observedAt:now-30_000,
  version:version(r),...options});
const known=(s,r=latest,options={})=>({...from(s),version:version(r),verifiedAt:now-60_000,
  bodySha256:"b".repeat(64),...options});
const packet=x=>{const b=Buffer.from(JSON.stringify(x));return [b,createHash("sha256").update(b).digest("hex")];};
const fixture=(sources,clock=()=>now)=>{
  const registry={schema:1,authorities:[officeA,officeB],sources}, [bytes,pin]=packet(registry);
  const planner=makeOfflineAcquisitionPlanner(bytes,pin,clock);
  const request=(flags={})=>({schema:1,runId:"approved-simulation",registrySha256:pin,mode:"fresh-review",
    asOf:now,expiresAt:now+120_000,stopAt:"batch",maxAttempts:8,maxPerAuthority:4,
    grants:sources.map(({sourceId,authority})=>({sourceId,authority})),...flags});
  const open=(data,flags={})=>planner.openRun(...packet(request(flags)),data);
  return {bytes,pin,planner,request,open};
};

test("offline acquisition plan: same six approved sources, six eager reads versus three necessary slots",()=>{
  const s=Array.from({length:6},(_,n)=>makeSource(n+1));
  const {open}=fixture(s);
  const observations=s.map(source=>seen(source));
  const history=[known(s[0]),known(s[1]),known(s[2]),known(s[3],prior),
    known(s[4],latest,{verifiedAt:now-750_000})];
  const prepared=open({observations,history});
  assert.equal(prepared.state,"prepared");
  const {run}=prepared;
  // Counterfactual is one read per exact registered, current-looking fixture
  // candidate: no request is sent and this is not a coverage measurement.
  assert.equal(observations.length,6);
  assert.deepEqual(run.sequence.map(r=>[r.sourceId,r.reason]),[
    ["fixture-4","changed-version"],["fixture-6","new-document"],["fixture-5","refresh-stale-body"],
  ]);
  assert.deepEqual(run.audit.filter(r=>r.reason==="unchanged").map(r=>r.sourceId),["fixture-1","fixture-2","fixture-3"]);
  assert.equal(run.audit.find(r=>r.sourceId==="fixture-5").history,"available");
  assert.ok(run.audit.every(r=>r.currentPolicy==="unverified"));
  assert.equal(Object.isFrozen(run.sequence),true);
  assert.equal(Object.isFrozen(run.sequence[0]),true);
  assert.equal(run.trace().physicalAttempts,0);
  assert.equal(JSON.stringify(run.sequence).includes("https:"),false);
  const exact=open({observations:[...observations].reverse(),history:[...history].reverse()});
  assert.equal(exact.run,run);
  assert.equal(open({observations:observations.slice(1),history}).state,"run-input-conflict");
});

test("offline acquisition plan: quarantine aliases, conflicting versions, rolls back, unknown visibility and owner",()=>{
  const s=Array.from({length:9},(_,n)=>makeSource(n+1));
  const alias={...s[0],sourceId:"fixture-alias",canonical:s[0].canonical.replaceAll("%25","")};
  const {open}=fixture([...s,alias]);
  const data={observations:[
    seen(s[0]),seen(alias),seen(s[1]),seen(s[1],prior),seen(s[2],latest,{visibility:"unknown"}),
    seen(s[3],latest,{owner:officeB.owner}),seen(s[4],older),
    seen(s[5],latest,{observedAt:now-600_001}),seen(s[6],latest,{version:undefined}),seen(s[7]),seen(s[8]),
  ],history:[known(s[4],latest),known(s[7],prior),known(s[7],latest)]};
  const result=open(data,{grants:[...s.slice(0,8),alias].map(({sourceId,authority})=>({sourceId,authority}))}).run;
  assert.deepEqual(result.sequence,[]);
  const reasons=new Map(result.audit.map(x=>[x.sourceId,x.reason]));
  const expected=["ambiguous-registration","ambiguous-observation","unverified-visibility","owner-or-identity-mismatch",
    "ambiguous-observation","stale-observation","unknown-version","ambiguous-history","outside-run-scope"];
  for(const [i,reason] of expected.entries())assert.equal(reasons.get(s[i].sourceId),reason);
  assert.equal(reasons.get(alias.sourceId),"ambiguous-registration");
  assert.equal(result.audit.find(x=>x.sourceId===s[4].sourceId).history,"available");

  const same=open({observations:[seen(s[5]),seen(s[5])],history:[]},{runId:"exact-copy-simulation"}).run;
  assert.deepEqual(same.sequence.map(x=>x.sourceId),[s[5].sourceId]); // an identical repeated record is one source
});

test("offline acquisition plan: archive mode preserves history only, no guessed policy or linked transport",()=>{
  const s=makeSource(1), {open}=fixture([s]);
  const history=[known(s,"2026-08-01T00:00:00Z",{verifiedAt:now-60*86_400_000})];
  const archive=open({observations:[],history},{mode:"archive-only"}).run;
  assert.deepEqual(archive.sequence,[]);
  assert.deepEqual([archive.audit[0].reason,archive.audit[0].history,archive.audit[0].currentPolicy],
    ["archive-only","available","unverified"]);
  const scopeMissing=open({observations:[seen(s)],history:[]},{runId:"wrong-authority-run",
    grants:[{sourceId:s.sourceId,authority:officeB.id}]}).run;
  assert.deepEqual([scopeMissing.sequence.length,scopeMissing.audit[0].reason],[0,"owner-or-identity-mismatch"]);
  assert.equal(open({observations:[seen(s)],history:[]},{runId:"wrong-registry-run",registrySha256:"a".repeat(64)}).state,"scope-invalid");
});

test("offline acquisition plan: one physical reservation per immutable slot, failures count and controls stop the batch",()=>{
  const s=[makeSource(1),makeSource(2),makeSource(3,officeB)];
  for(const control of ["auth","captcha","denied","rate-limited"]){
    const {open}=fixture(s);
    const run=open({observations:s.map(x=>seen(x)),history:[]}).run;
    const first=run.reserve();
    assert.equal(first.state,"reserved");
    assert.equal(run.reserve().state,"busy");
    assert.equal(run.finish({...first.reservation},"transport-failure"),false);
    assert.equal(run.finish(first.reservation,"transport-failure"),true);
    assert.equal(run.finish(first.reservation,"simulated-success"),false);
    const second=run.reserve();
    assert.equal(second.state,"reserved");
    assert.equal(run.finish(second.reservation,control),true);
    assert.equal(run.reserve().state,"batch-frozen");
    assert.deepEqual([run.trace().physicalAttempts,run.trace().batchFrozenBy],[2,control]);
    assert.equal(run.trace().reservations[0].outcome,"transport-failure");
  }
});

test("offline acquisition plan: exact approved authority-only freeze, fixed quotas, no alternate or unwatched retry",()=>{
  const s=[makeSource(1,officeB),makeSource(2,officeB),makeSource(3,officeB),makeSource(4),makeSource(5)];
  let clock=now;
  const {open}=fixture(s,()=>clock), input={observations:s.map(x=>seen(x)),history:[]};
  const flags={stopAt:"authority",maxAttempts:3,maxPerAuthority:2};
  const run=open(input,flags).run;
  assert.deepEqual(run.sequence.map(x=>x.sourceId),["fixture-1","fixture-2","fixture-4"]);
  assert.equal(run.audit.filter(x=>x.reason==="quota").length,2);
  const first=run.reserve();
  assert.equal(run.finish(first.reservation,"rate-limited"),true);
  const next=run.reserve();
  assert.equal(next.reservation.sourceId,"fixture-4");
  assert.equal(run.finish(next.reservation,"unreadable"),true);
  assert.equal(run.reserve().state,"no-more-planned");
  assert.deepEqual(run.trace().skippedFrozen,[2]);
  assert.equal(run.trace().physicalAttempts,2);
  assert.equal(open(input,flags).run,run);
  assert.equal(open(input,flags).run.reserve().state,"no-more-planned");
  const pending=open(input,{runId:"short-lived-approval",expiresAt:now+1}).run;
  clock=now+2;
  assert.equal(pending.reserve().state,"expired");
  assert.equal(pending.trace().physicalAttempts,0);
});

test("offline acquisition plan: separate pins and body digest are integrity gates, not asserted authority",()=>{
  const base=makeSource(1);
  const s={...base,canonical:officeA.owner+"/guide/fixture-one",kind:"public-native-html",versionKind:"body-digest"};
  const {planner,request,open}=fixture([s]);
  const [scope]=packet(request());
  assert.throws(()=>planner.openRun(scope,"c".repeat(64),{}),/independent offline pin/);
  const observed={kind:"body-digest",value:"d".repeat(64)};
  const history=known(s,prior,{version:observed,bodySha256:"e".repeat(64)});
  const out=open({observations:[seen(s,latest,{version:observed})],history:[history]}).run;
  assert.deepEqual([out.sequence.length,out.audit[0].reason],[0,"ambiguous-history"]);
});
