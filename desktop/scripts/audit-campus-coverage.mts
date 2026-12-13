import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { createCampusInfoSources } from "../src/campus-info-sources.ts";
import { reader } from "../src/documents.ts";
import { noticeLocation } from "../src/nsu-source.ts";
import type { NsuDocument } from "../src/nsu-source.ts";

const destination = process.argv[2];
if (!destination) throw new Error("Provide a new directory for the public-source audit.");
const work = resolve(destination);
await mkdir(work);
const guideDirectory = join(work, "guides");
const noticeDirectory = join(work, "notices");
const guides = createCampusInfoSources(reader, undefined, guideDirectory);
const notices = createCampusCatalog(noticeDirectory, reader);
const save = (name: string, value: unknown) => writeFile(join(work, name + ".json"), JSON.stringify(value, null, 2));

async function guideAudit() {
  const discovered = await guides.updateCoverage("scan", AbortSignal.timeout(120_000));
  await save("menu-scan", discovered);
  console.log(JSON.stringify({ phase: "menu-scan", found: discovered.filter(site => site.menus.length).length,
    total: discovered.length, menus: discovered.reduce((sum, site) => sum + site.menus.length, 0) }));

  for (let batch = 1; batch <= 5; batch++) {
    const rows = await guides.updateCoverage("read", AbortSignal.timeout(90_000));
    const sampledSites = rows.filter(site => site.menus.some(menu => menu.checkedAt)).length;
    await save("menu-body-sample", rows);
    console.log(JSON.stringify({ phase: "menu-body-sample", batch,
      sampledSites, checked: rows.flatMap(site => site.menus).filter(menu => menu.checkedAt).length }));
    if (sampledSites === discovered.filter(site => site.menus.some(menu => menu.state !== "dynamic")).length) break;
  }

  const guide = await guides.search("정시 모집요강 알려줘", AbortSignal.timeout(75_000));
  await save("admission-sample", guide.bundles.map(bundle => ({
    title: bundle.title, url: bundle.url, pdf: bundle.admissionPdfUrl,
    pages: [...new Set(bundle.passages.flatMap(row => row.page ?? []))],
    readScheduleRow: bundle.passages.some(row => row.admissionOnlineDates),
    notes: bundle.notices,
  })));
  await save("menu-final", await guides.coverageStatus());
}

async function noticeAudit(boardsOnly: boolean) {
  const boards = await notices.refresh(AbortSignal.timeout(170_000), { readBodies: !boardsOnly });
  await save("notice-boards", boards);
  console.log(JSON.stringify({ phase: "notice-boards", boards: boards.length,
    complete: boards.filter(row => !row.incomplete).length,
    total: boards.reduce((sum, row) => sum + (row.total ?? 0), 0),
    listed: boards.reduce((sum, row) => sum + row.listed, 0),
    missing: boards.reduce((sum, row) => sum + (row.missing ?? 0), 0) }));
  if (boardsOnly) {
    const selections = [];
    for (const question of ["입학처 최신 공지사항 알려줘", "도서관 최신 일반공지 알려줘", "도서관 최신 학술공지 알려줘",
      "간호학과 최신 공지사항 알려줘", "엘림생활관 최신 공지사항 알려줘"]) {
      const result = await notices.search(question, AbortSignal.timeout(60_000));
      selections.push({ question, note: result.note, sources: result.bundles.map(bundle => ({
        title: bundle.title, url: bundle.url, passages: bundle.passages.length,
      })) });
    }
    await save("scoped-board-samples", selections);
    await save("notice-boards-with-samples", await notices.status());
    return;
  }
  const cases = [
    { name: "다음 학기 복학 공지", url: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=106368" },
    { name: "겨울방학 국가근로 연장 공지", url: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=106167" },
  ];
  const samples = [];
  for (const item of cases) {
    const bundle = await notices.direct(item.url, AbortSignal.timeout(65_000));
    const location = noticeLocation(item.url)!;
    const index = JSON.parse(await readFile(join(noticeDirectory, "nsu-notices.json"), "utf8")) as { details: Record<string, { document?: NsuDocument }> };
    const document = index.details[`${location.board.id}:${location.id}`]?.document;
    samples.push({ ...item, title: bundle?.title, textPassages: bundle?.passages.filter(row => !row.extraction).length ?? 0,
      imagePassages: bundle?.passages.filter(row => row.extraction === "ocr" && !row.page).length ?? 0,
      corroboratedImageLines: bundle?.passages.flatMap(row => row.ocrDeadlineLines ?? []).length ?? 0,
      attachmentCount: document?.attachments ?? 0, attachmentsRead: document?.attachmentsRead ?? 0,
      notices: bundle?.notices ?? [],
    });
    await save("notice-samples", samples);
  }
}

const boardsOnly = process.argv.includes("--boards-only");
const runs = await Promise.allSettled(boardsOnly ? [noticeAudit(true)] :
  process.argv.includes("--guides-only") ? [guideAudit()] : [guideAudit(), noticeAudit(false)]);
for (const [index, run] of runs.entries()) {
  if (run.status === "rejected") {
    console.error(!boardsOnly && index === 0 ? "Menu audit interrupted." : "Notice audit interrupted.", run.reason);
    process.exitCode = 1;
  }
}
