import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { CampusBoardStatus, CampusMenuStatus, CampusSiteStatus, Connection, DesktopApi, Evidence, HistoryItem, NoticeInput, Outcome } from "../contracts.ts";
import { Capture } from "./Capture.tsx";
import { CampusAnswer, NoticeAnswer } from "./AnswerView.tsx";
import { PdfPage } from "./PdfPage.tsx";
import type { Preview } from "./PdfPage.tsx";
import { appName } from "../app-brand.ts";

declare global { interface Window { contextLens: DesktopApi } }

const campusExamples = ["졸업논문 알려줘", "2026학년도 2학기 복학 일정 알려줘", "컴퓨터소프트웨어학과에서는 어떤 과목을 배워?", "정시 모집요강 알려줘"];
const stamp = (value: string) => new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" }).format(new Date(value));

function EvidencePane({ evidence, open, preview, close }: { evidence: Evidence; open: (url: string, page?: number) => void; preview: (value: Preview) => void; close: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus(); }, [evidence]);
  return <aside className="evidence-pane" aria-label="출처와 근거" onKeyDown={event => { if (event.key === "Escape") close(); }}>
    <div className="evidence-heading"><h2>출처와 근거</h2><button ref={closeButton} className="icon-button" onClick={close} aria-label="출처와 근거 닫기">×</button></div>
    <article className="proof" data-testid="evidence">
      <span className="tag" data-tone={evidence.extraction ? "amber" : "green"}>{evidence.extraction ? evidence.page ? "공식 PDF 자동 인식" : "공식 이미지 자동 인식" : evidence.kind === "official" ? "기관 원문" : evidence.kind === "user" ? "사용자 제공 자료" : "확인한 공개 원문"}</span>
      <h3>{evidence.title}</h3>
      {evidence.fileName && <p className="file-text">{evidence.fileName}{evidence.page ? ` · ${evidence.page}쪽` : ""}</p>}
      <blockquote>{evidence.quote}</blockquote>
      {evidence.translation && <p className="translation"><strong>한국어 번역</strong><br />{evidence.translation}</p>}
      <div className="proof-actions">
        {evidence.url && (evidence.page ? <button onClick={() => {
          if (evidence.externalPdf) open(evidence.url!, evidence.page);
          else preview({ title: evidence.fileName || evidence.title, url: evidence.url, publisherUrl: evidence.publisherUrl, page: evidence.page! });
        }} className="primary">PDF {evidence.page}쪽 보기{evidence.externalPdf ? " ↗" : ""}</button> : <button className="primary" onClick={() => open(evidence.url!)}>원문 열기 ↗</button>)}
        {evidence.publisherUrl && evidence.publisherUrl !== evidence.url && <button onClick={() => open(evidence.publisherUrl!)}>공식 게시글 열기 ↗</button>}
      </div>
    </article>
  </aside>;
}

function CampusStatus({ rows, busy, refresh, close }: { rows: CampusBoardStatus[]; busy: boolean; refresh: () => void; close: () => void }) {
  const incomplete = rows.filter(row => row.incomplete).length;
  const listed = rows.reduce((total, row) => total + row.listed, 0);
  return <section className="results" aria-labelledby="campus-heading">
    <header className="result-title"><h2 id="campus-heading">남서울대 공지 수집 상태</h2>
      <p>본교·학과·입학처·도서관·생활관의 지원 게시판에서 목록을 대조하고 일부 글의 본문과 첨부를 확인합니다.</p></header>
    <div className="inline-actions"><button className="primary" disabled={busy} onClick={refresh}>{rows.length ? "다시 수집" : "수집 시작"}</button>
      <button disabled={busy} onClick={close}>공지 질문으로 돌아가기</button></div>
    {rows.length > 0 && <p><strong>게시판 {rows.length}곳 · 게시글 {listed.toLocaleString("ko-KR")}건</strong> · 목록 대조 완료 {rows.length - incomplete}곳 · 확인 필요 {incomplete}곳</p>}
    {[...rows].sort((a, b) => Number(b.incomplete) - Number(a.incomplete)).map(row => <details className="result-card" key={row.url}>
      <summary><strong>{row.name}</strong> <span className="tag" data-tone={row.incomplete ? "amber" : "green"}>{row.incomplete ? "목록 확인 필요" : "목록 대조 완료"}</span></summary>
      <p>공식 목록 {row.total === null ? "전체 건수 미확인" : `${row.total - (row.missing ?? row.total)} / ${row.total}건 대조`} · 수집한 글 {row.listed}건 · {row.pages}쪽</p>
      {(row.restricted > 0 || row.untitled > 0 || (row.deleted ?? 0) > 0) && <p>수집 제외
        {row.restricted > 0 && " · 읽기 제한 " + row.restricted + "건"}
        {row.untitled > 0 && " · 제목 없음 " + row.untitled + "건"}
        {(row.deleted ?? 0) > 0 && " · 삭제 표시 " + row.deleted + "건"}</p>}
      <p>본문 텍스트 {row.bodyRead}건 · 본문 이미지 인식 {row.bodyOcrRead}건 · 본문 확인 실패 {row.bodyFailed}건</p>
      <p>본문 미시도 {Math.max(0, row.listed - row.bodyRead - row.bodyOcrRead - row.bodyFailed)}건</p>
      <p>{row.attachmentsAreMinimum ? "목록과 표본에서 확인한 첨부" : "전체 글의 첨부"} {row.attachments}개 · 본문 확인을 시도한 글의 첨부 {row.attachmentsRead}/{row.attachmentsInAttemptedPosts}개 읽음</p>
      <p className="muted">마지막 목록 확인 {stamp(row.checkedAt)} (한국 시간)</p>
    </details>)}
  </section>;
}

const menuLabel: Record<CampusMenuStatus["state"], string> = {
  read: "본문 확인", partial: "일부 확인", failed: "본문 미확인", pending: "읽기 대기", dynamic: "게시판·일정",
};

function GuideCoverage({ sites, busy, update, boards, close, open }: {
  sites: CampusSiteStatus[]; busy: boolean; update: (task: "scan" | "read") => void;
  boards: () => void; close: () => void; open: (url: string) => void;
}) {
  const totals = sites.flatMap(site => site.menus);
  const count = (menus: CampusMenuStatus[], state: CampusMenuStatus["state"]) => menus.filter(menu => menu.state === state).length;
  return <section className="results guide-coverage" aria-labelledby="guide-coverage-heading">
    <header className="result-title"><h2 id="guide-coverage-heading">공식 정보 수집 상태</h2>
      <p>공식 사이트별로 메뉴 확인과 본문 확인 결과를 보여줍니다.</p></header>
    <div className="inline-actions">
      <button className="primary" disabled={busy} onClick={() => update("scan")}>전체 메뉴 확인</button>
      <button disabled={busy || !totals.length} onClick={() => update("read")}>본문 더 읽기</button>
      <button disabled={busy} onClick={boards}>공지 게시판 수집 상태</button>
      <button disabled={busy} onClick={close}>질문으로 돌아가기</button>
    </div>
    <p className="coverage-summary">메뉴 목록을 확보한 사이트 {sites.filter(site => site.menus.length).length}/{sites.length}곳 · 확인된 메뉴 {totals.length}개</p>
    <div className="coverage-tags">{Object.entries(menuLabel).map(([key, label]) =>
      <span className="tag" key={key}>{label} {count(totals, key as CampusMenuStatus["state"])}개</span>)}</div>
    {sites.map(site => <details className="result-card" key={site.url}>
      <summary><strong>{site.name}</strong> <span className="muted">{site.menus.length ? "메뉴 " + site.menus.length + "개 · 본문 확인 " + count(site.menus, "read") + "개" : site.note ?? "메뉴 확인 전"}</span></summary>
      <div className="inline-actions"><button onClick={() => open(site.url)}>공식 사이트 열기 ↗</button></div>
      {site.checkedAt && <p className="muted">마지막 메뉴 확인 {stamp(site.checkedAt)} (한국 시간)</p>}
      {site.note && site.menus.length > 0 && <p>{site.note} 이전 목록을 표시합니다.</p>}
      {site.menus.length > 0 && <ul className="coverage-menu-list">{site.menus.map(menu => <li key={menu.url}>
        <div><button onClick={() => open(menu.url)}>{menu.title} ↗</button> <span className="tag">{menuLabel[menu.state]}</span></div>
        {menu.group && <small>{menu.group}</small>}
        {menu.note && <p>{menu.note}</p>}
      </li>)}</ul>}
    </details>)}
  </section>;
}

function Settings({ connection, onClose, onSave }: { connection: Connection; onClose: () => void; onSave: (value: Connection) => void }) {
  const [gemini, setGemini] = useState("");
  const [tavily, setTavily] = useState("");
  const [model, setModel] = useState(connection.model);
  const [clearGemini, setClearGemini] = useState(false);
  const [clearTavily, setClearTavily] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const outcome = await window.contextLens.saveSettings({ model: model.trim(), gemini: clearGemini ? "" : gemini.trim() || undefined, tavily: clearTavily ? "" : tavily.trim() || undefined });
      if (outcome.ok) onSave(outcome.value);
      else setMessage(outcome.message);
    } catch { setMessage("설정을 저장하지 못했어요."); }
    finally { setBusy(false); }
  }
  return <div className="overlay"><form className="dialog" role="dialog" aria-modal="true" aria-labelledby="settings-heading" onSubmit={event => void save(event)}>
    <h2 id="settings-heading">API 연결</h2><p>키는 이 PC의 Windows 암호화 저장소로 보호합니다.</p>
    <label>Gemini API 키<input autoFocus type="password" autoComplete="off" value={gemini} onChange={event => setGemini(event.target.value)} disabled={clearGemini} placeholder={connection.gemini ? "연결됨 · 변경할 때만 입력" : "API 키 입력"} /></label>
    {connection.gemini && <label className="check"><input type="checkbox" checked={clearGemini} onChange={event => setClearGemini(event.target.checked)} />Gemini 키 삭제</label>}
    <label>Tavily API 키<input type="password" autoComplete="off" value={tavily} onChange={event => setTavily(event.target.value)} disabled={clearTavily} placeholder={connection.tavily ? "연결됨 · 변경할 때만 입력" : "API 키 입력"} /></label>
    {connection.tavily && <label className="check"><input type="checkbox" checked={clearTavily} onChange={event => setClearTavily(event.target.checked)} />Tavily 키 삭제</label>}
    <label>Gemini 모델<input required value={model} onChange={event => setModel(event.target.value)} /></label>
    {message && <p role="alert" className="error">{message}</p>}
    <div className="actions"><button type="button" onClick={onClose} disabled={busy}>닫기</button><button className="primary" disabled={busy}>저장</button></div>
  </form></div>;
}

export function App() {
  const [kind, setKind] = useState<NoticeInput["kind"]>("text");
  const [verify, setVerify] = useState(false);
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<NoticeInput["seen"]>("unknown");
  const [postedOn, setPostedOn] = useState("");
  const [attachment, setAttachment] = useState<File>();
  const [capture, setCapture] = useState<File>();
  const [pdf, setPdf] = useState<Preview>();
  const [ocrReady, setOcrReady] = useState(false);
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [selected, setSelected] = useState<HistoryItem | null>(null);
  const [proof, setProof] = useState<Evidence | null>(null);
  const [connection, setConnection] = useState<Connection>({ gemini: false, tavily: false, model: "gemini-3.5-flash-lite" });
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<HistoryItem | null>(null);
  const [campusVisible, setCampusVisible] = useState<"boards" | "guides" | null>(null);
  const [campusRows, setCampusRows] = useState<CampusBoardStatus[]>([]);
  const [guideRows, setGuideRows] = useState<CampusSiteStatus[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const center = useRef<HTMLDivElement>(null);
  const proofTrigger = useRef<HTMLElement>(null);

  useEffect(() => {
    void window.contextLens.settings().then(outcome => { if (outcome.ok) setConnection(outcome.value); });
    void window.contextLens.history().then(outcome => { if (outcome.ok) setItems(outcome.value); });
  }, []);

  function startQuestion() {
    if (busy) return;
    setSelected(null);
    setProof(null);
    setText("");
    setKind("text");
    setVerify(false);
    setSeen("unknown");
    setPostedOn("");
    setAttachment(undefined);
    setOcrReady(false);
    setCampusVisible(null);
    setError("");
  }

  function show(item: HistoryItem) {
    setCampusVisible(null);
    setSelected(item);
    setProof(null);
    setError("");
    center.current?.scrollTo(0, 0);
  }

  function showProof(value: Evidence) {
    proofTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setProof(value);
  }

  function closeProof() {
    setProof(null);
    proofTrigger.current?.focus();
  }

  async function campusStatus(refresh: boolean) {
    setCampusVisible("boards");
    setProof(null);
    setError("");
    center.current?.scrollTo(0, 0);
    if (refresh) setBusy(true);
    try {
      const outcome = await (refresh ? window.contextLens.refreshCampus() : window.contextLens.campusStatus());
      if (outcome.ok) setCampusRows(outcome.value);
      else setError(outcome.message);
    } catch { setError("학교 공지 수집 상태를 읽지 못했어요."); }
    finally { if (refresh) setBusy(false); }
  }

  async function guideCoverage(task?: "scan" | "read") {
    setCampusVisible("guides");
    setProof(null);
    setError("");
    if (!task) center.current?.scrollTo(0, 0);
    if (task) setBusy(true);
    try {
      const outcome = await window.contextLens.guideCoverage(task);
      if (outcome.ok) setGuideRows(outcome.value);
      else setError(outcome.message);
    } catch { setError("공식 사이트 수집 상태를 읽지 못했어요."); }
    finally { if (task) setBusy(false); }
  }

  async function run(callback: () => Promise<Outcome<HistoryItem>>) {
    setBusy(true);
    setError("");
    try {
      const response = await callback();
      if (!response.ok) {
        setError(response.message);
        if (!connection.gemini && response.message.includes("Gemini API 키를 연결")) setSettings(true);
        return;
      }
      const item = response.value;
      show(item);
      const history = await window.contextLens.history();
      if (history.ok) setItems(history.value);
    } catch { setError("조사 엔진에 연결하지 못했어요."); }
    finally { setBusy(false); }
  }

  function file(input: File | undefined) {
    if (busy || !input) return;
    setError("");
    if (/\.(png|jpe?g|webp)$/i.test(input.name) && input.size <= 12 * 1024 * 1024) { setCapture(input); return; }
    if (/\.pdf$/i.test(input.name) && input.size <= 8 * 1024 * 1024) { setAttachment(input); return; }
    setError("8MB 이하 PDF 또는 12MB 이하 PNG, JPEG, WebP 이미지를 선택해 주세요.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (!text.trim() && !attachment)) return;
    void run(async () => {
      const currentKind = kind === "text" && /^https?:\/\/\S+$/i.test(text.trim()) ? "public" : kind;
      const input: NoticeInput = { kind: currentKind, text: text.trim() || "첨부한 PDF의 신청 대상, 마감일, 신청 방법을 확인해줘.", seen, verify, postedOn: postedOn || undefined };
      if (attachment) input.attachment = { name: attachment.name, bytes: await attachment.arrayBuffer() };
      return window.contextLens.notice(input);
    });
  }

  async function open(url: string, page?: number) {
    try {
      const outcome = await window.contextLens.open(url, page);
      if (!outcome.ok) setError(outcome.message);
    } catch { setError("문서 링크를 열지 못했어요."); }
  }

  async function deleteItem(item: HistoryItem) {
    const status = await window.contextLens.remove(item.id);
    setRemove(null);
    if (!status.ok) { setError(status.message); return; }
    setItems(current => current.filter(row => row.id !== item.id));
    if (selected?.id === item.id) { setSelected(null); setProof(null); }
  }

  let content: ReactNode = <section className="intro">
    <h1>남서울대에 관해 물어보세요.</h1>
    <p>학교·학과의 학사안내, 교육과정, 입학 정보와 공지에서 근거를 찾습니다.</p>
    <div className="intro-actions">{campusExamples.map(example => <button key={example} disabled={busy} onClick={() => {
      setKind("text"); setVerify(false); setText(example); composer.current?.focus();
    }}>{example}</button>)}</div>
    <div className="intro-actions">
      <button onClick={() => void run(() => window.contextLens.sample("campus"))} disabled={busy}>샘플 답변 보기</button>
      <button onClick={() => void run(() => window.contextLens.sample())} disabled={busy}>공지 검증 샘플</button>
      <button onClick={() => void guideCoverage()} disabled={busy}>공식 정보 수집 상태</button>
    </div>
  </section>;
  if (selected) {
    const result = selected.result;
    const openSource = (url: string, page?: number) => void open(url, page);
    content = result.kind === "notice" ? <NoticeAnswer key={selected.id} result={result} choose={showProof} open={openSource} /> :
      <CampusAnswer key={selected.id} result={result} choose={showProof} open={openSource} followUp={() => {
        setKind("text");
        setVerify(false);
        setAttachment(undefined);
        setText(result.question + "\n추가 정보 ");
        composer.current?.focus();
      }} />;
  }
  if (campusVisible === "boards") content = <CampusStatus rows={campusRows} busy={busy} refresh={() => void campusStatus(true)} close={() => void guideCoverage()} />;
  if (campusVisible === "guides") content = <GuideCoverage sites={guideRows} busy={busy} open={url => void open(url)}
    update={task => void guideCoverage(task)} boards={() => void campusStatus(false)} close={() => setCampusVisible(null)} />;

  return <div className={`app-layout${proof ? " with-evidence" : ""}`}>
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark" aria-hidden="true" /><strong>{appName}</strong></div>
      <button className="nav current" onClick={startQuestion} disabled={busy}>새 학교 질문</button>
      <div className="history-heading">답변 기록</div>
      <div className="history-list">{items.length ? items.map(item => <div key={item.id} className={`history-row ${selected?.id === item.id ? "active" : ""}`}>
        <button onClick={() => show(item)} disabled={busy} title={item.result.title}>{item.result.title}</button>
        <button className="delete" onClick={() => setRemove(item)} disabled={busy} aria-label={`${item.result.title} 기록 삭제`}>×</button>
      </div>) : <p>저장된 조사가 없습니다.</p>}</div>
      <button className="nav settings" onClick={() => setSettings(true)} disabled={busy}>API 연결 설정<span className={connection.gemini ? "online" : "offline"} aria-label={connection.gemini ? "Gemini 키 설정됨" : "키 미설정"} /></button>
    </aside>
    <main className={selected && !campusVisible ? "workspace showing-answer" : "workspace"}>
      <div className="center-scroll" ref={center}>{content}</div>
      <div className="composer-wrap">
        {error && <p className="error" role="alert">{error}</p>}
        {busy && <div className="busy"><span role="status">공식 자료와 근거를 확인하고 있어요…</span><button onClick={() => void window.contextLens.cancel()}>중단</button></div>}
        <form className="composer" onSubmit={submit} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); file(event.dataTransfer.files[0]); }}>
          <div className="composer-options">
            <label>입력 유형<select value={verify && kind === "text" ? "verify" : kind} onChange={event => {
              const value = event.target.value;
              setVerify(value === "verify");
              setKind(value === "verify" ? "text" : value as NoticeInput["kind"]);
            }} disabled={busy}><option value="text">학교 질문</option><option value="verify">공지 검증</option><option value="public">공개 링크</option><option value="kakao">카톡 공지</option></select></label>
            <button type="button" onClick={() => fileInput.current?.click()} disabled={busy}>PDF 추가</button>
            <button type="button" onClick={() => imageInput.current?.click()} disabled={busy}>캡처 OCR</button>
            <input hidden type="file" aria-label="PDF 파일" accept="application/pdf,.pdf" ref={fileInput} onChange={event => { file(event.target.files?.[0]); event.target.value = ""; }} />
            <input hidden type="file" aria-label="캡처 이미지" accept=".png,.jpg,.jpeg,.webp" ref={imageInput} onChange={event => { file(event.target.files?.[0]); event.target.value = ""; }} />
          </div>
          {attachment && <div className="attachment">{attachment.name}<button type="button" onClick={() => setPdf({ title: attachment.name, file: attachment, page: 1 })}>미리 보기</button><button type="button" onClick={() => setAttachment(undefined)} aria-label="PDF 제거">×</button></div>}
          {kind === "kakao" && <div className="composer-options kakao-options">
            <label>받은 경로<select value={seen} onChange={event => setSeen(event.target.value as NoticeInput["seen"])} disabled={busy}><option value="unknown">모름</option><option value="direct">직접 본 공지</option><option value="forwarded">전달본</option></select></label>
            <label>원래 게시일<input type="date" value={postedOn} onChange={event => setPostedOn(event.target.value)} disabled={busy} /></label>
          </div>}
          {ocrReady && <p className="ocr-confirm">인식된 날짜와 숫자를 확인한 뒤 질문을 보내 주세요.</p>}
          <textarea id="research-input" ref={composer} aria-label="남서울대 질문" placeholder="남서울대에 궁금한 내용이나 공식 링크를 입력하세요" value={text} onChange={event => setText(event.target.value)} maxLength={12_000} disabled={busy} />
          <div className="composer-footer">
            <button className="primary" disabled={busy || (!text.trim() && !attachment)}>{verify || kind !== "text" || attachment ? "근거 확인" : "질문 보내기"} <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </div>
    </main>
    {proof && <EvidencePane evidence={proof} open={(url, page) => void open(url, page)} preview={setPdf} close={closeProof} />}
    {settings && <Settings connection={connection} onClose={() => setSettings(false)} onSave={value => { setConnection(value); setSettings(false); }} />}
    {capture && <Capture file={capture} close={() => setCapture(undefined)} confirm={value => {
      setCapture(undefined); setKind("kakao"); setText(value); setOcrReady(true); composer.current?.focus();
    }} />}
    {pdf && <PdfPage source={pdf} close={() => setPdf(undefined)} open={url => void open(url)} />}
    {remove && <div className="overlay"><section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-heading"><h2 id="delete-heading">조사 기록을 삭제할까요?</h2><p>{remove.result.title}</p><div className="actions"><button onClick={() => setRemove(null)}>취소</button><button className="primary" onClick={() => void deleteItem(remove)}>삭제</button></div></section></div>}
  </div>;
}
