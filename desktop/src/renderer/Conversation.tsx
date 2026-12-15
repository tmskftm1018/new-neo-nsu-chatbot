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
