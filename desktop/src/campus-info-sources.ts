import { load } from "cheerio";
import { normalized } from "../../lib/verification.ts";
import { officialBody, publicHtml, readAdmissionsPdf } from "./documents.ts";
import type { Bundle, Reader } from "./documents.ts";
import { departments, relatedDepartments } from "./nsu-departments.ts";
import { nsuSite, readNsuMenu } from "./nsu-source.ts";
import { parallel } from "./campus-catalog.ts";
import { createCampusCoverage } from "./campus-coverage.ts";
import type { CampusMenuTarget } from "./campus-coverage.ts";
import { asksAdmissionOnlineSchedule } from "./admission-schedule.ts";

const school = "https://www.nsu.ac.kr/?m1=home";
const admissions = "https://www.namseoul.net/main.do";
const library = "https://nsulib.nsu.ac.kr/";
const dormitory = "https://elimdorm.nsu.ac.kr/";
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
  return admissionTypesIn(text).length > 0 ||
    /입시|입학\s*(?:전형|지원|요강|상담|결과|일정)|모집\s*요강|입결|최저학력|수능|학생부\s*(?:교과|종합)|합격자\s*발표|충원\s*합격|수험생|원서\s*접수/.test(text);
}

export function asksAdmissionGuideOverview(question: string) {
  return /^(?:(?:남서울대(?:학교)?|입학처(?:의)?|20\d{2}\s*학년도|최신)\s*)*(?:(?:정시|수시|편입학?)\s*)?모집\s*요강(?:을|은)?\s*(?:(?:좀|간단히|핵심만)\s*)?(?:알려\s*(?:줘|주세요)|보여\s*(?:줘|주세요)|요약\s*(?:해줘|해주세요))?[.?!\s]*$/.test(question.trim());
}
const thesis = /졸업\s*(?:논문|작품|시험|인증)|논문\s*(?:제목|주제|목록|예시)/;
const examples = /제목|주제|목록|예시|사례|뭐가\s*있|어떤\s*(?:논문|작품)/;
export const requestsThesisExamples = (question: string) => thesis.test(question) && examples.test(question);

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

function rankTargets(targets: Target[], question: string, area: "main" | "admission" | "department" | "institution", count: number) {
  const terms = (normalized(question).match(/[\p{L}][\p{L}\p{N}]*/gu) ?? []).map(word =>
    word.replace(/(?:에서는|에서|이야|인가요|주세요|알려줘|알려|알고|뭐야|까지|어떻게|은|는|이|가|을|를|에)$/, ""))
    .filter(word => word.length >= 2 && !/^(?:남서울대(?:학교)?|이번|학교|최신|관련|안내|기준|방법|언제|어디|학과|학부|정보|어떤|알려|보여줘|예시|목록|차이|전년도|올해)$/.test(word));
  const query = compact(question);
  const wantsThesis = thesis.test(question);
  const admissionTypes = area === "admission" ? admissionTypesIn(question) : [];
  const admissionTopic = /입결|입시\s*결과|등급|경쟁률|커트라인/.test(question) ? "입시결과" :
    /등록금/.test(question) ? "등록금" : /기출|공개\s*문제/.test(question) ? "공개문제" :
      /일정/.test(question) ? "일정안내" : admissionTypes.includes("계약학과") ? "학과소개" : "모집요강";
  return [...new Map(targets.map(row => [row.url, row])).values()].flatMap(row => {
    if (row.dynamic) return [];
    const title = compact(row.title);
    if (area === "main" && /남서울대학교 학과|글로벌남서울|외국인|NTUBE/.test(row.group) && !/외국인|국제|교환|유학/.test(question)) return [];
    if (row.menu && /^(?:대학생활|남서울소개|입학\/교육|종합알림|학과소개|학사안내|종합알림)$/.test(row.title) && !query.includes(title)) return [];
    if (area === "admission" && admissionTypes.length && /^(?:수시|정시|편입학|계약학과)$/.test(row.group) && !admissionTypes.includes(row.group)) return [];
    let score = terms.reduce((value, term) => value + (title.includes(compact(term)) ? Math.min(term.length, 8) : 0), 0);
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
    if (area === "admission" && admissionTypes.includes(row.group) && title === "모집요강") score += 9;
    if (area === "institution" && isLibraryQuestion.test(question) && /교내학위논문/.test(title) && /논문/.test(question)) score += 20;
    if (area === "institution" && row.group === "도서관 이용안내" &&
      (title === "대출규정" && /대출\s*(?:기간|규정|권수)|책.{0,12}빌|몇\s*권|반납|연체/.test(question))) score += 25;
    return score > 0 ? [{ row, score }] : [];
  }).sort((a, b) => b.score - a.score).slice(0, count).map(({ row }) => row);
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
  return admissionOutline(outline).map(row => {
    const heading = row.heading.replace(/\s/g, "");
    let score = words.filter(word => heading.includes(word)).length * 4;
    if (/서류/.test(question) && /제출서류|지원자격/.test(heading)) score += 12;
    if (overview || /언제|기간|마감|일정|접수|시각|시간/.test(question)) {
      if (/전형일정/.test(heading)) score += 18;
      if (/합격자발표|충원/.test(heading)) score += 10;
    }
    if (overview && /전형별모집인원|지원자격|전형방법/.test(heading)) score += 12;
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
  const admissionCache = new Map<string, Awaited<ReturnType<typeof readAdmissionsPdf>>>();
  const coverage = createCampusCoverage(campusSites, directory);

  async function getTargets(base: string, signal: AbortSignal, rescan = false) {
    const prior = navigationCache.get(base);
    if (!rescan && prior && Date.now() - prior.time < cacheTime) return prior.targets;
    try {
      const page = await api.html(base, signal);
      const menus = page && officialCampusUrl(page.url) ? menuTargets(page.html, page.url) : [];
      const targets = menus.length ? menus : page && officialCampusUrl(page.url) ? navigation(page.html, page.url) : [];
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
      coverage.listed(base, targets);
      if (targets.length) navigationCache.set(base, { time: Date.now(), targets });
      return targets;
    } catch { signal.throwIfAborted(); coverage.listed(base, []); return []; }
  }

  async function fetchTarget(target: Target, signal: AbortSignal, question?: string): Promise<Bundle | null> {
    try {
      if (!target.menu) {
        if (target.title === "모집요강" && new URL(target.url).hostname === "www.namseoul.net") {
          const page = await api.html(target.url, signal);
          const admission = page && officialCampusUrl(page.url) ? admissionsGuideOutline(page.html, page.url) : null;
          if (page && admission) {
            const inline = admissionEmbeddedPdf(page.html, admission);
            admission.admissionPdfUrl = inline;
            const overview = Boolean(question && asksAdmissionGuideOverview(question));
            const schedulePage = question && (overview || asksAdmissionOnlineSchedule(question))
              ? admissionOutline(admission).find(row => /^전형\s*일정$/.test(row.heading))?.page
              : undefined;
            const ranked = rankAdmissionOutline(admission, question ?? "");
            const pages = schedulePage ? [schedulePage] : overview ? [] :
              [...new Set(ranked.slice(0, 6).flatMap(entry => [entry.page, entry.page + 1]))].slice(0, 12);
            const cacheKey = inline + "\n" + pages.join(",") + "\n" + (schedulePage ?? "");
            let passages = inline ? admissionCache.get(cacheKey) : undefined;
            if (!passages && pages.length && question && inline && api.admissionPdf) {
              passages = await api.admissionPdf(inline, admission.title, admission.url, pages, signal, schedulePage);
              if (admissionCache.size >= 8) admissionCache.delete(admissionCache.keys().next().value!);
              admissionCache.set(cacheKey, passages);
            }
            if (!passages?.length && !overview && (!inline || !api.admissionPdf)) {
              const pdf = await reader.read(admission.links[0].url, admission.title, signal);
              passages = asOfficialCampusBundle(pdf, admission.title, admission.url)?.passages.filter(row => row.page);
            }
            if (passages?.length) {
              admission.passages.push(...passages);
              if (passages.some(row => row.admissionOnlineDates)) admission.notices.push("모집요강의 원서접수 행을 다시 읽어 날짜와 시각을 대조했어요.");
              else if (passages.some(row => !row.extraction)) admission.notices.push("모집요강에서 질문과 관련된 쪽을 읽었어요.");
            } else if (!question) {
              admission.notices.push("공식 목차를 확인했어요. PDF 본문은 확인하지 않았어요.");
            }
            return admission;
          }
        }
        return asOfficialCampusBundle(await reader.read(target.url, target.title, signal), target.title);
      }
      const { hostname } = new URL(target.url);
      const page = await api.menu(hostname, target.menu, signal);
      if (!page) return null;
      const html = page.content.data.html;
      const bundle = officialBody(html, page.title, target.url);
      bundle.passages = bundle.passages.map(row => ({ ...row, modifiedAt: page.last_modified_date, board: target.group }));
      if (!thesis.test(page.title)) return bundle;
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

  async function readTarget(target: Target, signal: AbortSignal, question?: string) {
    const bundle = await fetchTarget(target, signal, question);
    coverage.checked(target, bundle);
    return bundle;
  }

  async function updateCoverage(task: "scan" | "read", signal: AbortSignal) {
    await coverage.ready;
    try {
      if (task === "scan") await parallel(campusSites, 5, site => getTargets(site.url, signal, true));
      else await parallel(coverage.nextBatch(), 4, target => readTarget(target, signal));
      signal.throwIfAborted();
      return coverage.status();
    } finally { await coverage.save(); }
  }

  async function search(question: string, signal: AbortSignal) {
    await coverage.ready;
    const matched = relatedDepartments(question);
    const entry = isAdmissionsQuestion(question);
    const views: Array<{ base: string; area: Parameters<typeof rankTargets>[2]; limit: number }> = entry
      ? [{ base: admissions, area: "admission", limit: 3 }]
      : matched.length && requestsThesisExamples(question) ? [] : [{ base: school, area: "main", limit: matched.length ? 1 : 3 }];
    if (isLibraryQuestion.test(question)) views.unshift({ base: library, area: "institution", limit: 2 });
    if (isDormQuestion.test(question)) views.unshift({ base: dormitory, area: "institution", limit: 2 });
    for (const [base] of matched) views.unshift({ base, area: "department", limit: 2 });
    const groups = await Promise.all(views.map(async ({ base, area, limit }) => {
      const targets = await getTargets(base, signal);
      const relevant = area === "department" && requestsThesisExamples(question)
        ? targets.filter(target => /졸업\s*(?:논문|작품)/.test(target.title)) : targets;
      const selected = rankTargets(relevant, question, area, limit);
      if (!selected.length && area === "institution") return [{ title: base === library ? "성암기념중앙도서관" : "엘림생활관", group: "", url: base }];
      return selected;
    }));
    const targets = [...new Map(groups.flat().map(row => [row.url, row])).values()].slice(0, 6);
    const read = (await Promise.all(targets.map(target => readTarget(target, signal, question)))).filter((row): row is Bundle => Boolean(row?.passages.length));
    await coverage.save();
    return {
      bundles: [...new Map(read.map(bundle => [bundle.url, bundle])).values()],
      departments: matched.map(([, name]) => name),
      missed: targets.length - read.length,
    };
  }

  async function direct(address: string, signal: AbortSignal) {
    if (!officialCampusUrl(address)) return null;
    await coverage.ready;
    const url = new URL(address);
    if (nsuSite(address) && url.searchParams.get("m1")?.replace(/%$/, "") === "page" && !url.searchParams.has("board_content_id")) {
      const menu = Number(url.searchParams.get("menu_id")?.replace(/%$/, ""));
      if (Number.isSafeInteger(menu) && menu > 0) {
        const result = await readTarget({ title: "", url: address, group: "", menu }, signal);
        await coverage.save();
        if (result) return result;
      }
    }
    return asOfficialCampusBundle(await reader.read(address, "남서울대학교 공식 자료", signal));
  }

  return { search, direct, updateCoverage, coverageStatus: coverage.status, hasLink: coverage.hasLink };
}

export type CampusInfoSources = ReturnType<typeof createCampusInfoSources>;
