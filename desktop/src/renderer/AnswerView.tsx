import { useState } from "react";
import { relatedGuide, relatedCopy } from "./answer-copy.ts";
import { eligibility, scores } from "../contracts.ts";
import type { AgencyGuide, CampusInfoResult, Evidence, NoticeResult } from "../contracts.ts";

import { allTimesMissing, answerTokens, answerBlocks } from "./answer-layout.ts";
import { Icon } from "./Icon.tsx";
import { compareEndDates, claimCopy, emptyMessage, groupMissing, labels, presentNotes, scheduleCopy, sectionText } from "./answer-copy.ts";

const stamp = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul",
});
type Choose = (evidence: Evidence) => void;

function emphasis(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((part,index)=>
    index%2 ? <strong key={index}>{part.slice(2,-2)}</strong> :
    answerTokens(part).map((token,i)=>token.strong ? <strong className="fact" key={i}>{token.value}</strong> : token.value));
}

function AnswerText({ text }: { text: string }) {
  return <div className="answer-copy">{answerBlocks(text).map((block,k)=>block.list ?
    <ul key={k}>{block.lines.map((line,i)=><li key={i}>{emphasis(line)}</li>)}</ul> :
    block.lines.map((line,i)=><p key={i}>{emphasis(line)}</p>))}</div>;
}

function AgencyAnswer({guide, choose, only}: {guide?: AgencyGuide; choose:Choose; only:boolean}) {
  if (!guide) return null;
  return <section className="answer-surface answer-rows" aria-label="외부 공식 기관 안내">
    <article className="answer-row">
      <div className="card-heading"><h3>{guide.agency} · {guide.field}</h3><span className="tag" data-tone="green">전국 공통 안내</span></div>
      {guide.evidence.map((e,i)=><AnswerText key={i} text={e.quote.replace(/\s+(?=STEP\.?\s*\d+\b)/gi,"\n")}/>)}
      <EvidenceButtons items={guide.evidence} choose={choose}/>
      <p className="period-status">{only?"학교 자료만으로는 확인하기 어려워 담당 기관의 원문을 보여드려요. ":""}남서울대 자체 기준은 학교 공지를 확인해 주세요.</p>
    </article>
  </section>;
}

function AnswerHeader({ title, checkedAt, scope, storedOnly }: { title: string; checkedAt: string; scope?: string; storedOnly?:boolean }) {
  return <header className="answer-header">
    <div className="answer-byline"><Icon name="spark"/>New Neo</div>
    <h2>{title}</h2>
    <div className="answer-meta">
      {scope && scope !== title && <span className="answer-scope">{scope}</span>}
      <span><Icon name="clock"/>{storedOnly?"질문 시각":"자료 확인"} <time dateTime={checkedAt}>{stamp.format(new Date(checkedAt))}</time> (한국 시간)</span>
    </div>
  </header>;
}

function EvidenceButtons({ items, choose }: { items: Evidence[]; choose: Choose }) {
  const unique = [...new Map(items.map(item => [JSON.stringify([item.kind, item.title, item.url, item.publisherUrl,
      item.fileName, item.page, item.locator, item.quote, item.extraction, item.tableRow]), item])).values()];
  if (!unique.length) return null;
  return <div className="answer-evidence">
    {unique.map((evidence, index) => <button key={index} className="evidence-button" title={evidence.title} aria-label={(evidence.page? "PDF "+evidence.page+"쪽 근거 보기" : "근거 보기")+" · "+evidence.title+(unique.length>1?" · "+(index+1):"")} onClick={() => choose(evidence)}>
      <Icon name="page" />
        <span>{evidence.tableRow ? "표 "+evidence.tableRow.table+" · "+evidence.tableRow.row+"행 보기" :
          evidence.page ? `PDF ${evidence.page}쪽 근거 보기` :
        evidence.locator ? "첨부 문서 근거 보기" : evidence.extraction === "ocr" ? "이미지 근거 보기" :
          evidence.kind === "user" ? "보낸 자료 보기" : "근거 보기"}</span>
      {unique.length > 1 && <span className="evidence-label">{index+1}. {evidence.title}</span>}
      <Icon name="next"/>
    </button>)}
  </div>;
}

const dateParts = /^(\d{4}년\s+\d{1,2}월\s+\d{1,2}일)(?:\s*(?:·\s*)?(\d{1,2}:\d{2}|시각 미표기))?$/;

function DateValue({ text, sharedNote }: { text?: string | null; sharedNote?:boolean }) {
  if (!text) return <span className="date-missing">날짜를 확인할 수 없어요.</span>;
  const match = dateParts.exec(text.trim());
  return match ? <div className="date-value">
    <strong>{match[1]}</strong>
    {match[2] && !sharedNote && <span data-missing={match[2] === "시각 미표기" ? "" : undefined}>{match[2] === "시각 미표기" ? "시각 미표기" : match[2]}</span>}
  </div> : <AnswerText text={text} />;
}

function EmptyAnswer({ title, help, items }: { title: string; help: string; items?: NoticeResult["items"] }) {
  return <section className="answer-surface answer-empty">
    <span className="empty-icon"><Icon name="search" /></span>
    <div><h3>{title}</h3>
      {!!items?.length && <p className="missing-fields">{items.map(item => item.label).join(" · ")}</p>}
      <p>{help}</p>
      {!!items?.some(item => item.claim) && <details className="answer-claim">
        <summary>확인하려던 내용</summary>
        {items.map(item => <p key={item.id}>{item.claim}</p>)}
      </details>}
    </div>
  </section>;
}

function AnswerNotes({ notes }: { notes: string[] }) {
  return notes.length ? <div className="answer-notice"><Icon name="info" /><div>
    {notes.map(note => <p key={note}>{note}</p>)}
  </div></div> : null;
}

function Conditions({ result, choose }: { result: NoticeResult; choose: Choose }) {
  const [enrolled, setEnrolled] = useState("");
  const [year, setYear] = useState("");
  if (!result.conditions.length) return null;
  const label = eligibility(result.conditions, { enrolled: enrolled ? enrolled === "yes" : undefined, year: year ? Number(year) : undefined });
  return <section className="answer-conditions">
    <div className="card-heading"><h3>내 신청 조건</h3><span role="status" className="tag" data-tone={label === "확인된 요건 충족" ? "green" : undefined}>
      {label === "추가 확인 필요" ? "아래에서 내 정보를 선택해 주세요" : label === "확인된 요건 충족" ? "확인한 조건에 맞아요" : "확인한 조건과 달라요"}
    </span></div>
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
  const compareDeadlines = schedule?.originalEnd !== undefined;
  const empty = !schedule && (!result.items.length || groupMissing(result.items));
  const checked = result.items.filter(item => item.status !== "unknown" && item.status !== "conflict").length;
  const status = schedule && scheduleCopy(schedule);
  const hasDates = schedule && (schedule.start || schedule.end || schedule.originalEnd);
  const badge = hasDates && status && ["접수 예정", "접수 중", "접수 종료", "마감일 확인"].includes(status);
  const message = empty && !result.agencyGuide ? emptyMessage(result.notes, result.items) : undefined;
  const notes = presentNotes(result.notes, message, schedule);
  const different=result.items.filter(i=>i.status==="contradicted"||i.status==="partial").length;
  const conflicting=result.items.filter(i=>i.status==="conflict").length;
  return <section className="results answer-view" aria-label="공지 확인 결과">
    <AnswerHeader title={result.title} checkedAt={result.checkedAt} />
    <AnswerNotes notes={notes.intro} />
    {message && <EmptyAnswer {...message} items={result.items} />}
    {schedule && <section className="answer-surface notice-period">
      <div className="answer-schedule-heading"><h3>{compareDeadlines ? "신청 마감 변경" : "신청 기간"}</h3>
        {badge && <span className="tag" data-tone={status === "접수 중" ? "green" : undefined}>{status?.startsWith("접수") ? "확인 당시 " : ""}{status}</span>}
      </div>
      {!badge && <p className="schedule-message">{status}</p>}
      {!hasDates && !schedule.evidence.length && <p className="schedule-hint">학년도와 학기를 적거나 공식 공지 링크를 보내 주세요.</p>}
      {hasDates && <dl className="answer-dates">
        <div><dt>{compareDeadlines ? "기존 마감" : "시작"}</dt><dd><DateValue text={compareDeadlines ? schedule.originalEnd : schedule.start} /></dd></div>
        <div><dt>{compareDeadlines ? "변경 후 마감" : "마감"}</dt><dd><DateValue text={schedule.end} /></dd></div>
      </dl>}
      {schedule.revision && <p className="answer-revision">{schedule.revision}</p>}
      <EvidenceButtons items={schedule.evidence} choose={choose} />
    </section>}
    {!empty && result.items.length > 1 && <div className="check-overview">
      <strong>항목별 확인</strong>
      <span>일치 {result.items.filter(i=>i.status==="supported").length}</span>
      {conflicting>0 && <span className="difference">자료 간 차이 {conflicting}</span>}
      {different>0 && <span className="difference">차이 있음 {different}</span>}
      {result.items.some(i=>i.status==="unknown") && <span>확인 어려움 {result.items.filter(i=>i.status==="unknown").length}</span>}
    </div>}
    {!empty && result.items.length > 0 && <div className="answer-surface answer-rows">
      {result.items.map(item => <article className="answer-row" data-verdict={item.status} key={item.id}>
        <div className="card-heading">
          <h3>{item.label}</h3>
          {labels[item.status] && <span className="tag" data-tone={item.status === "supported" ? "green" : item.status === "contradicted" || item.status === "conflict" ? "red" : "amber"}>{labels[item.status]}</span>}
        </div>
        <AnswerText text={claimCopy(item)} />
        {(item.status === "contradicted" || item.status === "partial") && item.claim && item.claim !== item.reason &&
          <p className="compared-claim"><strong>비교한 내용</strong> {item.claim}</p>}
        <EvidenceButtons items={item.evidence} choose={choose} />
        {item.status !== "contradicted" && item.status !== "partial" && item.reason && item.claim && item.claim !== item.reason && <details className="answer-claim">
          <summary>확인하려던 내용</summary><p>{item.claim}</p>
        </details>}
      </article>)}
    </div>}
    <AgencyAnswer guide={result.agencyGuide} choose={choose} only={empty}/>
    <AnswerNotes notes={notes.limits} />
    <Conditions result={result} choose={choose} />
    {result.applyUrl && <button className="primary answer-apply" onClick={() => open(result.applyUrl!)}>공식 신청 경로<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button>}
    {score.matched !== null && <details className="answer-details">
      <summary>전체 {result.items.length}개 항목 중 {checked}개를 원문과 비교했어요</summary>
      <dl className="answer-metrics">
        <div><dt>비교한 항목 중 일치율</dt><dd>{score.matched}%</dd></div>
        <div><dt>전체 항목 중 비교한 비율</dt><dd>{score.coverage}%</dd></div>
      </dl>
      <p>비교한 {checked}개 중 {result.items.filter(item => item.status === "supported").length}개가 원문과 일치해요. 이 비율은 답변이 맞을 확률을 뜻하지 않아요.</p>
    </details>}
  </section>;
}

export function CampusAnswer({ result, choose, open, followUp }: {
  result: CampusInfoResult; choose: Choose; open: (url: string, page?: number) => void; followUp: () => void;
}) {
  const { sections, format } = result;
  const comparison = format === "comparison" && compareEndDates(sections);
  const isDates = format === "schedule" && sections.length === 2 && sections.every(section => dateParts.test(section.text.trim()));
  const sharedTimeNote=Boolean(comparison && allTimesMissing(sections.map(section=>section.period)));
  const evidenceForDates = isDates ? sections.flatMap(section => section.evidence) : [];
  const empty = !sections.length && !result.followUp;
  const related = relatedGuide(result);
  const primary = related ?? (result.sources.length === 1 && sections.length && /안내|가이드/.test(result.sources[0].label)
    && sections.every(s => s.evidence.some(e => (e.publisherUrl ?? e.url) === result.sources[0].url)) ? result.sources[0] : undefined);
  const remaining = result.sources.filter(s => s.url !== primary?.url);
  const message = related ? relatedCopy : empty && !result.agencyGuide ? emptyMessage(result.notes) : undefined;
  const notes = presentNotes(related ? result.notes.filter(n => !n.startsWith("공식 원문으로 확인하지 못한 항목")) : result.notes, message);
  const agencyFirst = Boolean(result.agencyGuide && sections.length && sections.every(s=>s.heading==="공식 이미지 안내"));
  const List = format === "steps" ? "ol" : "ul";
  const sectionBody = (section: CampusInfoResult["sections"][number]) => <>
    {section.period ? <>
      <dl className="answer-dates period-dates">
        <div><dt>신청 시작</dt><dd><DateValue text={section.period.start} sharedNote={sharedTimeNote} /></dd></div>
        <div><dt>신청 마감</dt><dd><DateValue text={section.period.end} sharedNote={sharedTimeNote} /></dd></div>
      </dl>
      <p className="period-status">{/^접수 (예정|기간|종료|중)$/.test(section.period.status) && "확인 당시 "}{scheduleCopy({...section.period, evidence:section.evidence})}
        {section.period.revision && " · " + section.period.revision}</p>
    </> : <AnswerText text={result.title === "최근 공지" ? section.text.replace(/본문 미확인$/, "본문을 읽지 못했어요") : sectionText(section)} />}
    <EvidenceButtons items={section.evidence} choose={choose} />
  </>;

  return <section className="results answer-view" aria-label="학교 질문 답변">
    <AnswerHeader title={result.title} checkedAt={result.checkedAt} scope={result.scopeLabel} storedOnly={result.storedOnly} />
    <AnswerNotes notes={notes.intro} />
    {message && !related && <EmptyAnswer {...message} />}
    {agencyFirst && <AgencyAnswer guide={result.agencyGuide} choose={choose} only/>}
    {comparison && <div className="comparison-lead"><Icon name="calendar"/><div>{comparison}{sharedTimeNote && <small>두 일정 모두 시작·마감 시각은 확인할 수 없어요.</small>}</div></div>}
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
    {primary && <section className="answer-surface answer-guide-pages">
      <h3>{related ? relatedCopy.title : "학교 공식 안내"}</h3>
      {related && <p>{relatedCopy.help}</p>}
      <ul><li><button onClick={() => open(primary.url)}><span>{primary.label}</span><span>원문 열기 ↗</span></button></li></ul>
    </section>}
    {!agencyFirst && <AgencyAnswer guide={result.agencyGuide} choose={choose} only={empty}/>}
    <AnswerNotes notes={notes.limits} />
    {result.followUp && <div className="answer-followup">
      <p>{result.followUp}</p><button onClick={followUp}>질문 보완하기</button>
    </div>}
    {!!result.guidePages?.length && <section className="answer-surface answer-guide-pages" aria-label="모집요강 주요 쪽">
      <h3>모집요강 주요 쪽</h3>
      <ul>{result.guidePages.map(({ title, url, page, pdf }) => <li key={`${url}:${page}:${title}`}>
        <button onClick={() => open(url, pdf ? page : undefined)}>
          <span>{title}</span><span>{pdf ? "" : "목차 "}{page}쪽<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></span>
        </button>
      </li>)}</ul>
    </section>}
    {remaining.length > 0 && <details className="answer-details answer-sources" open={empty && !result.agencyGuide && !related}>
      <summary>{result.storedOnly&&empty?"저장된 관련 공지":related ? "함께 살펴본 자료" : result.agencyGuide?"확인한 학교 자료":"확인한 공식 자료"} <span>{remaining.length}건</span></summary>
      <ul>{remaining.map(source => <li key={source.url}><button onClick={() => open(source.url)}>{source.label}<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button></li>)}</ul>
    </details>}
  </section>;
}
