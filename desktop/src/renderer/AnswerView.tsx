import { useState } from "react";
import { eligibility, scores, verdictLabels } from "../contracts.ts";
import type { CampusInfoResult, Evidence, NoticeResult } from "../contracts.ts";

const stamp = new Intl.DateTimeFormat("ko-KR", {
  month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul",
});
type Choose = (evidence: Evidence) => void;

function emphasis(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) =>
    index % 2 ? <strong key={index}>{part.slice(2, -2)}</strong> : part);
}

function AnswerText({ text }: { text: string }) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const bullet = /^[-*•]\s+/;
  return <div className="answer-copy">{lines.length > 1 && lines.every(line => bullet.test(line)) ?
    <ul>{lines.map((line, index) => <li key={index}>{emphasis(line.replace(bullet, ""))}</li>)}</ul> :
    lines.flatMap(line => {
      const sentences = line.split(/(?<=[가-힣][.!?]|[!?])\s+(?=\S)/);
      const paragraphs: string[] = [];
      for (const sentence of sentences) {
        const last = paragraphs.at(-1);
        if (last && last.length < 105) paragraphs[paragraphs.length - 1] += " " + sentence;
        else paragraphs.push(sentence);
      }
      return paragraphs;
    }).map((paragraph, index) => <p key={index}>{emphasis(paragraph)}</p>)}</div>;
}

function AnswerHeader({ title, checkedAt, scope }: { title: string; checkedAt: string; scope?: string }) {
  return <header className="answer-header">
    <h2>{title}</h2>
    <div className="answer-meta">
      {scope && scope !== title && <span className="answer-scope">{scope}</span>}
      <span>자료 확인 <time dateTime={checkedAt}>{stamp.format(new Date(checkedAt))}</time> (한국 시간)</span>
    </div>
  </header>;
}

function EvidenceButtons({ items, choose }: { items: Evidence[]; choose: Choose }) {
  if (!items.length) return null;
  return <div className="answer-evidence">
    {items.map((evidence, index) => <button key={index} className="evidence-button" onClick={() => choose(evidence)}>
      {evidence.page ? `PDF ${evidence.page}쪽 근거` :
        evidence.extraction === "ocr" ? "공식 이미지 근거" :
          evidence.kind === "user" ? "사용자 제공 근거" : "원문 근거"}
      {items.length > 1 && <span className="evidence-label">{evidence.title}</span>}
    </button>)}
  </div>;
}

const dateParts = /^(\d{4}년\s+\d{1,2}월\s+\d{1,2}일)(?:\s*(?:·\s*)?(\d{1,2}:\d{2}|시각 미표기))?$/;

function DateValue({ text }: { text: string }) {
  const match = dateParts.exec(text.trim());
  return match ? <div className="date-value">
    <strong>{match[1]}</strong>
    {match[2] && <span data-missing={match[2] === "시각 미표기" ? "" : undefined}>{match[2]}</span>}
  </div> : <AnswerText text={text} />;
}

const visibleNote = /확정하지 못했어요|보류했어요|상대 날짜를 확인할 수 없어요|원래 게시일이 없어서/;

function AnswerNotes({ notes, primary }: { notes: string[]; primary?: boolean }) {
  const visible = primary ? notes : notes.filter(note => visibleNote.test(note));
  return visible.length ? <div className="answer-notice">{visible.map((note, index) => <p key={index}>{note}</p>)}</div> : null;
}

function ResearchDetails({ notes }: { notes: string[] }) {
  const details = notes.filter(note => !visibleNote.test(note));
  return details.length > 0 && <details className="answer-details">
    <summary>조사 세부 정보 <span>{details.length}개</span></summary>
    <ul>{details.map((note, index) => <li key={index}>{note}</li>)}</ul>
  </details>;
}

function Conditions({ result, choose }: { result: NoticeResult; choose: Choose }) {
  const [enrolled, setEnrolled] = useState("");
  const [year, setYear] = useState("");
  if (!result.conditions.length) return null;
  const label = eligibility(result.conditions, { enrolled: enrolled ? enrolled === "yes" : undefined, year: year ? Number(year) : undefined });
  return <section className="answer-conditions">
    <div className="card-heading"><h3>내 신청 조건</h3><span className="tag">{label}</span></div>
    <div className="condition-grid">
      {result.conditions.some(condition => condition.kind === "enrolled") && <label>현재 재학 중인가요?<select value={enrolled} onChange={event => setEnrolled(event.target.value)}><option value="">선택</option><option value="yes">예</option><option value="no">아니요</option></select></label>}
      {result.conditions.some(condition => condition.kind === "year") && <label>현재 학년<select value={year} onChange={event => setYear(event.target.value)}><option value="">선택</option>{[1, 2, 3, 4, 5, 6].map(row => <option key={row} value={row}>{row}학년</option>)}</select></label>}
    </div>
    <EvidenceButtons items={result.conditions.map(condition => condition.evidence)} choose={choose} />
  </section>;
}

export function NoticeAnswer({ result, choose, open }: { result: NoticeResult; choose: Choose; open: (url: string) => void }) {
  const score = scores(result.items);
  const schedule = result.schedule;
  const hasAnswer = Boolean(schedule || result.items.length);
  return <section className="results answer-view" aria-label="공지 확인 결과">
    <AnswerHeader title={result.title} checkedAt={result.checkedAt} />
    <AnswerNotes notes={result.notes} primary={!hasAnswer} />
    {schedule && <section className="answer-surface notice-period">
      <div className="answer-schedule-heading"><h3>신청 기간</h3>
        <span className="tag" data-tone={schedule.status === "접수 기간" ? "green" : schedule.status === "접수 종료" ? undefined : "amber"}>{schedule.status}</span>
      </div>
      {(schedule.start || schedule.end) && <dl className="answer-dates">
        <div><dt>시작</dt><dd><DateValue text={schedule.start ?? "미확인"} /></dd></div>
        <div><dt>마감</dt><dd><DateValue text={schedule.end ?? "미확인"} /></dd></div>
      </dl>}
      {schedule.revision && <p className="answer-revision">{schedule.revision}</p>}
      <EvidenceButtons items={schedule.evidence} choose={choose} />
    </section>}
    {!hasAnswer && <p className="answer-empty">확인할 조건을 찾지 못했어요. 공고명이나 확인하고 싶은 내용을 덧붙여 주세요.</p>}
    {result.items.length > 0 && <div className="answer-surface answer-rows">
      {result.items.map(item => <article className="answer-row" key={item.id}>
        <div className="card-heading">
          <h3>{item.label}</h3>
          <span className="tag" data-tone={item.status === "supported" ? "green" : item.status === "contradicted" || item.status === "conflict" ? "red" : "amber"}>{verdictLabels[item.status]}</span>
        </div>
        <AnswerText text={item.reason || item.claim} />
        <EvidenceButtons items={item.evidence} choose={choose} />
        {item.reason && item.claim && item.claim !== item.reason && <details className="answer-claim">
          <summary>검토한 내용</summary><p>{item.claim}</p>
        </details>}
      </article>)}
    </div>}
    <Conditions result={result} choose={choose} />
    {result.applyUrl && <button className="primary answer-apply" onClick={() => open(result.applyUrl!)}>공식 신청 경로 ↗</button>}
    {result.items.length > 0 && <dl className="answer-metrics">
      <div><dt>근거 일치율</dt><dd>{score.matched === null ? "판단 보류" : score.matched + "%"}</dd></div>
      <div><dt>전체 항목 확인 범위</dt><dd>{score.coverage}%</dd></div>
    </dl>}
    {hasAnswer && <ResearchDetails notes={result.notes} />}
  </section>;
}

export function CampusAnswer({ result, choose, open, followUp }: {
  result: CampusInfoResult; choose: Choose; open: (url: string, page?: number) => void; followUp: () => void;
}) {
  const { sections, format } = result;
  const isDates = format === "schedule" && sections.length === 2 && sections.every(section => dateParts.test(section.text.trim()));
  const evidenceForDates = isDates ? [...new Map(sections.flatMap(section => section.evidence)
    .map(item => [JSON.stringify([item.kind, item.title, item.url, item.page, item.quote]), item])).values()] : [];
  const List = format === "steps" ? "ol" : "ul";
  const sectionBody = (section: CampusInfoResult["sections"][number]) => <>
    <AnswerText text={section.text} />
    <EvidenceButtons items={section.evidence} choose={choose} />
  </>;

  return <section className="results answer-view" aria-label="학교 질문 답변">
    <AnswerHeader title={result.title} checkedAt={result.checkedAt} scope={result.scopeLabel} />
    <AnswerNotes notes={result.notes} primary={!sections.length} />
    {isDates ? <div className="answer-surface">
      <dl className="answer-dates">{sections.map((section, index) => <div key={index}>
        <dt>{section.heading}</dt><dd><DateValue text={section.text} /></dd>
      </div>)}</dl>
      <EvidenceButtons items={evidenceForDates} choose={choose} />
    </div> : sections.length > 0 && (format === "steps" || format === "list" ?
      <List className={`answer-surface answer-list ${format === "steps" ? "answer-steps" : ""}`}>{sections.map((section, index) => <li key={index} className="answer-row">
        <h3>{section.heading}</h3>{sectionBody(section)}
      </li>)}</List> :
      <div className={format === "comparison" && sections.length > 1 ? "answer-comparison" : "answer-surface answer-rows"}>
        {sections.map((section, index) => <article className="answer-row" key={index}><h3>{section.heading}</h3>{sectionBody(section)}</article>)}
      </div>)}
    {result.followUp && <div className="answer-followup">
      <p>{result.followUp}</p><button onClick={followUp}>정보 더하기</button>
    </div>}
    {!sections.length && !result.notes.length && !result.followUp && !result.guidePages?.length && <p className="answer-empty">확인된 답변이 없어요.</p>}
    {!!result.guidePages?.length && <section className="answer-surface answer-guide-pages" aria-label="모집요강 주요 쪽">
      <h3>모집요강 주요 쪽</h3>
      <ul>{result.guidePages.map(({ title, url, page, pdf }) => <li key={`${url}:${page}:${title}`}>
        <button onClick={() => open(url, pdf ? page : undefined)}>
          <span>{title}</span><span>{pdf ? "" : "목차 "}{page}쪽 ↗</span>
        </button>
      </li>)}</ul>
    </section>}
    {result.sources.length > 0 && <details className="answer-details answer-sources">
      <summary>확인한 공식 자료 <span>{result.sources.length}건</span></summary>
      <ul>{result.sources.map(source => <li key={source.url}><button onClick={() => open(source.url)}>{source.label} ↗</button></li>)}</ul>
    </details>}
    {sections.length > 0 && <ResearchDetails notes={result.notes} />}
  </section>;
}
