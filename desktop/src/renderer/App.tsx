import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { CampusBoardStatus, CampusMenuStatus, CampusSiteStatus, Connection, DesktopApi, Evidence, HistoryItem, NoticeInput, Outcome } from "../contracts.ts";
import { Capture } from "./Capture.tsx";
import { AutoNotices } from "./AutoNotices.tsx";
import { CampusAnswer, NoticeAnswer } from "./AnswerView.tsx";
import { PdfPage } from "./PdfPage.tsx";
import type { Preview } from "./PdfPage.tsx";
import { AnswerTools, Progress, QuestionHeader, StudyContext } from "./Conversation.tsx";
import { canContinue, resolveTurn } from "../conversation.ts";
import { Icon } from "./Icon.tsx";
import { historyLabel } from "./answer-layout.ts";
import { NeoBrand, CampusArt } from "./CampusArt.tsx";

declare global { interface Window { contextLens: DesktopApi } }

const campusExamples = [
  ["calendar", "학사 일정", "다음 학기 복학과 재입학 기간을 비교해 줘"],
  ["study", "장학금", "국가근로장학금은 어떻게 신청해?"],
  ["book", "교육과정", "컴퓨터소프트웨어학과에서 뭘 배워?"],
  ["school", "입학 안내", "최신 정시 모집요강을 알려줘"],
  ["book", "도서관", "책은 몇 권까지 빌릴 수 있어?"],
  ["school", "생활관", "재학생도 기숙사에 신청할 수 있어?"],
  ["study", "졸업 요건", "졸업논문 대신 할 수 있는 게 있어?"],
  ["calendar", "학사 일정", "다음 학기 전과 신청 기간은 언제야?"],
] as const;
const stamp = (value: string) => new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" }).format(new Date(value));

function RecordTitle({item}:{item:HistoryItem}){
  const {topic,period}=historyLabel(item.turn?.question ?? item.result.title);
  return <><span className="record-topic">{item.turn?.parentId && "↳ "}{topic}</span>{period && <small>{period}</small>}</>;
}

function EvidencePane({ evidence, open, preview, close }: { evidence: Evidence; open: (url: string, page?: number) => void; preview: (value: Preview) => void; close: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus(); }, [evidence]);
  return <aside className="evidence-pane" aria-label="출처와 근거" onKeyDown={event => { if (event.key === "Escape") close(); }}>
    <div className="evidence-heading"><h2><Icon name="book"/>출처와 근거</h2><button ref={closeButton} className="icon-button" onClick={close} aria-label="출처와 근거 닫기">×</button></div>
    <article className="proof" data-testid="evidence">
      <span className="tag" data-tone={evidence.extraction ? "amber" : "green"}>{evidence.pdfOcrField ? "두 번 대조한 공식 PDF" : evidence.extraction ? evidence.page ? "공식 PDF 자동 인식" : "공식 이미지 자동 인식" : evidence.kind === "official" ? "기관 원문" : evidence.kind === "user" ? "사용자 제공 자료" : "확인한 공개 원문"}</span>
      <h3>{evidence.title}</h3>
      {evidence.fileName && <p className="file-text">{evidence.fileName}{evidence.page ? ` · ${evidence.page}쪽` : ""}{evidence.locator ? ` · ${evidence.locator}` : ""}</p>}
      {evidence.url && <p className="source-site">{(evidence.publisherUrl || evidence.url).split("/")[2]}</p>}
      <div className="quote-label">{evidence.extraction?"자동 인식 문구":"답변에 사용한 구절"}</div>
      <blockquote>{evidence.quote}</blockquote>
      {evidence.tableRow && <section className="proof-grid" aria-label="인용한 표의 열별 내용">
        <h4>{evidence.tableRow.caption || "표 " + evidence.tableRow.table} · {evidence.tableRow.row}행</h4>
        <dl>{evidence.tableRow.columns.map((label,i) => {
          const row = evidence.tableRow!;
          const merged = row.merged?.find(m => m.column === i+1);
          return <div key={i}>
            <dt>{label}</dt>
            <dd>{(row.cells[i] ?? merged?.value) || <small>빈칸</small>}
              {merged && <small> ({merged.fromRow}행 {merged.fromColumn}열과 병합)</small>}
            </dd>
          </div>;
        })}</dl>
      </section>}
      {evidence.translation && <p className="translation"><strong>한국어 번역</strong><br />{evidence.translation}</p>}
      <div className="proof-actions">
        {evidence.locator && evidence.publisherUrl && evidence.publisherUrl !== evidence.url &&
          <button className="primary" onClick={() => open(evidence.publisherUrl!)}>공식 게시글 열기<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button>}
        {evidence.url && (evidence.page ? <button onClick={() => {
          if (evidence.externalPdf) open(evidence.url!, evidence.page);
          else preview({ title: evidence.fileName || evidence.title, url: evidence.url, publisherUrl: evidence.publisherUrl, page: evidence.page! });
        }} className="primary">PDF {evidence.page}쪽 보기{evidence.externalPdf && <span className="desktop-only-arrow" aria-hidden="true"> ↗</span>}</button> :
          <button className={evidence.locator && evidence.publisherUrl !== evidence.url ? "" : "primary"} onClick={() => open(evidence.url!)}>{evidence.locator ? "첨부 파일 다운로드" : "원문 열기"}<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button>)}
        {!evidence.locator && evidence.publisherUrl && evidence.publisherUrl !== evidence.url && <button onClick={() => open(evidence.publisherUrl!)}>공식 게시글 열기<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button>}
      </div>
    </article>
  </aside>;
}

function CampusStatus({ rows, busy, refresh, close }: { rows: CampusBoardStatus[]; busy: boolean; refresh: (task?: "bodies" | "images") => void; close: () => void }) {
  const incomplete = rows.filter(row => row.incomplete).length;
  const listed = rows.reduce((total, row) => total + row.listed, 0);
  const indexed = rows.reduce((n,r) => n + (r.indexedBodies ?? 0), 0);
  const images = rows.reduce((n,r) => n + (r.indexedImages ?? 0), 0);
  const pending = rows.reduce((n,r) => n + (r.remainingImages ?? 0), 0);
  const remaining = rows.reduce((n,r) => n + (r.remainingBodies ?? 0), 0);
  const bulkPending = rows.reduce((n,r) => n + (r.remainingBulkBodies ?? r.remainingBodies ?? 0), 0);
  return <section className="results" aria-labelledby="campus-heading">
    <header className="result-title"><h2 id="campus-heading">남서울대 공지 수집 상태</h2>
      <p>본교·학과·입학처·도서관·생활관의 지원 게시판에서 목록을 대조하고 일부 글의 본문과 첨부를 확인합니다.</p></header>
    <div className="inline-actions"><button className="primary" disabled={busy} onClick={() => refresh()}>{rows.length ? "다시 수집" : "수집 시작"}</button>
      <button disabled={busy} onClick={close}>전체 수집 현황으로</button></div>
    {rows.length > 0 && <p><strong>게시판 {rows.length}곳 · 게시글 {listed.toLocaleString("ko-KR")}건</strong> · 목록 대조 완료 {rows.length - incomplete}곳 · 다 읽지 못한 곳 {incomplete}곳</p>}
    {listed > 0 && <section className="result-card">
      <h3>제목 외에 본문·첨부로도 찾을 수 있는 글</h3>
      <p><strong>{indexed.toLocaleString("ko-KR")}건 / {listed.toLocaleString("ko-KR")}건 ({(100*indexed/listed).toFixed(1)}%)</strong>
        {" · "}이 중 이미지 인식 검색어가 있는 글 {images.toLocaleString("ko-KR")}건</p>
      <progress aria-label="본문·첨부 검색 가능 비율" value={indexed} max={listed} style={{width:"100%", accentColor:"#116955"}} />
      <p className="muted">검색어가 있는 글의 비율이에요. 답변할 때는 원문에서 근거를 다시 확인해요.</p>
      <div className="inline-actions">
        {bulkPending > 0 && <button disabled={busy} onClick={() => refresh("bodies")}>본문 더 읽기 · {bulkPending.toLocaleString("ko-KR")}건 일괄 조회 대기</button>}
        {pending > 0 && <button disabled={busy} onClick={() => refresh("images")}>이미지 공지 읽기 · {pending.toLocaleString("ko-KR")}건 대기</button>}
      </div>
      {(pending > 0 || bulkPending > 0) && <p className="muted">일괄 조회가 되는 게시판에서 한 번에 본문 최대 10쪽 또는 최근 이미지 공지 4건을 읽어요.</p>}
      {remaining > bulkPending && <p className="muted">일괄 조회가 안 되는 게시판에도 아직 본문을 확인하지 않은 글이 {(remaining-bulkPending).toLocaleString("ko-KR")}건 있어요.</p>}
    </section>}
    {[...rows].sort((a, b) => Number(b.incomplete) - Number(a.incomplete)).map(row => <details className="result-card" key={row.url}>
      <summary><strong>{row.name}</strong> <span className="tag" data-tone={row.incomplete ? "amber" : "green"}>{row.incomplete ? "목록을 다 읽지 못했어요" : "목록 대조 완료"}</span></summary>
      {row.lastAttemptFailed && <p className="error">최근 수집에 실패해 이전 목록을 표시하고 있어요.</p>}
      <p>공식 목록 {row.total === null ? "전체 건수를 알 수 없어요" : `${row.total - (row.missing ?? row.total)} / ${row.total}건 대조`} · 수집한 글 {row.listed}건 · {row.pages}쪽</p>
      {(row.restricted > 0 || row.untitled > 0 || (row.deleted ?? 0) > 0) && <p>수집 제외
        {row.restricted > 0 && " · 읽기 제한 " + row.restricted + "건"}
        {row.untitled > 0 && " · 제목 없음 " + row.untitled + "건"}
        {(row.deleted ?? 0) > 0 && " · 삭제 표시 " + row.deleted + "건"}</p>}
      {Boolean(row.outsideNumbering) && <p>목록 번호에 포함되지 않은 고정 공지 {row.outsideNumbering}건</p>}
      <p>본문·첨부 검색 가능 {row.indexedBodies ?? 0}건 · 그중 이미지 검색어 포함 {row.indexedImages ?? 0}건</p>
      <p>최근 원문 확인 기록 · 본문 텍스트 {row.bodyRead}건 · 본문 이미지 인식 {row.bodyOcrRead}건 · 본문 확인 실패 {row.bodyFailed}건</p>
      <p>{row.attachmentsAreMinimum ? "목록과 표본에서 확인한 첨부" : "전체 글의 첨부"} {row.attachments}개 · 본문 확인을 시도한 글의 첨부 {row.attachmentsRead}/{row.attachmentsInAttemptedPosts}개 읽음</p>
      <p className="muted">마지막 목록 확인 {stamp(row.checkedAt)} (한국 시간)</p>
    </details>)}
  </section>;
}

const menuLabel: Record<CampusMenuStatus["state"], string> = {
  read: "본문 확인", partial: "일부 확인", failed: "본문을 읽지 못했어요", pending: "읽기 대기", dynamic: "게시판·일정·조회",
};

function GuideCoverage({ sites, busy, update, boards, close, open, children }: {
  children?:ReactNode;
  sites: CampusSiteStatus[]; busy: boolean; update: (task: "scan" | "read" | "retry") => void;
  boards: () => void; close: () => void; open: (url: string) => void;
}) {
  const [failuresOnly, setFailuresOnly] = useState(false);
  const totals = sites.flatMap(site => site.menus);
  const visibleSites = !failuresOnly ? sites : sites.map(site => ({
    ...site, menus: site.menus.filter(menu => menu.state === "failed" || menu.state === "partial")
  })).filter(site => site.note || site.menus.length);
  const count = (menus: CampusMenuStatus[], state: CampusMenuStatus["state"]) => menus.filter(menu => menu.state === state).length;
  return <section className="results guide-coverage" aria-labelledby="guide-coverage-heading">
    <header className="result-title"><h2 id="guide-coverage-heading">공식 정보 수집 상태</h2>
      <p>공식 사이트별로 메뉴 확인과 본문 확인 결과를 보여줍니다.</p></header>
    {children}
    <div className="inline-actions">
      <button className="primary" disabled={busy} onClick={() => update("scan")}>전체 메뉴 확인</button>
      <button disabled={busy || !totals.length} onClick={() => update("read")}>본문 더 읽기</button>
      <button disabled={busy || !count(totals,"failed")} onClick={() => update("retry")}>실패한 메뉴 다시 읽기</button>
      <button disabled={busy} onClick={boards}>공지 게시판 수집 상태</button>
      <button disabled={busy} onClick={close}>질문으로 돌아가기</button>
    </div>
    <p className="coverage-summary">메뉴 목록을 확보한 사이트 {sites.filter(site => site.menus.length).length}/{sites.length}곳 · 확인된 메뉴 {totals.length}개</p>
    <div className="coverage-tags">{Object.entries(menuLabel).map(([key, label]) =>
      <span className="tag" key={key}>{label} {count(totals, key as CampusMenuStatus["state"])}개</span>)}</div>
    {totals.length > 0 && <p><label><input type="checkbox" checked={failuresOnly} onChange={e => setFailuresOnly(e.target.checked)} /> 읽지 못했거나 일부만 확인한 메뉴 보기</label></p>}
    {failuresOnly && !visibleSites.length && <p>지금까지 시도한 메뉴 중 확인이 필요한 항목이 없어요.</p>}
    {visibleSites.map(site => <details className="result-card" key={site.url}>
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
    <p>학교 자료가 부족하면 담당 기관의 공식 사이트를 확인해요. 기관 검색에는 공개된 사업명과 항목, 필요한 연도·학기만 사용해요.</p>
    {connection.tavily && <label className="check"><input type="checkbox" checked={clearTavily} onChange={event => setClearTavily(event.target.checked)} />Tavily 키 삭제</label>}
    <label>Gemini 모델<input required value={model} onChange={event => setModel(event.target.value)} /></label>
    {message && <p role="alert" className="error">{message}</p>}
    <div className="actions"><button type="button" onClick={onClose} disabled={busy}>닫기</button><button className="primary" disabled={busy}>저장</button></div>
  </form></div>;
}

export function App({ web = false }: { web?: boolean }) {
  const [kind, setKind] = useState<NoticeInput["kind"]>("text");
  const [independent, setIndependent] = useState(false);
  const [dark, setDark] = useState(() => {
    try { return localStorage.getItem("neo-theme") === "dark"; } catch { return false; }
  });
  const [study, setStudy] = useState(false);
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
  const [failed, setFailed] = useState<{ question: string; reason: string }>();
  const [remove, setRemove] = useState<HistoryItem | null>(null);
  const [campusVisible, setCampusVisible] = useState<"boards" | "guides" | null>(null);
  const [campusRows, setCampusRows] = useState<CampusBoardStatus[]>([]);
  const [guideRows, setGuideRows] = useState<CampusSiteStatus[]>([]);
  const [group,setGroup] = useState(0);
  const [filter,setFilter] = useState("");
  const visibleItems=items.filter(row=>[row.turn?.question,row.result.title].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  const [historyOpen, setHistoryOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const center = useRef<HTMLDivElement>(null);
  const proofTrigger = useRef<HTMLElement>(null);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const historyClose = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!web) void window.contextLens.settings().then(outcome => { if (outcome.ok) setConnection(outcome.value); });
    void window.contextLens.history().then(outcome => { if (outcome.ok) setItems(outcome.value); });
  }, [web]);

  useEffect(() => {
    if (historyOpen) historyClose.current?.focus();
  }, [historyOpen]);

  function closeHistory() {
    setHistoryOpen(false);
    historyToggle.current?.focus();
  }

  function startQuestion() {
    if (busy) return;
    if (historyOpen) closeHistory();
    center.current?.scrollTo(0,0);
    requestAnimationFrame(()=>composer.current?.focus({preventScroll:true}));
    setSelected(null);
    setGroup(0);
    setFilter("");
    setFailed(undefined);
    setIndependent(false);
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

  function show(item: HistoryItem, submitted = false) {
    if (historyOpen) closeHistory();
    setCampusVisible(null);
    setSelected(item);
    setFailed(undefined);
    setIndependent(!submitted && Boolean(text.trim() || attachment));
    if (submitted) {
      setFilter("");
      setKind("text");
      setVerify(false);
      setText("");
      setOcrReady(false);
      setPostedOn("");
      setSeen("unknown");
      setAttachment(undefined);
    }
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

  async function campusStatus(refresh: boolean | "bodies" | "images") {
    setCampusVisible("boards");
    setProof(null);
    setError("");
    center.current?.scrollTo(0, 0);
    if (refresh) setBusy(true);
    try {
      const outcome = await (refresh ? window.contextLens.refreshCampus(refresh === true ? undefined : refresh) : window.contextLens.campusStatus());
      if (outcome.ok) setCampusRows(outcome.value);
      else setError(outcome.message);
    } catch { setError("학교 공지 수집 상태를 읽지 못했어요."); }
    finally { if (refresh) setBusy(false); }
  }

  async function guideCoverage(task?: "scan" | "read" | "retry") {
    setFailed(undefined);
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
    setFailed(undefined);
    center.current?.scrollTo(0, 0);
    const question = kind === "kakao" ? "카카오톡 공지 확인" : attachment ? "첨부 자료 확인" :
      kind === "public" || /^https?:/i.test(text.trim()) ? "학교 게시글 확인" : (continued?.resolved || text.trim() || "예시 확인").slice(0,160);
    setCampusVisible(null);
    setProof(null);
    setError("");
    try {
      const response = await callback();
      if (!response.ok) {
        setFailed({question,reason:response.message});
        if (!web && !connection.gemini && response.message.includes("Gemini API 키를 연결")) setSettings(true);
        return;
      }
      const item = response.value;
      show(item, true);
      try {
        const history = await window.contextLens.history();
        if (history.ok) setItems(history.value);
      } catch { setError("답변은 받았지만 기록을 새로 불러오지 못했어요."); }
    } catch { setFailed({question,reason:"앱에 연결할 수 없어요. 잠시 후 다시 시도해 주세요."}); }
    finally { setBusy(false); }
  }

  function file(input: File | undefined) {
    if (busy || !input) return;
    setError("");
    if (/\.(png|jpe?g|webp)$/i.test(input.name) && input.size <= 12 * 1024 * 1024) { setCapture(input); return; }
    if (/\.pdf$/i.test(input.name) && input.size <= 8 * 1024 * 1024) { setAttachment(input); return; }
    setError("8MB 이하 PDF 또는 12MB 이하 PNG, JPEG, WebP 이미지를 선택해 주세요.");
  }

  const draft: NoticeInput = { kind, text: text.trim(), verify, seen };
  const continued = selected && !independent && !attachment && !campusVisible && canContinue(draft) ?
    resolveTurn(draft.text, selected) : undefined;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (!text.trim() && !attachment)) return;
    void run(async () => {
      const currentKind = kind === "text" && /^https?:\/\/\S+$/i.test(text.trim()) ? "public" : kind;
      const input: NoticeInput = { kind: currentKind, previousId: continued?.parentId, text: text.trim() || "첨부한 PDF의 신청 대상, 마감일, 신청 방법을 확인해줘.", seen, verify, postedOn: postedOn || undefined };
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

  function prepareQuestion(question: string, reset = false) {
    setFailed(undefined);
    setIndependent(reset);
    setCampusVisible(null);
    setKind("text");
    setVerify(false);
    setAttachment(undefined);
    setSeen("unknown");
    setPostedOn("");
    setOcrReady(false);
    setError("");
    setText(question);
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.scrollIntoView({block:"nearest"}); });
  }

  const submitLabel = verify || kind !== "text" || attachment ? "근거 확인" : "질문 보내기";
  const placeholder = kind === "kakao" ? "카톡으로 받은 공지를 붙여 넣거나 캡처를 추가하세요" :
    kind === "public" ? "누구나 열 수 있는 학교 게시글 주소를 붙여 넣으세요" :
    verify ? "공식 자료와 비교할 공지 내용을 입력하세요" :
    attachment ? "PDF에서 확인하고 싶은 내용을 입력하세요" : selected?.turn ? "이어서 질문하거나 새 주제를 입력하세요" : "질문을 입력하거나 학교 게시글 링크를 붙여 넣으세요";
  const home=!selected && !busy && !failed && !campusVisible;
  const questionBox=<div className="composer-wrap">
        {error && <p className="error" role="alert">{error}</p>}
        {busy && <div className="busy"><span role="status">{campusVisible ? "학교 자료를 갱신하고 있어요…" : "조사 중"}</span><button onClick={() => void window.contextLens.cancel()}>중단</button></div>}
        <form className="composer" onSubmit={submit} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); file(event.dataTransfer.files[0]); }}>
          {!busy && continued?.parentId && <div className="context-preview"><span>이어서 검색 · {continued.resolved}</span>
            <button type="button" onClick={() => setIndependent(true)}>이전 맥락 빼기</button></div>}
          {attachment && <div className="attachment">{attachment.name}<button type="button" onClick={() => setPdf({ title: attachment.name, file: attachment, page: 1 })}>미리 보기</button><button type="button" onClick={() => setAttachment(undefined)} aria-label="PDF 제거">×</button></div>}
          {kind === "kakao" && <div className="composer-options kakao-options">
            <label>받은 경로<select value={seen} onChange={event => setSeen(event.target.value as NoticeInput["seen"])} disabled={busy}><option value="unknown">모름</option><option value="direct">직접 본 공지</option><option value="forwarded">전달본</option></select></label>
            <label>원래 게시일<input type="date" value={postedOn} onChange={event => setPostedOn(event.target.value)} disabled={busy} /></label>
          </div>}
          {ocrReady && <p className="ocr-confirm">인식된 날짜와 숫자를 확인한 뒤 질문을 보내 주세요.</p>}
          <textarea rows={2} id="research-input" ref={composer} aria-label="남서울대 질문" placeholder={placeholder} onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} value={text} onChange={event => setText(event.target.value)} maxLength={12_000} disabled={busy} />
          <div className="composer-footer">
            <div className="composer-options">
              <label><select aria-label="입력 유형" value={verify && kind === "text" ? "verify" : kind} onChange={event => {
                const value = event.target.value;
                setVerify(value === "verify");
                setKind(value === "verify" ? "text" : value as NoticeInput["kind"]);
              }} disabled={busy}><option value="text">학교 질문</option><option value="verify">공지 검증</option><option value="public">공개 링크</option><option value="kakao">카톡 공지</option></select></label>
              <button type="button" title="PDF 추가" aria-label="PDF 추가" onClick={() => fileInput.current?.click()} disabled={busy}><Icon name="clip"/>PDF<span className="optional-word">추가</span></button>
              <button type="button" title="캡처 읽기" aria-label="캡처 읽기" onClick={() => imageInput.current?.click()} disabled={busy}><Icon name="photo"/>캡처<span className="optional-word">읽기</span></button>
              <input hidden type="file" aria-label="PDF 파일" accept="application/pdf,.pdf" ref={fileInput} onChange={event => { file(event.target.files?.[0]); event.target.value = ""; }} />
              <input hidden type="file" aria-label="캡처 이미지" accept=".png,.jpg,.jpeg,.webp" ref={imageInput} onChange={event => { file(event.target.files?.[0]); event.target.value = ""; }} />
            </div>
            <button className="primary" aria-label={submitLabel} title="보내기 (Ctrl + Enter)" disabled={busy || (!text.trim() && !attachment)}><span>{submitLabel}</span><Icon name="send" /></button>
          </div>
        </form>
      </div>;
  let content: ReactNode = home && <section className="home">
    <div className="welcome">
      <div className="welcome-type"><span><Icon name="spark"/>남서울대 AI 도우미</span>
      <h1>무엇이 궁금하세요?</h1>
      <p>학교 자료를 먼저 확인하고, 필요하면 담당 기관의 안내도 찾아드려요.</p></div>
      <CampusArt />
    </div>
    {questionBox}
    <div className="suggestions"><h2>이렇게 물어보세요</h2>
      <button onClick={()=>setGroup(g=>1-g)}><Icon name="refresh"/>다른 질문 보기</button>
    </div>
    <div className="question-grid" aria-label="예시 질문" aria-live="polite">{campusExamples.slice(group*4,group*4+4).map(([icon, category, example]) =>
      <button key={example} onClick={() => prepareQuestion(example)}>
        <span className={"topic "+icon}><Icon name={icon}/></span>
        <span className="suggestion-text"><small>{category}</small><span>{example}</span></span>
        <Icon name="diagonal" />
      </button>)}</div>
    <div className="intro-actions">
      <button onClick={() => void run(() => window.contextLens.sample("campus"))}><Icon name="chat"/>답변 예시 보기</button>
      <button onClick={() => void run(() => window.contextLens.sample())}><Icon name="layers"/>공지 비교 예시 보기</button>
    </div>
  </section>;
  if (selected) {
    const result = selected.result;
    const openSource = (url: string, page?: number) => void open(url, page);
    content = <>
      <QuestionHeader key={"q"+selected.id} item={selected} history={items} select={show} />
      {result.kind === "notice" ? <NoticeAnswer key={selected.id} result={result} choose={showProof} open={openSource} /> :
      <CampusAnswer key={selected.id} result={result} choose={showProof} open={openSource} followUp={() => prepareQuestion((selected.turn?.resolved ?? result.question) + "\n추가 정보 ",true)} />}
      <AnswerTools key={"a"+selected.id} item={selected} prepare={prepareQuestion} busy={busy || !!attachment || kind !== "text" || verify} />
    </>;
  }
  if (failed) content = <section className="intro waiting" role="alert">
    <h2>{failed.question}</h2>
    <p>{failed.reason}</p>
    <div className="inline-actions">
      <button onClick={() => composer.current?.focus()}>질문 수정하기</button>
      {selected && <button onClick={() => setFailed(undefined)}>이전 답변 다시 보기</button>}
    </div>
  </section>;
  if (campusVisible === "boards") content = <CampusStatus rows={campusRows} busy={busy} refresh={task => void campusStatus(task ?? true)} close={() => void guideCoverage()} />;
  if (campusVisible === "guides") content = <GuideCoverage sites={guideRows} busy={busy} open={url => void open(url)}
    update={task => void guideCoverage(task)} boards={() => void campusStatus(false)} close={() => setCampusVisible(null)}>
      {!web&&<AutoNotices visible open={url=>void open(url)}/>}
    </GuideCoverage>;

  return <div data-theme={dark ? "dark" : "light"} className={`app-layout${web ? " web-app" : ""}${proof ? " with-evidence" : ""}`}>
    {!web&&campusVisible!=="guides"&&<AutoNotices visible={false} open={url=>void open(url)}/>}
    <header className="mobile-web-header">
      <NeoBrand />
      <button ref={historyToggle} aria-controls="question-history" aria-expanded={historyOpen} onClick={() => historyOpen ? closeHistory() : setHistoryOpen(true)}><Icon name="list"/>기록</button>
    </header>
    {historyOpen && <button className="history-scrim" aria-label="기록 메뉴 닫기" tabIndex={-1} onClick={closeHistory} />}
    <aside id="question-history" aria-label="질문과 기록" className={historyOpen ? "sidebar history-open" : "sidebar"} onKeyDown={event => {
      if (historyOpen && event.key === "Escape") closeHistory();
    }}>
      <button ref={historyClose} className="mobile-history-close" onClick={closeHistory}>기록 닫기</button>
      <NeoBrand />
      <button className="nav current" onClick={startQuestion} disabled={busy}><Icon name="plus" />새 질문</button>
      <button className="nav study-context" disabled={busy || !!attachment || kind !== "text" || verify || /^https?:/i.test(text.trim())} onClick={() => { if (historyOpen) closeHistory(); setStudy(true); }}><Icon name="study" />내 조건 추가</button>
      <div className="history-heading"><Icon name="clock"/>답변 기록{items.length>0 && <span>{items.length}</span>}</div>
      {(items.length>3 || filter) && <input className="history-filter" type="search" value={filter} aria-label="기록 검색" placeholder="기록 검색" onChange={e=>setFilter(e.target.value)} />}
      <div className="history-list">{visibleItems.length ? visibleItems.map(item => <div key={item.id} className={`history-row ${selected?.id === item.id ? "active" : ""}`}>
        <button onClick={() => show(item)} disabled={busy} title={item.turn?.question ?? item.result.title} aria-label={item.turn?.question ?? item.result.title} aria-current={selected?.id===item.id?"true":undefined}><RecordTitle item={item}/></button>
        <button className="delete" onClick={() => setRemove(item)} disabled={busy} aria-label={`${item.result.title} 기록 삭제`}>×</button>
      </div>) : <p>{filter ? "일치하는 기록이 없어요." : "질문을 보내면 답변이 여기에 저장돼요."}</p>}</div>
      {!web && <button className="nav coverage-nav" onClick={() => {if(historyOpen)closeHistory();void guideCoverage();}} disabled={busy}><Icon name="layers"/>자료 수집 현황</button>}
      <button className="nav theme-toggle" onClick={() => {
        setDark(!dark);
        try { localStorage.setItem("neo-theme", dark ? "light" : "dark"); } catch { /* session only */ }
      }}><Icon name={dark ? "sun" : "moon"} />{dark ? "밝은 화면" : "어두운 화면"}</button>
      {!web && <button className="nav settings" onClick={() => setSettings(true)} disabled={busy}><Icon name="gear"/>API 연결 설정<span className={connection.gemini ? "online" : "offline"} aria-label={connection.gemini ? "Gemini 키 설정됨" : "키 미설정"} /></button>}
    </aside>
    <main className={selected && !campusVisible ? "workspace showing-answer" : "workspace"}>
      <div className={"center-scroll"+(home?" on-home":"")} ref={center} aria-busy={busy}>
        {busy && !campusVisible ? <section className="intro waiting"><h2>{text.trim().slice(0,100) || "자료 확인 중"}</h2><Progress /></section> : content}
      </div>
      {!home && questionBox}
    </main>
    {study && <StudyContext close={() => setStudy(false)} apply={value => {
      setStudy(false);
      const existing = continued?.resolved ?? text;
      prepareQuestion([existing.trim() || selected?.turn?.resolved, value].filter(Boolean).join(" ") + " ", true);
    }} />}
    {proof && <EvidencePane evidence={proof} open={(url, page) => void open(url, page)} preview={setPdf} close={closeProof} />}
    {settings && <Settings connection={connection} onClose={() => setSettings(false)} onSave={value => { setConnection(value); setSettings(false); }} />}
    {capture && <Capture file={capture} close={() => setCapture(undefined)} confirm={value => {
      setCapture(undefined); setKind("kakao"); setVerify(false); setText(value); setOcrReady(true); composer.current?.focus();
    }} />}
    {pdf && <PdfPage source={pdf} close={() => setPdf(undefined)} open={url => void open(url)} />}
    {remove && <div className="overlay"><section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-heading"><h2 id="delete-heading">이 답변을 기록에서 삭제할까요?</h2><p>{remove.result.title}</p><div className="actions"><button onClick={() => setRemove(null)}>취소</button><button className="primary" onClick={() => void deleteItem(remove)}>삭제</button></div></section></div>}
  </div>;
}
