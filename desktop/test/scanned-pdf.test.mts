import assert from "node:assert/strict";
import { test } from "node:test";
import type { Worker } from "tesseract.js";
import type { Evidence, PdfOcrField } from "../src/contracts.ts";
import type { Bundle, Passage } from "../src/documents.ts";
import { groundNoticeDeadline, groundNoticePeriod } from "../src/notice-deadline.ts";
import { readPdfPageFields } from "../src/pdf-page-ocr.ts";
import { readScannedNotice, scannedEligibility } from "../src/scanned-notice.ts";

const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=123";
const title = "2027학년도 1학기 국가근로장학금 신청 안내";
const field: PdfOcrField = { role: "period", label: "학생 신청기간", value: "2026. 11. 24.(3}) 09:00 ~ 2027. 1. 7.(목) 18:00까지" };
const date = "2026-12-08T14:00:00+09:00";
const deadline = { label: "신청 마감", claim: "신청 마감" };

function proof(field: PdfOcrField): Evidence {
  return { title, url: "https://www.nsu.ac.kr/api/file/get?path=board/guide.pdf", publisherUrl: url, fileName: "안내.pdf",
    kind: "official", extraction: "ocr", page: 1, pdfOcrField: field, quote: field.label + " " + field.value };
}

test("PDF dates require a corroborated application row and preserve its PDF page", () => {
  const application = proof(field);
  const documents = proof({ ...field, label: "서류제출 및 가구원 동의기간",
    value: "2026. 11. 24.(화) 09:00 ~ 2027. 1. 14.(목) 18:00까지" });
  const schedule = groundNoticePeriod(title, [application, documents], date);
  assert.equal(schedule?.start, "2026년 11월 24일 09:00");
  assert.equal(schedule?.end, "2027년 1월 7일 18:00");
  assert.equal(schedule?.evidence[0].page, 1);
  assert.equal(groundNoticeDeadline(deadline, title, [application, documents], true)?.status, "supported");
  assert.equal(groundNoticePeriod(title, [{ ...application, pdfOcrField: undefined }], date), undefined);
  assert.equal(groundNoticePeriod(title, [{ ...application, url: "https://arch.nsu.ac.kr/wrong.pdf" }], date), undefined);
  assert.equal(groundNoticePeriod(title, [{ ...application, quote: "변경된 문구" }], date), undefined);
  assert.equal(groundNoticePeriod("2026학년도 2학기 국가근로장학금", [application], date), undefined);
});

test("PDF eligibility is quoted as printed and ambiguous or personal answers are held", () => {
  const asPassage = ({ quote, ...rest }: Evidence): Passage => ({ ...rest, id: "", text: quote });
  const eligibility = proof({ role: "eligibility", label: "신청 대상", value: "본교 학부 재학생" });
  const bundle: Bundle = { title, url, links: [], notices: [], passages: [asPassage(eligibility)] };
  assert.equal(readScannedNotice(bundle, date)?.items[0].reason, "본교 학부 재학생");
  assert.equal(scannedEligibility([bundle], "국가근로 신청 대상 알려줘")?.quote, eligibility.quote);
  assert.equal(scannedEligibility([bundle], "국가근로 신청 대상이래. 나도 신청 가능해?"), undefined);
  bundle.passages.push(asPassage(proof({ role: "eligibility", label: "신청 대상", value: "졸업 예정자" })));
  assert.equal(scannedEligibility([bundle]), undefined);
});

test("one correct date reading does not allow a changed date on the same PDF row", async () => {
  const lines = [
    { text: "학생 신청기간", confidence: 92, bbox: { x0: 50, x1: 210, y0: 150, y1: 180 } },
    { text: "2026. 11. 24. 09:00 ~ 2027. 1. 7. 18:00까지", confidence: 94, bbox: { x0: 52, x1: 680, y0: 187, y1: 215 } },
    { text: "가구원 동의기간", confidence: 91, bbox: { x0: 50, x1: 210, y0: 225, y1: 255 } },
    { text: "2026. 11. 24. 09:00 ~ 2027. 1. 14. 18:00까지", confidence: 94, bbox: { x0: 52, x1: 680, y0: 262, y1: 290 } },
  ];
  const worker = (differentDate = false) => ({
    async setParameters() {},
    async recognize(_image: Buffer, options: { rectangle?: { top: number } }) {
      if (!options.rectangle) return { data: { confidence: 90, blocks: [{ paragraphs: [{ lines }] }] } };
      const index = lines.findIndex(line => line.bbox.y0 - 6 === options.rectangle?.top);
      if (index < 0) return { data: { confidence: 0, text: "" } };
      const line = lines[index];
      return { data: { confidence: line.confidence, text: differentDate && index === 1 ? line.text.replace("1. 7.", "1. 14.") : line.text } };
    },
  } as unknown as Worker);
  assert.deepEqual(await readPdfPageFields(worker(), Buffer.alloc(0), 1000, 900),
    [{ role: "period", label: "학생 신청기간", value: lines[1].text }]);
  assert.deepEqual(await readPdfPageFields(worker(true), Buffer.alloc(0), 1000, 900), []);
});
