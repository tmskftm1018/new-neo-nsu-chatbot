import type { Claim, Evidence, NoticeResult } from "./contracts.ts";
import type { Bundle } from "./documents.ts";
import { groundNoticeDeadline, groundNoticePeriod, noticeTopicMatches, matchingScope, verifiedPdfField } from "./notice-deadline.ts";

const asksEligibility = /(?:지원|신청|모집|참가|참여|접수)\s*(?:대상|자격)|(?:누가|누구.{0,4})(?:신청|지원|참가)/;
const personalEligibility = /(?:^|\s)(?:나|저|나도|저도|내가|제가|휴학생|재학생|\d\s*학년)(?:\s|도|은|는|이|가|인데|이면)|나도|저도|내가|제가/;

export function scannedPdfEvidence(bundles: Bundle[]) {
  const evidence: Evidence[] = bundles.flatMap(bundle => bundle.passages
    .map(({ text: quote, ...passage }) => ({ ...passage, quote, publisherUrl: passage.publisherUrl ?? bundle.url })));
  return evidence.filter(verifiedPdfField);
}

export function scannedEligibility(bundles: Bundle[], question?: string) {
  if (question && (!asksEligibility.test(question) || personalEligibility.test(question) || /비교|차이/.test(question))) return undefined;
  const matches = scannedPdfEvidence(bundles).filter(proof => proof.pdfOcrField.role === "eligibility" &&
    (!question || (noticeTopicMatches(question, proof.title) && matchingScope(question, proof))));
  const byValue = new Map(matches.map(proof => [proof.pdfOcrField.value.normalize("NFKC").replace(/\s+/g, ""), proof]));
  if (byValue.size !== 1) return undefined;
  return matches[0];
}

export function readScannedNotice(bundle: Bundle, checkedAt: string): NoticeResult | undefined {
  const scanned = scannedPdfEvidence([bundle]);
  if (!scanned.length) return undefined;
  const evidence = [...scanned, ...bundle.passages.filter(row => row.kind === "official" && !row.extraction)
    .map(({ text: quote, ...passage }) => ({ ...passage, quote, publisherUrl: passage.publisherUrl ?? bundle.url }))];
  const items: Claim[] = [];
  let schedule = groundNoticePeriod(bundle.title, evidence, checkedAt);
  const item = { id: "pdf-deadline", label: "신청 마감", claim: "신청 마감" };
  const finding = groundNoticeDeadline(item, bundle.title, evidence, true);
  if (schedule && finding?.status === "conflict" && finding.evidence?.length) {
    schedule = { status: "서로 다른 신청 마감이 확인됐어요.", evidence: finding.evidence };
  }
  if (!schedule) {
    if (finding && (finding.status === "supported" || finding.status === "conflict") && finding.evidence?.length) {
      items.push({ ...item, status: finding.status, reason: finding.reason, evidence: finding.evidence });
    }
  }
  const eligibility = scannedEligibility([bundle]);
  if (eligibility) {
    items.push({ id: "pdf-eligibility", label: eligibility.pdfOcrField.label, claim: "공고에 적힌 대상", status: "supported",
      reason: eligibility.pdfOcrField.value, evidence: [eligibility] });
  }
  if (items.length || schedule) {
    return { kind: "notice", title: bundle.title, checkedAt, schedule, items, conditions: [], notes: bundle.notices };
  }
}
