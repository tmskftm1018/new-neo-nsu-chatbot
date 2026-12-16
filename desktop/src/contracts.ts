import { z } from "zod";

const text = z.string().trim();
const bounded = (max: number) => text.max(max);
const title = bounded(180).min(1);
const empty = bounded(240).default("");
export const evidenceRef = z.object({ passageId: bounded(20), quote: bounded(500).min(2), translation: bounded(550).default("") });
const substantiveEvidence = evidenceRef.extend({ quote: bounded(500).min(6) });
export const status = z.enum(["supported", "partial", "contradicted", "unknown", "conflict"]);
export const noticePlanSchema = z.object({ title, query: empty, alternateQuery: empty, items: z.array(z.object({ id: bounded(15), label: bounded(70), claim: bounded(450) })).max(6) });
export const noticeAssessmentSchema = z.object({
  items: z.array(z.object({ id: bounded(15), status, reason: bounded(450), refs: z.array(substantiveEvidence).max(3).default([]) })).max(6),
  conditions: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("enrolled"), value: z.boolean(), ref: substantiveEvidence }),
    z.object({ kind: z.literal("year"), value: z.number().int().min(1).max(6), ref: substantiveEvidence }),
  ])).max(6).default([]),
  applyLinkId: empty,
  followUp: empty,
});

export const campusAnswerSchema = z.object({
  title,
  format: z.enum(["overview", "list", "comparison", "schedule", "steps"]),
  sections: z.array(z.object({
    heading: bounded(85).min(1),
    text: bounded(620).min(1),
    refs: z.array(substantiveEvidence).min(1).max(3),
  })).max(7),
  followUp: empty,
});

export const noticeInputSchema = z.object({
  text: bounded(12_000).min(1),
  kind: z.enum(["text", "public", "kakao"]),
  seen: z.enum(["direct", "forwarded", "unknown"]).default("unknown"),
  verify: z.boolean().optional(),
  previousId: z.string().uuid().optional(),
  postedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  attachment: z.object({ name: bounded(180), bytes: z.instanceof(ArrayBuffer).refine(data => data.byteLength > 0 && data.byteLength <= 8 * 1024 * 1024) }).optional(),
});
export const settingsSchema = z.object({ gemini: bounded(400).optional(), tavily: bounded(400).optional(), model: bounded(90).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).optional() });

export type NoticeInput = z.infer<typeof noticeInputSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export type EvidenceRef = z.infer<typeof evidenceRef>;
export type Status = z.infer<typeof status>;
export type PdfOcrField = { role: "period" | "deadline" | "eligibility"; label: string; value: string };
export type Evidence = { tableRow?: import("./html-tables.ts").TableRow; title: string; url?: string; publisherUrl?: string; fileName?: string; page?: number; locator?: string; externalPdf?: boolean; quote: string; translation?: string; kind: "official" | "source" | "user"; extraction?: "ocr"; ocrDeadlineLines?: string[]; pdfOcrField?: PdfOcrField; postedAt?: string; modifiedAt?: string };
export type Claim = { id: string; label: string; claim: string; status: Status; reason: string; evidence: Evidence[] };
export type Eligibility = ({ kind: "enrolled"; value: boolean } | { kind: "year"; value: number }) & { evidence: Evidence };
export type NoticeSchedule = { start?: string; end?: string; originalEnd?: string | null; status: string; revision?: string; evidence: Evidence[] };
export type AgencyGuide = { agency: string; topic: string; field: string; evidence: Evidence[]; };
export type NoticeResult = { agencyGuide?: AgencyGuide; kind: "notice"; title: string; checkedAt: string; items: Claim[]; conditions: Eligibility[]; applyUrl?: string; notes: string[]; schedule?: NoticeSchedule };
export type CampusInfoResult = {
  fieldChecks?: {name:string; state:"verified"|"missing"|"conflict"}[];
  checkSource?:"rule"|"aspects";
  storedOnly?:boolean;
  agencyGuide?: AgencyGuide;
  kind: "campus-info"; title: string; checkedAt: string; question: string;
  format: z.infer<typeof campusAnswerSchema>["format"];
  sections: { heading: string; text: string; evidence: Evidence[]; period?: Omit<NoticeSchedule,"evidence"> }[];
  sources: { url: string; label: string }[];
  guidePages?: { title: string; url: string; page: number; pdf?: boolean }[];
  followUp?: string; notes: string[]; scopeLabel?: string;
};
export type ResearchStats = {
  filesSkipped?:number;
  reusedLists?:number;
  unified?:import("./unified-contract.ts").UnifiedTrace;
  recentRequests?:number;
  sourceDiscovery?: { boardScopes:number; indexedWithBody:number; listedCandidates:number; opened:number;
    acceptedBodies:number; keywordRetries:number };
  modelNotice?:string;
  completion?: {missing:number; filled:number; searched:boolean; state:"checking"|"done"|"incomplete"|"stopped"|"verified"; recovered?:number; reason?:"model"|"timeout"|"invalid"|"search"};
  pdfTextOnly?:number; reusedAI?:number; reused?:number; timings?:{ school:number; agency:number; model:number }; external?: { decision: string; pages: number }; stage: string; boards: number; pages: number; modelCalls: number; webCalls: number; elapsed: number; tokens?: number; embedding?: "local" | "fallback"; extraSearches?: string[]; passages?: number; review?: {total:number;kept:number;filtered:number;filled:number} };
export type HistoryItem = { id: string; result: NoticeResult | CampusInfoResult;
  turn?: { question: string; resolved: string; parentId?: string }; stats?: ResearchStats };
export type Connection = { gemini: boolean; tavily: boolean; model: string };
export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };
export type CampusBoardStatus = {
  name: string; url: string; checkedAt: string; pages: number; total: number | null; listed: number;
  missing: number | null; incomplete: boolean; bodyRead: number; bodyOcrRead: number; bodyFailed: number;
  restricted: number; untitled: number; deleted?: number;
  attachments: number; attachmentsInAttemptedPosts: number; attachmentsRead: number; imagesRead: number;
  attachmentsAreMinimum?: boolean;
  indexedBodies?: number;
  indexedImages?: number;
  remainingBodies?: number;
  remainingBulkBodies?: number;
  remainingImages?: number;
  outsideNumbering?: number;
  lastAttemptFailed?: boolean;
};
export type CampusMenuStatus = {
  title: string; url: string; group: string;
  state: "pending" | "read" | "partial" | "failed" | "dynamic";
  checkedAt?: string; note?: string;
};
export type CampusSiteStatus = {
  name: string; url: string; checkedAt?: string; note?: string; menus: CampusMenuStatus[];
};
export type AutoCommand = "pulse" | "refresh" | "pause" | "resume" | 0 | 3 | 6 | 12;
export type AutoStatus = {
  enabled:boolean; phase:"idle"|"crawl"|"analyze"; last:number; next:number;
  recent:number; queued:number; done:number; changed:number; failed:number;
  limit:number; used:number; nextAI:number; note:string; visited:number; total:number;
  previews:{title:string;url:string;date:string;analyzed:number;facts:{label:string;quote:string}[]}[];
};
export type DesktopApi = {
  autoNotices(command:AutoCommand):Promise<Outcome<AutoStatus>>;
  progress(): Promise<Outcome<ResearchStats | null>>;
  settings(): Promise<Outcome<Connection>>;
  saveSettings(input: SettingsInput): Promise<Outcome<Connection>>;
  notice(input: NoticeInput): Promise<Outcome<HistoryItem>>;
  campusStatus(): Promise<Outcome<CampusBoardStatus[]>>;
  refreshCampus(task?: "bodies" | "images"): Promise<Outcome<CampusBoardStatus[]>>;
  guideCoverage(task?: "scan" | "read" | "retry"): Promise<Outcome<CampusSiteStatus[]>>;
  sample(mode?: "campus"): Promise<Outcome<HistoryItem>>;
  cancel(): Promise<Outcome<null>>;
  history(): Promise<Outcome<HistoryItem[]>>;
  remove(id: string): Promise<Outcome<null>>;
  open(url: string, page?: number): Promise<Outcome<null>>;
  pdf(url: string, page: number): Promise<Outcome<Uint8Array>>;
};

export const verdictLabels: Record<Status, string> = { supported: "일치", partial: "조건 보완 필요", contradicted: "불일치", unknown: "미확인", conflict: "근거 상충" };

export function scores(items: Claim[]) {
  const checked = items.filter(item => item.status !== "unknown" && item.status !== "conflict");
  return {
    matched: checked.length ? Math.round(100 * checked.filter(item => item.status === "supported").length / checked.length) : null,
    coverage: items.length ? Math.round(100 * checked.length / items.length) : 0,
  };
}

export function eligibility(conditions: Eligibility[], answers: { enrolled?: boolean; year?: number }) {
  const checks = conditions.map(condition => condition.kind === "enrolled" ? answers.enrolled : answers.year);
  if (conditions.some((condition, i) => checks[i] !== undefined && checks[i] !== condition.value)) return "확인된 요건 불충족";
  if (!conditions.length || checks.some(value => value === undefined)) return "추가 확인 필요";
  return "확인된 요건 충족";
}
