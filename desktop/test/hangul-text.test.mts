import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { utils, write } from "cfb";
import { readHangulText } from "../src/hangul-text.ts";
import { checkRef } from "../src/documents.ts";

function record(tag: number, level: number, data: Buffer) {
  const header = Buffer.alloc(4);
  header.writeUInt32LE((data.length << 20) | (level << 10) | tag);
  return Buffer.concat([header, data]);
}

function hwp(flags: number, extended = false) {
  const file = utils.cfb_new();
  const header = Buffer.alloc(256);
  header.write("HWP Document File");
  header[35] = 5;
  header.writeUInt32LE(flags, 36);
  const dimensions = Buffer.alloc(8);
  dimensions.writeUInt16LE(1, 4);
  dimensions.writeUInt16LE(2, 6);
  const address = extended ? 8 : 6;
  const first = Buffer.alloc(extended ? 47 : 32);
  first.writeUInt16LE(1, address + 4);
  first.writeUInt16LE(1, address + 6);
  const second = Buffer.from(first);
  second.writeUInt16LE(1, address);
  const body = Buffer.concat([
    record(67, 1, Buffer.from("개강 안내\r", "utf16le")),
    record(71, 1, Buffer.from(" lbt")),
    record(77, 2, dimensions),
    record(72, 2, first),
    record(67, 4, Buffer.from("신청 기간\r", "utf16le")),
    record(72, 2, second),
    record(67, 4, Buffer.from("2027. 1. 4. ~ 2027. 1. 29.\r", "utf16le")),
  ]);
  utils.cfb_add(file, "FileHeader", header);
  utils.cfb_add(file, "BodyText/Section0", flags & 1 ? deflateRawSync(body) : body);
  utils.cfb_add(file, "Scripts/DefaultJScript", Buffer.from("irrelevant script stream"));
  return Buffer.from(write(file, { type: "buffer" }));
}

function hwpx(section: string, mime = "application/hwp+zip") {
  const file = utils.cfb_new();
  utils.cfb_add(file, "mimetype", Buffer.from(mime));
  utils.cfb_add(file, "Contents/section0.xml", Buffer.from(section));
  utils.cfb_add(file, "Preview/PrvText.txt", Buffer.from("미리보기 문구"));
  return Buffer.from(write(file, { type: "buffer", fileType: "zip", compression: true }));
}

test("HWP reads native body paragraphs and table rows with or without section compression", async () => {
  const expected = [
    { locator: "1구역 · 문단 1", text: "개강 안내" },
    { locator: "1구역 · 표 1 · 1행", text: "신청 기간 2027. 1. 4. ~ 2027. 1. 29." },
  ];
  assert.deepEqual((await readHangulText(hwp(1))).blocks, expected);
  assert.deepEqual((await readHangulText(hwp(1, true))).blocks, expected);
  assert.deepEqual((await readHangulText(hwp(0))).blocks, expected);
  assert.deepEqual(await readHangulText(hwp(2)), { blocks: [], issue: "protected" });
});

test("HWPX extracts namespaced table rows and keeps a citation locator without inventing a page", async () => {
  const section = '<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">' +
    '<hp:p><hp:run><hp:t>등록 안내</hp:t>' +
    '<hp:tbl><hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>접수 방법</hp:t></hp:run></hp:p></hp:subList></hp:tc>' +
    '<hp:tc><hp:subList><hp:p><hp:run><hp:t>학생포털 &amp; 방문</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl>' +
    '</hp:run></hp:p></hs:sec>';
  const { blocks } = await readHangulText(hwpx(section));
  assert.deepEqual(blocks, [
    { locator: "1구역 · 문단 1", text: "등록 안내" },
    { locator: "1구역 · 표 1 · 1행", text: "접수 방법 학생포털 & 방문" },
  ]);
  const result = checkRef({ passageId: "p1", quote: "학생포털 & 방문" }, new Map([["p1", {
    ...blocks[1], id: "p1", title: "공식 공지", fileName: "첨부.hwpx", kind: "official",
    url: "https://www.nsu.ac.kr/api/file/get", publisherUrl: "https://www.nsu.ac.kr/?board_content_id=1",
  }]]));
  assert.equal(result?.locator, "1구역 · 표 1 · 1행");
  assert.equal(result?.page, undefined);
  assert.deepEqual(await readHangulText(hwpx(section, "application/zip")), { blocks: [], issue: "not-hangul" });
});
