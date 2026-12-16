import { useEffect, useRef, useState } from "react";
import type { AutoCommand, AutoStatus } from "../contracts.ts";
import "./auto-notices.css";

const stamp=(at:number)=>new Date(at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});

// The local server can outlive the Edge window. Only an open desktop UI
// sends pulses. Several windows share the same scheduler and quota.
export function AutoNotices({visible,open}:{visible:boolean;open:(url:string)=>void}){
  const [status,setStatus]=useState<AutoStatus>();
  const [error,setError]=useState("");
  const inFlight=useRef(false);
  const [saving,setSaving]=useState(false);
  async function command(cmd:AutoCommand){
    if(inFlight.current&&cmd==="pulse")return;
    inFlight.current=true;
    if(cmd!=="pulse")setSaving(true);
    try{
      const outcome=await window.contextLens.autoNotices(cmd);
      if(outcome.ok){setStatus(outcome.value);setError("");}
      else setError(outcome.message);
    }catch{setError("자동 수집 상태를 불러올 수 없어요.");}
    finally{inFlight.current=false;setSaving(false);}
  }
  const working=status?.phase==="crawl"||status?.phase==="analyze";
  useEffect(()=>{
    void command("pulse");
    const timer=setInterval(()=>void command("pulse"),visible?(working?2500:10000):30000);
    return ()=>clearInterval(timer);
  },[visible,working]);
  if(!visible)return null;
  const s=status;
  return <section className="auto-notices" aria-label="자동 공지 수집과 사전 분석">
    <div className="auto-title"><h3>새 공지 자동 확인</h3>
      <span role="status">{!s?"연결 중":!s.enabled?"일시 중지":s.phase==="crawl"?"수집 중":s.phase==="analyze"?"Gemini 분석 중":"자동 확인 켜짐"}</span>
    </div>
    {error&&<p role="alert">{error}</p>}
    {s&&<>
      <p>7일마다 학사·장학·일반·비교과와 학과 등 공개 게시판 {s.total}곳의 최근 공지를 확인해요. 앱이 닫혀 있으면 다음 실행 때 확인해요.</p>
      <div className="auto-stats">
        <div>최근 공지<strong>{s.recent}건</strong></div>
        <div>분석 대기<strong>{s.queued}건</strong></div>
        <div>분석 완료<strong>{s.done}건</strong></div>
        <div>24시간 AI 요청<strong>{s.used} / {s.limit}회</strong></div>
      </div>
      <p>{s.phase==="crawl"?"주간 수집 중 · "+s.visited+" / "+s.total+"곳":s.last?"최근 확인 "+stamp(s.last)+" · 새로 저장·변경 "+s.changed+"건 · 확인 성공 "+(s.visited-s.failed)+"/"+s.visited+"곳":"첫 확인을 준비하고 있어요."}
      {s.enabled&&s.next>Date.now()&&<><br/>다음 확인 {stamp(s.next)} 예정</>}</p>
      {s.failed>0&&<p>응답하지 않은 게시판 {s.failed}곳은 지금 확인으로 다시 조회할 수 있어요.</p>}
      <div className="auto-controls">
        <label>사전 분석 한도
          <select value={s.limit} disabled={saving} onChange={e=>void command(Number(e.target.value) as AutoCommand)}>
            <option value="0">수집만</option>{[3,6,12].map(n=><option key={n} value={n}>{n}회 / 24시간</option>)}
          </select>
        </label>
        <button disabled={saving} onClick={()=>void command(s.enabled?"pause":"resume")}>{s.enabled?"일시 중지":"자동 확인 재개"}</button>
        <button disabled={!s.enabled||saving||working||s.last+60000>Date.now()} onClick={()=>void command("refresh")}>지금 확인</button>
      </div>
      <p>{s.note||"새 공지와 수정된 공지의 공개 본문에서 Gemini가 핵심 문장을 골라 이 PC에 저장해요."}
        {s.enabled&&s.limit>0&&s.nextAI>Date.now()&&<> 다음 분석 가능 시각은 {stamp(s.nextAI)}이에요.</>}</p>
      {s.previews.length>0&&<div className="auto-list">
        <h4>미리 확인한 원문</h4>
        {s.previews.map(r=><details key={r.url}>
          <summary>{r.title}</summary>
          <p>게시 {r.date.slice(0,10)} · 분석 {stamp(r.analyzed)} · 본문 발췌</p>
          <dl>{r.facts.map(f=><div key={f.quote}><dt>{f.label}</dt><dd>{f.quote}</dd></div>)}</dl>
          <button onClick={()=>open(r.url)}>공식 공지 열기 ↗</button>
        </details>)}
      </div>}
    </>}
  </section>;
}
