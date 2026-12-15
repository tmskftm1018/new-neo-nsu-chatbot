import { useEffect, useState } from "react";
import type { HistoryItem, ResearchStats } from "../contracts.ts";
import { followUps, threadOf } from "../conversation.ts";
import { departments } from "../nsu-departments.ts";
import { deadlineEvent, shareText } from "./share.ts";
import { Icon } from "./Icon.tsx";

export function Progress() {
  const [stats, setStats] = useState<ResearchStats | null>(null);
  useEffect(() => {
    let stopped = false;
    let id: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await window.contextLens.progress();
        if (!stopped && data.ok) setStats(data.value);
      } catch {
        /* A running older local server may not expose progress yet. */
      }
      if (!stopped) id = setTimeout(refresh, 1100);
    }
    id = setTimeout(refresh, 350);
    return () => {
      stopped = true;
      clearTimeout(id);
    };
  }, []);
  return (
    <div className="research-progress">
      <span role="status">{stats?.stage ?? "요청을 처리하고 있어요"}…</span>
      {stats && (
        <small>
          {Math.floor(stats.elapsed / 1000)}초{stats.pages > 0 && " · 학교 자료 " + stats.pages + "건"}
        </small>
      )}
    </div>
  );
}

export function QuestionHeader({
  item,
  history,
  select,
}: {
  item: HistoryItem;
  history: HistoryItem[];
  select: (item: HistoryItem) => void;
}) {
  if (!item.turn) return null;
  const previous = threadOf(item, history).slice(0, -1);
  return (
    <section className="question-header" aria-label="질문">
      {previous.length > 0 && (
        <details>
          <summary>앞선 질문 {previous.length}개</summary>
          {previous.map((row) => (
            <button key={row.id} onClick={() => select(row)}>
              {row.turn?.question ?? row.result.title}
            </button>
          ))}
        </details>
      )}
      <p>{item.turn.question}</p>
      {item.turn.resolved !== item.turn.question && <small>검색한 내용 · {item.turn.resolved}</small>}
    </section>
  );
}

export function AnswerTools({
  item,
  prepare,
  busy,
}: {
  item: HistoryItem;
  prepare: (text: string, independent?: boolean) => void;
  busy: boolean;
}) {
  const [copy, setCopy] = useState("");
  const [fallback, setFallback] = useState("");
  const next = followUps(item);
  const stats = item.stats;
  const event = item.result.kind === "notice" && deadlineEvent(item.result, item.id);
  async function copyAnswer() {
    const value = shareText(item);
    try {
      await navigator.clipboard.writeText(value);
      setCopy("복사했어요");
    } catch {
      setFallback(value);
    }
  }
  function download() {
    if (!event) return;
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(new Blob([event], { type: "text/calendar;charset=utf-8" }));
    anchor.download = "New-Neo-마감일.ics";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
  }
  return (
    <section className="answer-tools" aria-label="답변 도구">
      <div className="tool-row">
        <button onClick={copyAnswer}>
          <Icon name="copy" />
          {copy || "답변 복사"}
        </button>
        {event && (
          <button onClick={download}>
            <Icon name="calendar" />
            마감일 저장 (.ics)
          </button>
        )}
        {item.turn && (
          <button disabled={busy} onClick={() => prepare(item.turn!.resolved, true)}>
            <Icon name="refresh"/>다시 검색하기
          </button>
        )}
      </div>
      {fallback && (
        <textarea readOnly autoFocus aria-label="복사할 답변" onFocus={(e) => e.target.select()} value={fallback} />
      )}
      {next.length > 0 && (
        <>
          <h3>이어서 물어보기</h3>
          <div className="tool-row">
            {next.map((q) => (
              <button key={q} disabled={busy} onClick={() => prepare(q)}>
                {q}<Icon name="diagonal"/>
              </button>
            ))}
          </div>
        </>
      )}
      {stats && (
        <details>
          <summary>조사 기록 · {(stats.elapsed / 1000).toFixed(1)}초</summary>
          <p>
            게시판 검색 {stats.boards}회 · 학교 검색으로 읽은 자료 {stats.pages}건
          </p>
          <p>
            Gemini 요청 {stats.modelCalls}회 · Tavily 요청 {stats.webCalls}회
            {stats.tokens && " · 보고된 사용량 " + stats.tokens.toLocaleString() + " 토큰"}
          </p>
          {(stats.embedding || stats.passages) && <p>
            {stats.embedding === "local" ? "키워드 + 로컬 의미 검색" : "키워드 검색"}
            {stats.embedding === "fallback" && " · 의미 검색을 사용할 수 없었어요"}
            {stats.passages !== undefined && " · 검토용 구절 " + stats.passages + "개"}
          </p>}
          {stats.review && stats.review.total>0 && <p>
            AI 초안 {stats.review.total}개 항목 중 {stats.review.kept}개에 근거를 연결했어요.
            {stats.review.filtered > 0 && " " + stats.review.filtered + "개 항목에서 확인되지 않은 내용을 뺐어요."}
          </p>}
          {stats.review && stats.review.filled>0 && <p>빠진 항목 {stats.review.filled}개를 같은 공식 페이지에서 찾아 덧붙였어요.</p>}
          {stats.completion && <p>
            {stats.completion.state==="verified" ? "질문에 필요한 값을 공지 원문과 대조해 추가 AI 호출을 생략했어요."
              : stats.completion.missing>0
              ? "질문에서 빠진 항목 "+stats.completion.missing+"개 중 "+stats.completion.filled+"개를 원문에서 확인했어요."
              : stats.completion.state==="done" ? "AI가 추가로 확인할 항목을 찾지 못했어요."
              : stats.completion.state==="incomplete" && !stats.completion.recovered ? "추가로 확인할 수 있는 답을 찾지 못했어요." : ""}
            {stats.completion.searched && " 학교 게시판을 한 번 더 검색했어요."}
            {stats.completion.state==="stopped" && " 누락 항목 검사를 마치지 못해 확인된 내용만 표시했어요."}
            {stats.completion.recovered && " 공식 공지의 일치하는 문구 "+stats.completion.recovered+"건을 다시 찾아 표시했어요."}
          </p>}
          {stats.timings && <p>학교 답변 준비 {(stats.timings.school/1000).toFixed(1)}초 · 추가 조사 {(stats.timings.agency/1000).toFixed(1)}초
            <br/>전체 시간 중 AI 응답 대기 {(stats.timings.model/1000).toFixed(1)}초{stats.reused ? " · 저장된 공지 재사용 "+stats.reused+"회" : ""}</p>}
          {!!stats.filesSkipped && <p>게시글 본문에서 필요한 항목을 확인해 첨부파일 {stats.filesSkipped}개는 열지 않았어요.</p>}
          {stats.pdfTextOnly && <p>PDF {stats.pdfTextOnly}건에서 텍스트를 검색했어요. 이미지 속 날짜와 자격은 관련 질문을 받을 때 분석해요.</p>}
          {stats.recentRequests!==undefined && <p>마지막 호출 판단 시점 기준 · 이 앱의 최근 60초 요청 {stats.recentRequests}/15회</p>}
          {stats.modelNotice && <p>{stats.modelNotice}</p>}
          {stats.reusedLists && <p>이번 질문에서 확인한 게시판 목록을 {stats.reusedLists}회 다시 활용했어요.</p>}
          {stats.reusedAI && <p>이전 AI 판단 {stats.reusedAI}건을 재사용했어요. 인용은 매번 원문과 대조해요.</p>}
          {stats.external && <p>외부 기관 조사 · {stats.external.decision} · 관련 자료 {stats.external.pages}건</p>}
          {stats.extraSearches?.map((entry,i)=><p key={i}>추가 조사 {i+1} · {entry}</p>)}
        </details>
      )}
    </section>
  );
}

export function StudyContext({ close, apply }: { close: () => void; apply: (text: string) => void }) {
  const now = new Date().getFullYear();
  const [department, setDepartment] = useState("");
  const [year, setYear] = useState("");
  const [grade, setGrade] = useState("");
  const [status, setStatus] = useState("");
  const value = [department, year && year + "년 입학", grade, status].filter(Boolean).join(" ");
  return (
    <div className="overlay">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="study-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (value) apply(value);
        }}
      >
        <h2 id="study-title">질문에 내 조건 추가</h2>
        <p>
          필요한 항목만 골라 주세요. 질문에 포함되어 AI에 전달되고 답변 기록에 남을 수 있어요. 별도 프로필은 저장하지
          않아요.
        </p>
        <label>
          학과
          <select autoFocus value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">선택 안 함</option>
            {[...departments]
              .sort((a, b) => a[1].localeCompare(b[1], "ko"))
              .map(([url, name]) => (
                <option key={url}>{name}</option>
              ))}
          </select>
        </label>
        <label>
          입학연도
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">선택 안 함</option>
            {Array.from({ length: 14 }, (_, i) => (
              <option key={i}>{now + 1 - i}</option>
            ))}
          </select>
        </label>
        <label>
          학년
          <select value={grade} onChange={(e) => setGrade(e.target.value)}>
            <option value="">선택 안 함</option>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n}>{n}학년</option>
            ))}
          </select>
        </label>
        <label>
          재학 상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">선택 안 함</option>
            <option>재학생</option>
            <option>휴학생</option>
            <option>복학 예정</option>
          </select>
        </label>
        <div className="actions">
          <button type="button" onClick={close}>
            취소
          </button>
          <button className="primary" disabled={!value}>
            질문에 추가
          </button>
        </div>
      </form>
    </div>
  );
}
