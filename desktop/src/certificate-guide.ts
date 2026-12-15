import { checkedRefs } from "./answer-review.ts";
import { cellAt, type TableLine } from "./html-tables.ts";
import { campusPostingTime } from "./campus-dates.ts";
import type { CampusInfoResult } from "./contracts.ts";
import type { Bundle } from "./documents.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";

// A CMS table can arrive as one continuous string. Only use the shared
// locations when the certificate rows AND the channel order are unambiguous.
export function certificateGuide(question: string, notices: Bundle[], checkedAt: string): CampusInfoResult | undefined {
  const q = question.replace(/\s+/g, "").replace(/^(?:남서울대(?:학교)?|우리학교)/, "").replace(/[?.!？]+$/, "");
  const request = /^(.+증명서)(?:은|는|을|를|도)?(.+)$/.exec(q);
  if (!request) return;
  const where = /^어디(?:에서|서|로)?(?:뽑|떼|발급받|출력하|발급|출력)(?:아|어요|아요|어|해|해요|하지|지|나요|으면돼|을수있어|을수있나요|가능해|아야해|아야돼)?$/;
  const location = /^(?:발급(?:은)?(?:어디|장소|위치)|어디)(?:야|인가요|알려줘)?$/;
  if (!where.test(request[2]) && !location.test(request[2])) return;
  const names = [...new Set(request[1].split(/(?<=증명서)(?:이나|나|이랑|랑|하고|또는|와|과|및|,|·|\/)/))];
  if (names.length > 4 || !names.every(n => /^[가-힣]{2,8}증명서$/.test(n))) return;
  const matches = notices.filter(b => officialCampusUrl(b.url) && /증명\s*(?:서\s*)?발급/.test(b.title));
  if (matches.length !== 1) return;
  const [b] = matches;
  if (/정정|수정|중단|점검|제한|변경|중지/.test(b.title) || b.notices.length ||
      b.links.some(l => /정정|수정|중단|점검|제한|변경|중지/.test(l.label))) return;
  const rows = b.passages.filter(p => p.kind === "official" && p.url === b.url && !p.extraction && !p.fileName && !p.page);
  if (rows.length !== 1) return;
  const [row] = rows;
  const age = Date.parse(checkedAt) - campusPostingTime(row.postedAt ?? "");
  if (!(age >= 0 && age <= 366 * 86400000) || row.title !== b.title) return;
  const text = row.text;
  const body = text.replace(/○\s*[:：]\s*발급\s*,\s*×\s*[:：]\s*발급불가/, "");
  if (/발급\s*(?:중단|중지|제한|불가)|점검|폐쇄|이전\s*안내|예외|제외|이용\s*불가/.test(body)) return;
  if (!/○\s*[:：]\s*발급/.test(text)) return;
  const data = row.tableRows?.some(t => t.grid) ? gridLocations(row.tableRows, names) : legacyLocations(text, names);
  if (!data) return;
  const {listed, labels, quotes, counter, kiosks, online} = data;
  const id = "issuance";
  const refs = (quotes: string[]) => checkedRefs(quotes.map(quote => ({ passageId: id, quote, translation: "" })),
    new Map([[id, { ...row, id }]]), question);
  const places = refs(quotes), types = refs([...new Set(listed)]);
  if (places.length !== quotes.length || types.length !== new Set(listed).size) return;
  return {
    kind: "campus-info", question, checkedAt, title: "증명서 발급 장소", format: "overview",
    sources: [{ label: b.title, url: b.url }], notes: [],
    sections: [
      { heading: "발급 방법", text: ["인터넷 · " + online, "무인증명발급기 · " + kiosks, "팩스민원 · " + counter].join("\n"), evidence: places },
      { heading: "학교 안내에 적힌 증명서 이름", text: [...new Set(labels)].join("\n"), evidence: types },
    ],
  };
}

function gridLocations(rows: TableLine[], names: string[]) {
  const listed: string[] = [], labels: string[] = [];
  for (const name of names) {
    const matches = rows.filter(r => cellAt(r, "종류")?.split(/[()]/).includes(name));
    const [r] = matches;
    if (matches.length !== 1 || cellAt(r,"국문") !== "○" || r.grid.merged ||
        /불가|제한|전용|별도|이후|충족|경우|대상/.test(r.text)) return;
    listed.push(r.text);
    labels.push(cellAt(r,"종류")!);
  }
  const places = rows.filter(r => cellAt(r,"구분") === "장소");
  if (places.length !== 1) return;
  const [place] = places;
  const methods = rows.filter(r => r.grid.table === place.grid.table && cellAt(r,"구분") === "방법");
  if (methods.length !== 1 || cellAt(place,"인터넷") !== "인터넷") return;
  const online = cellAt(methods[0],"인터넷")?.match(/인터넷증명발급센터(?:\([가-힣A-Za-z]+\))?/)?.[0];
  const kiosks = cellAt(place,"무인증명발급");
  const counter = cellAt(place,"팩스민원");
  if (!online || !kiosks || !counter || !/층$/.test(kiosks) || !/센터$/.test(counter)) return;
  return {listed,labels,quotes:[place.text,methods[0].text],counter,kiosks,online};
}

function legacyLocations(text: string, names: string[]) {
  const kinds = /종류\s+내용\s+국문\s+영문\s+(.{1,900}?)\s+\d+\.\s*증명(?:서)?발급/s.exec(text);
  if (!kinds) return;
  const entries = [...kinds[1].matchAll(/(?:^|(?<=[○×]))\s*([^○×]+?)\s+([○×])\s*([○×])/g)];
  const listed: string[] = [], labels: string[] = [];
  for (const name of names) {
    const found = entries.filter(m => m[1].split(/\s/)[0].split(/[()]/).includes(name));
    if (found.length !== 1 || found[0][2] !== "○" || /불가|제한|전용|별도|이후|충족|경우|대상/.test(found[0][1])) return;
    listed.push(found[0][0].trim());
    labels.push(found[0][1].trim().split(/\s/)[0]);
  }
  const channels = [...text.matchAll(/구분\s+인터넷\s+팩스민원\s+무인증명발급\s+장소\s+인터넷\s+([가-힣]*(?:복지센터|주민센터))\s+([가-힣A-Za-z0-9 ,·]{1,75}층)\s+방법\s+1\.\s*(인터넷증명발급센터(?:\([가-힣A-Za-z]+\))?)(?=\s)/g)];
  if (channels.length !== 1) return;
  const [quote, counter, kiosks, online] = channels[0];
  return {listed,labels,quotes:[quote],counter,kiosks,online};
}
