import {canReuseFreshGuide,createGuideBodyCache,guideCacheAddress} from "./campus-guide-cache.ts";
import { authorityGuideRoute, discoverOfficialOffices, isTypedGuideRequest, libraryGuideRoute } from "./campus-guide-routing.ts";
import { makeRetrievalProfile } from "./retrieval-evidence.ts";
import { noticeScopeGuard, regularLibraryQuestion } from "./notice-scope.ts";
import { gapScore } from "./investigation.ts";
import type { Investigation } from "./investigation.ts";
import { titleMatches } from "./semantic-search.ts";
import { menuText } from "./vector-format.ts";
import { missingAspects, planQuestion } from "./question-plan.ts";
import { bodyHits, queryTerms } from "./retrieval.ts";
import { load } from "cheerio";
import { normalized } from "../../lib/verification.ts";
import { officialBody, publicHtml, readAdmissionsPdf, recognizeOfficialImage } from "./documents.ts";
import type { Bundle, Reader } from "./documents.ts";
import { departments, relatedDepartments } from "./nsu-departments.ts";
import { nsuSite, readNsuMenu, bodyImageUrls, publicNsuMenuEndpoint, verifiedNsuPublicMenu } from "./nsu-source.ts";
import { parallel } from "./campus-catalog.ts";
import { createCampusCoverage, classifyMenu } from "./campus-coverage.ts";
import type { CampusMenuTarget } from "./campus-coverage.ts";
import { admissionDocumentMethods, asksAdmissionOnlineSchedule, firstSelectionEvents } from "./admission-schedule.ts";
import type { AdmissionTable } from "./admission-schedule.ts";
import { graduateAdmissionTarget } from "./graduate-admissions.ts";

const school = "https://www.nsu.ac.kr/?m1=home";
const admissions = "https://www.namseoul.net/main.do";
const selectionOutline = /합격자\s*발표.*등록/;
const library = "https://nsulib.nsu.ac.kr/";
const dormitory = "https://elimdorm.nsu.ac.kr/";
// A service's official university menu may list only staff and have no homepage link.
const servicePages = new Map([
  ["학생통합상담센터", "https://studentlife.nsu.ac.kr/user/content/content0103.do"],
]);
const cacheTime = 10 * 60_000;
type Target = CampusMenuTarget;
type MenuRow = { id?: unknown; title?: unknown; child_list?: MenuRow[]; content?: { type_code?: number; data?: unknown } };
type Sources = { html: typeof publicHtml; menu: typeof readNsuMenu; admissionPdf?: typeof readAdmissionsPdf };
const sources: Sources = { html: publicHtml, menu: readNsuMenu, admissionPdf: readAdmissionsPdf };
const campusSites = [
  { url: school, name: "남서울대 본사이트" },
  { url: admissions, name: "입학처" },
  { url: library, name: "성암기념중앙도서관" },
  { url: dormitory, name: "엘림생활관" },
  ...departments.map(([url, name]) => ({ url, name })),
];

const compact = (value: string) => normalized(value).replace(/[^\p{L}\p{N}]/gu, "");
const isLibraryQuestion = /도서관|학위\s*논문|열람실|도서\s*대출/;
const isDormQuestion = /기숙사|생활관|엘림/;
const admissionType = /(?:(?<![가-힣])|(?<=학년도))(수시|정시|편입학|편입|계약\s*학과)(?=$|[^가-힣]|모집|전형|원서|접수|요강|합격|지원|일정|에서|는|에|의|와|과)/g;
export function admissionTypesIn(text: string) {
  return [...new Set([...text.normalize("NFKC").matchAll(admissionType)]
    .map(([, type]) => type.replace(/\s/g, "").replace(/^편입$/, "편입학")))];
}

export function isAdmissionsQuestion(text: string) {
  if (graduateAdmissionTarget(text)) return false;
  return admissionTypesIn(text).length > 0 ||
    /입시|입학\s*(?:전형|지원|요강|상담|결과|일정)|모집\s*요강|입결|최저학력|수능|학생부\s*(?:교과|종합)|합격자\s*발표|충원\s*합격|수험생|원서\s*접수/.test(text);
}

export function asksAdmissionGuideOverview(question: string) {
  return /^(?:(?:남서울대(?:학교)?|입학처(?:의)?|20\d{2}\s*학년도|최신)\s*)*(?:(?:정시|수시|편입학?)\s*)?모집\s*요강(?:을|은)?\s*(?:(?:좀|간단히|핵심만)\s*)?(?:알려\s*(?:줘|주세요)|보여\s*(?:줘|주세요)|요약\s*(?:해줘|해주세요))?[.?!\s]*$/.test(question.trim());
}
const thesis = /졸업\s*(?:논문|작품|시험|인증)|논문\s*(?:제목|주제|목록|예시)/;
const examples = /제목|주제|목록|예시|사례|뭐가\s*있|어떤\s*(?:논문|작품)/;
export const requestsThesisExamples = (question: string) => thesis.test(question) && examples.test(question.replace(/(?:이?메일|전자우편|파일|메시지|게시글|공지)\s*제목/g, ""));

export function officialCampusUrl(address: string) {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    return nsuSite(url.href) || ["www.namseoul.net", "namseoul.net"].includes(url.hostname);
  } catch { return false; }
}

function linkOnSite(raw: unknown, parent: string) {
  if (typeof raw !== "string" || !raw || raw.startsWith("#")) return undefined;
  try {
    const url = new URL(raw, parent);
    url.hash = "";
    if (url.protocol === "http:") url.protocol = "https:";
    return officialCampusUrl(url.href) && url.href !== parent ? url.href : undefined;
  } catch { return undefined; }
}

export function menuTargets(html: string, base: string): Target[] {
  const embedded = html.match(/\bMENU_LIST\s*=\s*(\{[^\r\n]*\})\s*;/)?.[1];
  if (!embedded) return [];
  let tree: { list?: MenuRow[] };
  try { tree = JSON.parse(embedded); } catch { return []; }
  const address = new URL(base);
  function walk(rows: MenuRow[] | undefined, parents: string[], depth: number): Target[] {
    if (!Array.isArray(rows) || depth > 8) return [];
    return rows.flatMap(row => {
      if (typeof row?.title !== "string") return [];
      const title = row.title.trim();
      const menu = typeof row.id === "number" && Number.isSafeInteger(row.id) ? row.id : undefined;
      const children = walk(row.child_list, [...parents, title], depth + 1);
      const group = parents.join(" > ");
      if (!title || !menu || children.some(child => child.title === title)) return children;
      if (row.content?.type_code === 4) {
        const link = linkOnSite(row.content.data, base);
        return link ? [...children, { title, group, url: link }] : children;
      }
      const type = row.content?.type_code;
      if (type !== 5 && type !== 6 && type !== 7) return children;
      const url = new URL(address.pathname, address.origin);
      url.searchParams.set("m1", "page%");
      url.searchParams.set("menu_id", String(menu) + "%");
      return [...children, { title, group, url: url.href, menu, dynamic: type !== 5 }];
    });
  }
  return walk(tree.list, [], 0);
}

function navigation(html: string, base: string): Target[] {
  const $ = load(html);
  const items = $(".mnb_lg > li").toArray();
  if (items.length && new URL(base).hostname.endsWith("namseoul.net")) {
    return items.flatMap(item => {
      const group = $(item).children("a").text().trim();
      return $(item).find(".mnb_md a[href]").toArray().flatMap(anchor => {
        const title = $(anchor).text().trim();
        const url = linkOnSite($(anchor).attr("href"), base);
        return title && url ? [{ title, group, url }] : [];
      });
    });
  }
  return $("nav a[href], header a[href], .nav a[href], .gnbDiv a[href], .gnb-box a[href], #gnb a[href], #divTopMenu a[href], .depth_01 .sub-mn a[href]").toArray().flatMap(anchor => {
    const title = $(anchor).text().replace(/\s+/g, " ").trim();
    const url = linkOnSite($(anchor).attr("href"), base);
    return url && title.length > 1 && title.length <= 42 && new URL(url).hostname === new URL(base).hostname &&
      !/로그인|로그아웃|회원가입|관리자|개인정보/.test(title) ? [{ title, group: "", url }] : [];
  });
}

function libraryGuides(html: string, base: string): Target[] {
  const $ = load(html);
  return $('a[href^="/local/html/service_info"]').toArray().flatMap(anchor => {
    const url = linkOnSite($(anchor).attr("href"), base);
    const title = $(anchor).text().trim();
    return title && url && new URL(url).origin === new URL(library).origin
      ? [{ title, url, group: "도서관 이용안내" }] : [];
  });
}

export function admissionReferenceQuestion(question:string){
  return /시행\s*계획|전형\s*계획|기본\s*계획|발표\s*예정|공개\s*(?:일|여부)|(?:아직|이미).{0,15}(?:공개|발표|공고)|(?:공개|발표|공고)\s*(?:됐|되었|나왔)/.test(question);
}
const publicationGuide=/시행\s*계획|전형\s*계획|기본\s*계획|전형\s*일정|입학\s*일정|모집\s*계획|모집\s*요강/;

export function admissionReferencePdf(source:Bundle){
  if(!officialCampusUrl(source.url))return;
  const sourceUrl=new URL(source.url);
  if(!["www.namseoul.net","namseoul.net"].includes(sourceUrl.hostname))return;
  for(const link of source.links){
    if(link.publisherUrl&&link.publisherUrl!==source.url)continue;
    if(!officialCampusUrl(link.url)||!/(?:pdf|첨부|다운로드|시행\s*계획|전형\s*계획|모집\s*요강)/i.test(link.label))continue;
    const file=new URL(link.url);
    if(file.origin!==sourceUrl.origin)continue;
    const fileName=file.searchParams.get("ofn")??file.searchParams.get("sfn")??file.pathname;
    if(!/\.pdf$/i.test(fileName))continue;
    if(!/^\/file\/(?:download\.do|pdfDown\.pdf|(?:[A-Za-z0-9_-]+\/){0,4}[A-Za-z0-9_.%-]+\.pdf)$/i.test(file.pathname))continue;
    return file.href;
  }
}

export function rankTargets(targets: Target[], question: string, area: "main" | "admission" | "department" | "institution", count: number, keys = new Map<string,string>(), semantic = new Map<string,number>()) {
  const { expanded, topics } = planQuestion(question);
  const allTerms = [...new Set([...queryTerms(question), ...expanded])];
  // Don't double-count a stem and the same word with a Korean particle.
  const searchTerms = allTerms.filter(word => !allTerms.some(t => word.startsWith(t) &&
    /^(?:에서|에게|은|는|이|가|을|를|에|도|와|과|의|으로|이랑)$/.test(word.slice(t.length))));
  const terms = (normalized(question).match(/[\p{L}][\p{L}\p{N}]*/gu) ?? []).map(word =>
    word.replace(/(?:에서는|에서|이야|인가요|주세요|알려줘|알려|알고|뭐야|까지|어떻게|은|는|이|가|을|를|에)$/, ""))
    .filter(word => word.length >= 2 && !/^(?:남서울대(?:학교)?|이번|학교|최신|관련|안내|기준|방법|언제|어디|학과|학부|정보|어떤|알려|보여줘|예시|목록|차이|전년도|올해)$/.test(word));
  const query = compact(question);
  const wantsThesis = thesis.test(question);
  const admissionTypes = area === "admission" ? admissionTypesIn(question) : [];
  const admissionTopic = /입결|입시\s*결과|등급|경쟁률|커트라인/.test(question) ? "입시결과" :
    /등록금/.test(question) ? "등록금" : /기출|공개\s*문제/.test(question) ? "공개문제" :
      /일정/.test(question) && !firstSelectionEvents(question).length ? "일정안내" :
        admissionTypes.includes("계약학과") ? "학과소개" : "모집요강";
  const ranked = [...new Map(targets.map(row => [row.url, row])).values()].flatMap(row => {
    if (row.dynamic) return [];
    const title = compact(row.title);
    if (area === "main" && /남서울대학교 학과|글로벌남서울|외국인|NTUBE/.test(row.group) && !/외국인|국제|교환|유학|해외|다른\s*나라|외국\s*대학/.test(question)) return [];
    if (row.menu && /^(?:대학생활|남서울소개|입학\/교육|종합알림|학과소개|학사안내|종합알림)$/.test(row.title) && !query.includes(title)) return [];
    if (area === "admission" && admissionTypes.length && /^(?:수시|정시|편입학|계약학과)$/.test(row.group) && !admissionTypes.includes(row.group)) return [];
    let score = terms.reduce((value, term) => value + (title.includes(compact(term)) ? Math.min(term.length, 8) : 0), 0);
    score += expanded.filter(term => title.includes(compact(term))).length * 2;
    const hits = bodyHits(keys.get(row.url) ?? "", searchTerms);
    if (hits) score += Math.min(12, hits * 4);
    if (topics.some(t=>title.includes(compact(t)))) score += 14;
    if (title.length >= 3 && query.includes(title)) score += 12;
    if (area === "main" && /학교\s*소개|대학\s*소개|어떤\s*학교/.test(question) && /이념및역사|교육목적및인재상/.test(title)) score += 20;
    if (area === "main" && /조기\s*졸업|졸업\s*(?:요건|조건|학점|기준)|어떻게\s*졸업/.test(question) && title === "졸업및수료") score += 23;
    if (area === "main" && /통학|교통|셔틀|가는\s*길/.test(question) && /셔틀버스|통학버스|시내버스|지하철/.test(title)) score += 11;
    if (wantsThesis) {
      if (/졸업논문|졸업작품/.test(title)) score += 26;
      if (/졸업및수료|졸업인증|졸업요건|졸업시험/.test(title) && (!examples.test(question) || area === "main")) score += 11;
      if (/성적평가/.test(title) && area === "department") score -= 8;
    }
    if (area === "department") {
      if (/졸업/.test(question) && /졸업요건|졸업인증제|졸업심사/.test(title)) score += 20;
      if (/^(?:학과소개|학부소개|학과개요)$/.test(title)) score += 2;
      if (/교과|과목|교육과정|배우|배워|커리큘럼|수업/.test(question) && /교과과정|교육과정|교과목개요|이수체계/.test(title)) {
        score += /^(?:교과과정|교육과정)$/.test(title) ? 24 : 18;
      }
      if (/소개|어떤\s*학과|뭐\s*하는|비교|차이/.test(question) && /^(?:학과소개|학부소개|학과개요)$/.test(title)) score += 15;
      if (/진로|취업|졸업\s*후/.test(question) && /진로|취업/.test(title)) score += 14;
    }
    if (area === "admission" && title === admissionTopic) score += 18;
    if (area === "admission" && admissionReferenceQuestion(question) && publicationGuide.test(row.title)) {
      score += /계획/.test(row.title) ? 25 : 14;
    }
    if (area === "admission" && admissionTypes.includes(row.group) && title === "모집요강") score += 9;
    if (area === "institution" && isLibraryQuestion.test(question) && /교내학위논문/.test(title) && /논문/.test(question)) score += 20;
    if (area === "institution" && row.group === "도서관 이용안내" &&
      (title === "대출규정" && /대출\s*(?:기간|규정|권수)|책.{0,12}빌|몇\s*권|반납|연체/.test(question))) score += 25;
    const lexical = score;
    const similarity=semantic.get(menuText(row, keys.get(row.url)));
    if (similarity) score += 12 + Math.min(7, (similarity-.835)*135);
    return score > 0 ? [{ row, score, lexical }] : [];
  }).sort((a, b) => b.score - a.score);
  // Keep lexical evidence represented if semantic-only neighbours dominate.
  const best = ranked.reduce((max,item) => item.lexical > (max?.lexical ?? 0) ? item : max,
    undefined as (typeof ranked)[number] | undefined);
  if (best && best.lexical >= 8 && ranked.indexOf(best) >= 3) {
    ranked.splice(ranked.indexOf(best),1);
    ranked.splice(2,0,best);
  }
  return ranked.slice(0, count).map(({ row }) => row);
}

function linkedThesisFiles(html: string, parent: string) {
  const $ = load(html);
  return $("a[href], iframe[src], iframe[data-src]").toArray().flatMap(element => {
    try {
      const address = $(element).attr("href") || $(element).attr("src") || $(element).attr("data-src") || "";
      const url = new URL(address, parent);
      const id = url.hostname === "drive.google.com" && url.protocol === "https:" && !url.username && !url.port &&
        url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)\/(?:preview|view)\/?$/)?.[1];
      if (!id) return [];
      const label = $(element).text().trim() || $(element).attr("title") || "학과가 공개한 졸업논문 자료";
      return [{ label, preview: url.href, download: "https://drive.usercontent.google.com/download?export=download&id=" + id }];
    } catch { return []; }
  });
}

export function admissionsGuideOutline(html: string, parent: string): Bundle | null {
  const $ = load(html);
  const title = $(".content h3.el_lv1Heading").first().text().trim();
  if (!/모집\s*요강/.test(title)) return null;
  const outline: string[] = [];
  $("script:not([src])").each((_, element) => {
    const script = $(element).text();
    const literal = /\bvar\s+dataJson\s*=\s*JSON\.parse\(\s*("(?:[^"\\]|\\.)*")\s*\)/.exec(script)?.[1];
    if (!literal) return;
    try {
      const rows: unknown = JSON.parse(JSON.parse(literal)).data;
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(0, 80)) {
        if (Array.isArray(row) && Number.isSafeInteger(row[0]) && row[0] > 0 && typeof row[1] === "string" && row[1].trim()) {
          outline.push(row[1].trim() + " " + row[0] + "쪽");
        }
      }
    } catch { /* A page without a readable index can still show the official PDF link. */ }
  });
  const links = $('.content a[href^="/file/download.do"]').toArray().flatMap(anchor => {
    const url = linkOnSite($(anchor).attr("href"), parent);
    return url ? [{ id: "", kind: "page" as const, url, label: title + " PDF 다운로드", publisherUrl: parent }] : [];
  });
  if (!links.length) return null;
  const text = [title, ...new Set(outline)].join(" · ");
  return {
    title, url: parent, links, notices: [],
    passages: [{ id: "", title, text, url: parent, kind: "official" as const, board: "입학처 모집요강 목차" }],
  };
}

function admissionEmbeddedPdf(html: string, outlines: Bundle) {
  const file = new URL(outlines.links[0].url);
  const embedded = /\bPDFObject\.embed\(\s*"([^"]+)"/.exec(html)?.[1];
  const url = embedded ? linkOnSite(embedded, outlines.url) : undefined;
  if (!url) return undefined;
  const inline = new URL(url);
  if (inline.origin !== file.origin || inline.pathname !== "/file/pdfDown.pdf" || !inline.searchParams.get("sfn") ||
    inline.searchParams.get("sfn") !== file.searchParams.get("sfn")) return undefined;
  return inline.href;
}

export function admissionOutline(outline: Bundle) {
  const text = outline.passages.find(row => row.board === "입학처 모집요강 목차")?.text;
  return (text?.split(" · ").slice(1) ?? []).flatMap(quote => {
    const row = /^(.+)\s+(\d{1,3})쪽$/.exec(quote);
    if (!row || Number(row[2]) < 1 || Number(row[2]) > 180) return [];
    return [{ heading: row[1], page: Number(row[2]), quote }];
  });
}

export function rankAdmissionOutline(outline: Bundle, question: string) {
  const words = [...new Set((question.match(/[가-힣]{2,}/g) ?? []).filter(term => !/^(수시|정시|모집요강|알려줘|알려주세요)$/.test(term)))];
  const overview = asksAdmissionGuideOverview(question);
  const selection = firstSelectionEvents(question).length > 0;
  return admissionOutline(outline).map(row => {
    const heading = row.heading.replace(/\s/g, "");
    let score = words.filter(word => heading.includes(word)).length * 4;
    if (/서류/.test(question) && /제출서류|지원자격/.test(heading)) score += 12;
    if (overview || /언제|기간|마감|일정|접수|시각|시간/.test(question)) {
      if (/전형일정/.test(heading)) score += 18;
      if (/합격자발표|충원/.test(heading)) score += 10;
    }
    if (overview && /전형별모집인원|지원자격|전형방법/.test(heading)) score += 12;
    if (selection && selectionOutline.test(heading)) score += 26;
    return { ...row, score };
  }).sort((a, b) => b.score - a.score);
}

export function asOfficialCampusBundle(bundle: Bundle | null, title?: string, publisher?: string): Bundle | null {
  if (!bundle || !officialCampusUrl(bundle.url)) return null;
  return {
    ...bundle,
    title: title || bundle.title,
    passages: bundle.passages.filter(row => row.url && officialCampusUrl(row.url)).map(row => ({
      ...row, kind: "official", title: title || row.title, publisherUrl: publisher || row.publisherUrl,
    })),
  };
}

export function createCampusInfoSources(reader: Reader, api: Sources = sources, directory?: string) {
  const navigationCache = new Map<string, { time: number; targets: Target[] }>();
  const admissionCache = new Map<string, { time: number; passages: Awaited<ReturnType<typeof readAdmissionsPdf>> }>();
  const coverage = createCampusCoverage(campusSites, directory);
  const bodyCache = createGuideBodyCache(directory);
  const ready = Promise.all([coverage.ready,bodyCache.ready]);

  async function getTargets(base: string, signal: AbortSignal, rescan = false) {
    const prior = navigationCache.get(base);
    if (!rescan && prior && Date.now() - prior.time < cacheTime) return prior.targets;
    try {
      const page = await api.html(base, signal);
      const menus = page && officialCampusUrl(page.url) ? menuTargets(page.html, page.url) : [];
      const targets = menus.length ? menus : page && officialCampusUrl(page.url) ? navigation(page.html, page.url) : [];
      if(base===school&&page&&officialCampusUrl(page.url)&&
        ["www.nsu.ac.kr","nsu.ac.kr"].includes(new URL(page.url).hostname)){
        targets.push(...discoverOfficialOffices(page.html,page.url).filter(t=>!targets.some(existing=>existing.url===t.url)));
      }
      if (base === library && page && new URL(page.url).origin === new URL(library).origin) {
        const links = libraryGuides(page.html, page.url);
        targets.push(...links);
        const overview = links.find(target => new URL(target.url).pathname === "/local/html/service_info1");
        if (overview) {
          const index = await api.html(overview.url, signal).catch(() => null);
          signal.throwIfAborted();
          if (index && new URL(index.url).origin === new URL(library).origin) targets.push(...libraryGuides(index.html, index.url));
        }
      }
      targets.forEach((target, i) => { targets[i] = classifyMenu(target); });
      coverage.listed(base, targets);
      if (targets.length) navigationCache.set(base, { time: Date.now(), targets });
      return targets;
    } catch { signal.throwIfAborted(); coverage.listed(base, []); return []; }
  }

  async function fetchTarget(target: Target, signal: AbortSignal, question?: string, confinedOrigin?:string, guideIdentity?:string): Promise<Bundle | null> {
    try {
      if (!target.menu) {
        if (target.title === "모집요강" && new URL(target.url).hostname === "www.namseoul.net") {
          const page = await api.html(target.url, signal);
          const admission = page && officialCampusUrl(page.url) ? admissionsGuideOutline(page.html, page.url) : null;
          if (page && admission) {
            const inline = admissionEmbeddedPdf(page.html, admission);
            admission.admissionPdfUrl = inline;
            const overview = Boolean(question && asksAdmissionGuideOverview(question));
            const documentMethods = question ? admissionDocumentMethods(question) : [];
            const selectionDates = Boolean(question && firstSelectionEvents(question).length);
            const tableKind = selectionDates ? "first-selection" :
              question && (overview || documentMethods.length || asksAdmissionOnlineSchedule(question)) ? "application" : undefined;
            const heading = selectionDates ? selectionOutline : /^전형\s*일정$/;
            const schedulePage = tableKind ? admissionOutline(admission).find(row => heading.test(row.heading))?.page : undefined;
            const table: AdmissionTable | undefined = schedulePage && tableKind ? { page: schedulePage, kind: tableKind } : undefined;
            const ranked = rankAdmissionOutline(admission, question ?? "");
            const pages = schedulePage ? [schedulePage] : overview ? [] :
              [...new Set(ranked.slice(0, 6).flatMap(entry => [entry.page, entry.page + 1]))].slice(0, 12);
            const cacheKey = inline + "\n" + pages.join(",") + "\n" + (table?.kind ?? "");
            const prior = inline ? admissionCache.get(cacheKey) : undefined;
            let passages = prior && Date.now() - prior.time < cacheTime ? prior.passages : undefined;
            if (passages && tableKind === "application") {
              const cached = passages;
              const answerable = documentMethods.length ? documentMethods.every(method => cached.some(row => row.admissionDocumentDate?.method === method)) :
                cached.some(row => row.admissionOnlineDates);
              if (!answerable) passages = undefined;
            }
            if (!passages && pages.length && question && inline && api.admissionPdf) {
              passages = await api.admissionPdf(inline, admission.title, admission.url, pages, signal, table);
              if (passages.length) {
                if (admissionCache.size >= 8) admissionCache.delete(admissionCache.keys().next().value!);
                admissionCache.set(cacheKey, { time: Date.now(), passages });
              }
            }
            if (!passages?.length && !overview && (!inline || !api.admissionPdf)) {
              const pdf = await reader.read(admission.links[0].url, admission.title, signal);
              passages = asOfficialCampusBundle(pdf, admission.title, admission.url)?.passages.filter(row => row.page);
            }
            if (passages?.length) {
              admission.passages.push(...passages);
              if (passages.some(row => row.admissionSelectionDate)) admission.notices.push("모집요강의 최초 합격자 일정 행에서 날짜와 시각을 대조했어요.");
              else if (passages.some(row => row.admissionDocumentDate || row.admissionOnlineDates)) {
                admission.notices.push("모집요강 전형일정 표에서 확인한 날짜를 다시 대조했어요.");
              }
              else if (passages.some(row => !row.extraction)) admission.notices.push("모집요강에서 질문과 관련된 쪽을 읽었어요.");
            } else if (!question) {
              admission.notices.push("공식 목차를 확인했어요. PDF 본문은 확인하지 않았어요.");
            }
            return admission;
          }
        }
        if (!officialCampusUrl(target.url) || classifyMenu(target).dynamic) return null;
        const reference=Boolean(question&&isAdmissionsQuestion(question)&&admissionReferenceQuestion(question)&&publicationGuide.test(target.title));
        const initial=new URL(target.url);
        const permit=(expected:URL)=>(raw:string)=>{
          if(!officialCampusUrl(raw))return false;
          const candidate=new URL(raw);
          return candidate.origin===expected.origin&&candidate.pathname===expected.pathname;
        };
        const inOffice=(address:string)=>officialCampusUrl(address)&&new URL(address).origin===confinedOrigin;
        const bundle = asOfficialCampusBundle(await reader.read(target.url, target.title, signal,
          guideIdentity?(address=>guideCacheAddress(address)===guideIdentity):confinedOrigin?inOffice:reference?permit(initial):undefined),reference?undefined:target.title);
        if(bundle&&reference){
          const pdf=admissionReferencePdf(bundle);
          if(pdf){
            const file=asOfficialCampusBundle(await reader.read(pdf,bundle.title,signal,permit(new URL(pdf))).catch(()=>{
              signal.throwIfAborted();return null;
            }),bundle.title,bundle.url);
            if(file&&new URL(file.url).origin===new URL(bundle.url).origin){
              const rows=file.passages.filter(p=>p.page&&p.url===file.url&&p.publisherUrl===bundle.url);
              bundle.passages.push(...rows);
            }
          }
        }
        const address = new URL(target.url);
        if ((!bundle?.passages.length) && !confinedOrigin && question && address.hostname === "gr.nsu.ac.kr" && /^\/kor\/\d+\/dept\/\d+$/.test(address.pathname)) {
          address.hostname = "meta.nsu.ac.kr";
          address.searchParams.set("tab", "A");
          return asOfficialCampusBundle(await reader.read(address.href, target.title, signal), target.title);
        }
        return bundle;
      }
      const { hostname } = new URL(target.url);
      const received = await api.menu(hostname, target.menu, signal);
      const page = guideIdentity ? verifiedNsuPublicMenu(received,target.menu) : received;
      if (!page) return null;
      const html = page.content.data.html;
      const bundle = officialBody(html, page.title, target.url);
      bundle.passages = bundle.passages.map(row => ({ ...row, modifiedAt: page.last_modified_date, board: target.group }));
      if (!bundle.passages.length) {
        const $ = load(html);
        if ($("img[src]").length) {
          // Keep unverified image text separate from passages for model answers.
          if (question) {
            for (const image of bodyImageUrls(html, target.url).slice(0, 2)) {
              const rows = await recognizeOfficialImage(reader,image,target.url,page.title,"안내 이미지",signal)
                .catch(() => {signal.throwIfAborted();return [];});
              bundle.passages.push(...rows.map(row => ({...row,board:target.group,modifiedAt:page.last_modified_date})));
              if (rows.length) break;
            }
          }
          bundle.notices.push(bundle.passages.length ? "이미지로 된 안내를 자동 인식했어요. 세부 내용은 공식 이미지에서 확인해 주세요." :
            "이미지로 된 안내예요. 공식 페이지에서 내용을 확인해 주세요.");
        }
        else if (!bundle.links.length) bundle.notices.push("학교가 전달한 메뉴에 읽을 수 있는 본문이 없어요.");
      }
      if (guideIdentity || !thesis.test(page.title)) return bundle;
      const files = linkedThesisFiles(html, target.url).slice(0, 3);
      const documents = await Promise.all(files.map(async file => {
        const read = await reader.read(file.download, file.label, signal);
        const restricted = Boolean(read?.passages.some(row => /owner hasn't given you permission|can't download this file|다운로드 권한|다운로드할 수 없습/.test(row.text.toLowerCase())));
        const passages = (read?.passages ?? []).filter(row => row.page).map(row => ({
          ...row, kind: "official" as const, title: page.title, publisherUrl: target.url, board: target.group,
        }));
        return { passages, restricted };
      }));
      bundle.passages.push(...documents.flatMap(document => document.passages));
      for (const [index, file] of files.entries()) {
        const document = documents[index];
        if (!document.passages.length) bundle.notices.push(document.restricted ?
          "학과가 연결한 파일은 소유자가 다운로드를 제한하고 있어요. 공식 페이지에서 열람할 수 있어요." :
          "학과 페이지의 졸업논문 첨부 본문을 읽지 못했어요. 링크에서 자료를 확인할 수 있어요.");
        bundle.links.push({ id: "", kind: "page", label: file.label, url: file.preview, publisherUrl: target.url });
      }
      return bundle;
    } catch { signal.throwIfAborted(); return null; }
  }

  async function readTarget(target: Target, signal: AbortSignal, question?: string, confinedOrigin?:string, store = true, guideIdentity?:string) {
    signal.throwIfAborted();
    if(store&&question&&!confinedOrigin&&!guideIdentity&&canReuseFreshGuide(question)&&
       !isAdmissionsQuestion(question)&&!thesis.test(question)&&!thesis.test(target.title)&&
       !/센터|지원처|상담소|연구소|지원실|공고|게시판|양식|규정집|다운로드/.test(target.title)&&
       !/학기|모집|공고|학년도|장학|선발|일정/.test(question)&&planQuestion(question).fields.length){
      const cached=bodyCache.read(target);
      if(cached&&officialCampusUrl(cached.url)&&!missingAspects(question,cached.passages).length&&
         noticeScopeGuard(question).validBundle(cached))return cached;
    }
    const bundle = await fetchTarget(target, signal, question, confinedOrigin,guideIdentity);
    coverage.checked(target, bundle);
    if(store)bodyCache.remember(target,bundle);
    return bundle;
  }
  const persist = () => Promise.all([coverage.save(),bodyCache.save()]);

  type GuideCheck = {guideScore:(title:string)=>number;coverage:(text:string)=>number;desired:number;topicMatches?:(body:string,title:string)=>boolean};
  function cachedGuide(origin:string, check:GuideCheck, historical=false) {
    const ranked = bodyCache.targets(origin)
      .map(t=>({t,score:check.guideScore(t.title)})).filter(row=>row.score>0)
      .sort((a,b)=>b.score-a.score).slice(0,4);
    for(const {t} of ranked){
      const b=bodyCache.read(t,historical);
      if(b&&check.coverage(b.passages.map(p=>p.text.replace(/\s+/g," ")).join("\n"))>=check.desired){
        const source=b.passages.map(p=>p.text).join("\n");
        if(check.topicMatches&&!check.topicMatches(source,t.title))continue;
        if(historical)b.passages=b.passages.filter(p=>check.coverage(p.text.replace(/\s+/g," "))>0);
        return b;
      }
    }
  }

  // Offline evidence must come from one verified guide, under its original
  // authority. Do not fetch, supplement from the catalogue or mix snapshots.
  async function snapshot(topic:string,signal:AbortSignal,historical=true) {
    await ready;
    signal.throwIfAborted();
    const route=libraryGuideRoute(topic);
    if(route&&!route.calendar&&!noticeScopeGuard(topic).year&&(historical||route.loan&&!route.rooms)){
      return cachedGuide(new URL(library).origin,{...route,guideScore:route.score},historical);
    }
    if(route||!isTypedGuideRequest(topic))return;
    const previous=await coverage.status();
    const stored=(previous.find(site=>site.url===school)?.menus??[]).filter(t=>t.state!=="dynamic")
      .map(t=>({title:t.title,url:t.url,group:t.group}));
    const office=authorityGuideRoute(topic,stored.filter(t=>officialCampusUrl(t.url)&&nsuSite(t.url)));
    if(!office?.exact)return;
    return cachedGuide(new URL(office.office.url).origin,{
      ...office,guideScore:t=>office.publicGuide(t)?office.guideScore(t):0,
    },historical);
  }

  // A fresh, complete static service guide can answer a routine question
  // before fetching navigation menus or unrelated notice boards.
  async function freshGuide(question:string,signal:AbortSignal) {
    if(!canReuseFreshGuide(question)||isAdmissionsQuestion(question)||thesis.test(question)||
       relatedDepartments(question).length||noticeScopeGuard(question).named||
       /일정|선발|모집|장학|정규|학기|대상자|비교|자격|신청|서류|예외|제외/.test(question))return;
    const b=await snapshot(question,signal,false);
    if(!b||!officialCampusUrl(b.url)||missingAspects(question,b.passages).length||
       !noticeScopeGuard(question).validBundle(b))return;
    const group=question.match(/대학원생|학부생|졸업생|신입생|재학생|휴학생|교직원/g)??[];
    if(group.some(g=>!b.passages.some(p=>p.text.includes(g))))return;
    return b;
  }

  async function updateCoverage(task: "scan" | "read" | "retry", signal: AbortSignal) {
    await ready;
    try {
      if (task === "scan") await parallel(campusSites, 5, site => getTargets(site.url, signal, true));
      else await parallel(coverage.nextBatch(task), 3, target => readTarget(target, signal));
      signal.throwIfAborted();
      return coverage.status();
    } finally { await persist(); }
  }

  // Follow only the official site linked by a matching institution, then at most
  // two service pages on that site. Do not send the query to a third-party search.
  async function serviceGuides(question:string, read:Bundle[], signal:AbortSignal) {
    const intent = /운영|이용|시간|몇\s*시|근무|문을?\s*(?:열|닫)|개관|폐관|휴무|연락처|문의|전화|위치|대여|빌릴/;
    if (!intent.test(question)) return [];
    const owner = read.find(bundle=>/센터|지원처|상담소|연구소|지원실/.test(bundle.title) &&
      (compact(question).includes(compact(bundle.title)) ||
       queryTerms(question).some(word=>word.length>=4 && compact(bundle.title).includes(word))));
    if (!owner) return [];
    const linked=owner.links.flatMap(link=>{
      const url=linkOnSite(link.url,owner.url);
      if(!url || !nsuSite(url) || new URL(url).host===new URL(owner.url).host ||
         !/홈페이지|바로가기|센터|지원처|상담소|연구소|지원실|nsu\.ac\.kr/.test(link.label)) return [];
      return [url];
    })[0];
    if (!linked) {
      const page = servicePages.get(compact(owner.title));
      if (!page || !officialCampusUrl(page)) return [];
      const guide = await readTarget({url:page,title:owner.title,group:"기관 이용안내"},signal,question);
      return guide?.passages.length && new URL(guide.url).origin === new URL(page).origin ? [guide] : [];
    }
    const targets=await getTargets(linked,signal);
    const relevant=targets.filter(t=>!t.dynamic && officialCampusUrl(t.url) && new URL(t.url).hostname===new URL(linked).hostname &&
      !/로그인|예약하기|신청하기|게시판|공지사항/.test(t.title));
    const extra = /위치|전화|문의|연락처/.test(question) ? "오시는길 연락처 직원현황 조직도" : "이용안내 운영시간 이용시간 이용방법";
    const ranked=rankTargets(relevant,question+" "+extra,"institution",2);
    const selected=ranked.length ? ranked : [{url:linked,title:owner.title,group:""}];
    const pages=await parallel(selected,2,t=>readTarget(t,signal,question));
    return pages.filter((b): b is Bundle => Boolean(b?.passages.length && new URL(b.url).hostname===new URL(linked).hostname));
  }

  async function authorityGuides(question:string, targets:Target[], signal:AbortSignal){
    const previous=await coverage.status();
    const stored=(previous.find(site=>site.url===school)?.menus??[]).filter(t=>t.state!=="dynamic")
      .map(t=>({title:t.title,url:t.url,group:t.group}));
    const route=authorityGuideRoute(question,[...targets,...stored].filter(t=>officialCampusUrl(t.url)&&nsuSite(t.url)&&
      !["www.nsu.ac.kr","nsu.ac.kr"].includes(new URL(t.url).hostname)));
    if(!route)return;
    signal.throwIfAborted();
    const { office, exact }=route;
    const origin=new URL(office.url).origin;
    if(exact&&canReuseFreshGuide(question)){
      const cached=cachedGuide(origin,{...route,guideScore:t=>route.publicGuide(t)?route.guideScore(t):0});
      if(cached&&!missingAspects(question,cached.passages).length)return {bundles:[cached],authority:{name:office.title,origin,onlyOrigin:false}};
    }
    const links=await getTargets(office.url,signal);
    const seen=new Set<string>();
    const priority=links.filter(t=>!t.dynamic&&officialCampusUrl(t.url)&&new URL(t.url).origin===origin&&
      !seen.has(t.url)&&Boolean(seen.add(t.url))&&route.publicGuide(t.title))
      .map(t=>({target:t,score:route.guideScore(t.title)})).filter(row=>row.score>0)
      .sort((a,b)=>b.score-a.score).slice(0,2).map(row=>row.target);
    const selected=priority.length?priority:[office];
    const qualified:{bundle:Bundle;coverage:number}[]=[];
    for(const target of selected){
      const b=await readTarget(target,signal,question,origin);
      if(!b||!officialCampusUrl(b.url)||new URL(b.url).origin!==origin)continue;
      const coverage=route.coverage(b.passages.filter(p=>p.kind==="official"&&!p.extraction&&
        p.url&&officialCampusUrl(p.url)&&new URL(p.url).origin===origin).map(p=>p.text).join("\n"));
      if(coverage>0)qualified.push({bundle:b,coverage});
      if(coverage>=route.desired)break;
    }
    qualified.sort((a,b)=>b.coverage-a.coverage);
    return {bundles:qualified.slice(0,1).map(row=>row.bundle),
      authority:exact?{name:office.title,origin,onlyOrigin:false}:undefined};
  }

  async function verifiedLibraryGuides(question:string,route:NonNullable<ReturnType<typeof libraryGuideRoute>>,signal:AbortSignal){
    const origin=new URL(library).origin;
    if(route.loan&&!route.rooms&&canReuseFreshGuide(question)){
      const cached=cachedGuide(origin,{...route,guideScore:route.score});
      if(cached&&!missingAspects(question,cached.passages).length)return [cached];
    }
    const targets=await getTargets(library,signal);
    const seen=new Set<string>();
    const ranked=targets.filter(t=>!t.dynamic&&officialCampusUrl(t.url)&&new URL(t.url).origin===origin&&
      !seen.has(t.url)&&Boolean(seen.add(t.url)))
      .map(t=>({t,score:route.score(t.title)})).filter(row=>row.score>0).sort((a,b)=>b.score-a.score);
    const qualified:{bundle:Bundle;coverage:number}[]=[];
    for(const {t} of ranked.slice(0,2)){
      const b=await readTarget(t,signal,question,origin);
      if(!b||!officialCampusUrl(b.url)||new URL(b.url).origin!==origin)continue;
      const text=b.passages.filter(p=>p.kind==="official"&&!p.extraction&&p.url&&officialCampusUrl(p.url)&&
        new URL(p.url).origin===origin).map(p=>p.text.replace(/\s+/g," ")).join("\n");
      const coverage=route.coverage(text);
      if(coverage>0)qualified.push({bundle:b,coverage});
      if(coverage>=route.desired)break;
    }
    // Probe the strongest official page first; explore one alternative if
    // some requested details are missing. Never knit two policies together.
    qualified.sort((a,b)=>b.coverage-a.coverage);
    return qualified.slice(0,1).map(row=>row.bundle);
  }

  async function search(question: string, signal: AbortSignal, run?:Investigation) {
    await ready;
    signal.throwIfAborted();
    const matched = relatedDepartments(question);
    const libraryRoute=libraryGuideRoute(question);
    const period = regularLibraryQuestion(question)||libraryRoute?.rooms?noticeScopeGuard(question):undefined;
    // A timeless service page can describe today's weekday hours, not a
    // specified past term. Dated library posts belong to the notice catalog.
    if(period?.year){
      return {bundles:[],departments:matched.map(([,name])=>name),missed:0};
    }
    if(libraryRoute&&!libraryRoute.calendar&&!period?.year){
      const domains={name:"도서관",origin:new URL(library).origin,onlyOrigin:true};
      const matched=await verifiedLibraryGuides(question,libraryRoute,signal);
      await persist();
      return {bundles:matched,departments:[],missed:matched.length?0:1,authority:domains};
    }
    const entry = isAdmissionsQuestion(question);
    const views: Array<{ base: string; area: Parameters<typeof rankTargets>[2]; limit: number }> = entry
      ? [{ base: admissions, area: "admission", limit: 3 }]
      : matched.length && requestsThesisExamples(question) ? [] : [{ base: school, area: "main", limit: matched.length ? 1 : 3 }];
    if (isLibraryQuestion.test(question)) views.unshift({ base: library, area: "institution", limit: 2 });
    if (isDormQuestion.test(question)) views.unshift({ base: dormitory, area: "institution", limit: 2 });
    for (const [base] of matched) views.unshift({ base, area: "department", limit: 2 });
    const guard=noticeScopeGuard(question);
    const profile=makeRetrievalProfile(question,guard,queryTerms(question));
    const mainTargets=!entry&&!matched.length&&!requestsThesisExamples(question)&&
      !guard.year&&!guard.term&&!guard.named&&isTypedGuideRequest(question)?getTargets(school,signal):undefined;
    const clues = new Map<string,string>();
    const authority=mainTargets?await authorityGuides(question,await mainTargets,signal):undefined;
    // An explicitly named office outranks an unrelated general guide. If the
    // office produced no valid evidence, let the caller abstain rather than
    // guess from a different authority's similar numbers.
    if(authority?.authority){
      await persist();
      return {bundles:authority.bundles,departments:[],missed:authority.bundles.length?0:1,authority:authority.authority};
    }
    const groups = await Promise.all(views.map(async ({ base, area, limit }) => {
      const targets = await (base===school&&mainTargets?mainTargets:getTargets(base, signal));
      const relevant = area === "department" && requestsThesisExamples(question)
        ? targets.filter(target => /졸업\s*(?:논문|작품)/.test(target.title)) : targets;
      const indexed=coverage.searchKeys(base);
      for(const [url,text] of indexed) clues.set(url,text);
      const similarities = entry || requestsThesisExamples(question) ? undefined :
        await titleMatches(run?.semantic,question,relevant.filter(t=>!t.dynamic).map(t=>menuText(t,indexed.get(t.url))));
      const selected = rankTargets(relevant.filter(t=>profile.acceptsTitle(t.title)), question, area, limit * 3, indexed, similarities);
      if (!selected.length && area === "institution") return [{ title: base === library ? "성암기념중앙도서관" : "엘림생활관", group: "", url: base }];
      return selected;
    }));
    const first = groups.flatMap((group,i)=>group.slice(0,views[i].limit));
    const spare = groups.flatMap((group,i)=>group.slice(views[i].limit));
    const targets = [...new Map([...first,...spare].map(row => [row.url, row])).values()].slice(0, 9);
    const wanted = Math.min(6,new Set(first.map(row=>row.url)).size);
    const read:Bundle[] = [];
    const previews:Bundle[] = [];
    let attempted = 0;
    while(read.length<wanted && attempted<targets.length) {
      const batch=targets.slice(attempted,attempted+wanted-read.length);
      attempted+=batch.length;
      const results=await parallel(batch,3,target=>readTarget(target,signal,question));
      for (const row of results) {
        if (!row) continue;
        if (row.passages.some(p => !p.extraction || p.page)) read.push(row);
        else if (row.notices.length && targets.slice(0, wanted).some(t=>t.url === row.url)) previews.push(row);
      }
    }
    // "Readable" does not mean the requested details were found.
    const gaps = missingAspects(question, read.flatMap(bundle => bundle.passages));
    if (gaps.length && attempted < targets.length && !entry && (!run || run.reserve("학교 안내",gaps))) {
      signal.throwIfAborted();
      const batch = targets.slice(attempted)
        .sort((a,b)=>gapScore(b.title,gaps)-gapScore(a.title,gaps)).slice(0,2);
      attempted += batch.length;
      const results = await parallel(batch, 2, target => readTarget(target, signal, question));
      read.push(...results.filter((row): row is Bundle => Boolean(row?.passages.length)));
    }
    const guides=entry ? [] : await serviceGuides(question,read,signal);
    await persist();
    return {
      bundles: [...new Map([...(authority?.bundles??[]),...guides,...read,...previews].map(bundle => [bundle.url, bundle])).values()],
      departments: matched.map(([, name]) => name),
      missed: attempted - read.length,
    };
  }

  // Dry run: only routes already discovered in the current profile, under
  // that exact institution. No credentials, synthetic IDs or transport
  // substitutions. Caller must treat the advertised methods separately.
  async function registeredGuideTransport(address:string){
    await ready;
    const identity=guideCacheAddress(address);
    if(!directory||!identity)return;
    const registered=new URL(identity);
    const menuId=registered.search?Number(registered.searchParams.get("menu_id")):0;
    const target=coverage.listedTarget((t,owner)=>
      guideCacheAddress(t.url)===identity&&new URL(owner).origin===registered.origin&&
      (menuId ? t.menu===menuId : t.menu===undefined));
    if(!target||!target.title.trim())return;
    const transport=menuId ? {
      kind:"public-cms-menu" as const,method:"POST" as const,url:registered.origin+publicNsuMenuEndpoint,
      menuId,publisherUrl:target.url,
    } : {
      kind:"public-html" as const,method:"GET" as const,url:target.url,publisherUrl:target.url,
    };
    return {target,identity,origin:registered.origin,transport};
  }

  async function guidePrimePlan(address:string) {
    return (await registeredGuideTransport(address))?.transport;
  }

  async function primeGuidesExact(address:string,signal:AbortSignal,kind:"public-html"|"public-cms-menu") {
    const approved=await registeredGuideTransport(address);
    signal.throwIfAborted();
    if(!approved||approved.transport.kind!==kind)return false;
    const {target,origin,identity}=approved;
    await readTarget(target,signal,undefined,origin,true,identity);
    await persist();
    return Boolean(bodyCache.read(target));
  }

  // No HTTP route or auto/retrospective activation. A GET-only rehearsal
  // calling its existing hook cannot issue a CMS POST.
  const primeGuideBody=(address:string,signal:AbortSignal)=>primeGuidesExact(address,signal,"public-html");
  const primeRegisteredCmsGuideBody=(address:string,signal:AbortSignal)=>primeGuidesExact(address,signal,"public-cms-menu");

  async function direct(address: string, signal: AbortSignal) {
    if (!officialCampusUrl(address)) return null;
    await coverage.ready;
    const url = new URL(address);
    if (nsuSite(address) && url.searchParams.get("m1")?.replace(/%$/, "") === "page" && !url.searchParams.has("board_content_id")) {
      const menu = Number(url.searchParams.get("menu_id")?.replace(/%$/, ""));
      if (Number.isSafeInteger(menu) && menu > 0) {
        const result = await readTarget({ title: "", url: address, group: "", menu }, signal, undefined, undefined, false);
        await coverage.save();
        if (result) return result;
      }
    }
    return asOfficialCampusBundle(await reader.read(address, "남서울대학교 공식 자료", signal));
  }

  return { search, snapshot, freshGuide, guidePrimePlan, primeGuideBody, primeRegisteredCmsGuideBody, direct, updateCoverage, coverageStatus: coverage.status, hasLink: coverage.hasLink };
}

export type CampusInfoSources = ReturnType<typeof createCampusInfoSources>;
