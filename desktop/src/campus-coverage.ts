import { bodyKeys } from "./retrieval.ts";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CampusMenuStatus, CampusSiteStatus } from "./contracts.ts";
import type { Bundle } from "./documents.ts";

export type CampusMenuTarget = { title: string; url: string; group: string; menu?: number; dynamic?: boolean };
type Site = Pick<CampusSiteStatus, "name" | "url">;
type Entry = { keys?: string; target: CampusMenuTarget; result: CampusMenuStatus };
type ListedSite = Site & { checkedAt?: string; note?: string; entries: Entry[] };

export function classifyMenu(target: CampusMenuTarget): CampusMenuTarget {
  if (target.dynamic || target.menu) return target;
  const url = new URL(target.url);
  const interactive = /로그인|로그아웃|마이페이지|개인공지사항|대출조회|예약조회|신청\/조회|시설\s*예약|신청하기|회원가입|나의\s*도서관/.test(target.title)
    || /^\/(?:eds|search|myLibrary|myinfo|login|logout|member|user\/login)(?:\/|$)/i.test(url.pathname);
  return interactive ? { ...target, dynamic: true } : target;
}

export function createCampusCoverage(sites: Site[], directory?: string) {
  const state = new Map<string, ListedSite>(sites.map(site => [site.url, { ...site, entries: [] }]));
  const filename = directory ? join(directory, "nsu-guide-coverage.json") : undefined;
  const ready = (async () => {
    if (!filename) return;
    try {
      const previous = JSON.parse(await readFile(filename, "utf8")) as ListedSite[];
      for (const site of previous) {
        const match = state.get(site.url);
        if (match && Array.isArray(site.entries)) state.set(site.url, { ...site, name: match.name });
      }
    } catch { /* The official menus can be scanned again if there is no local record. */ }
  })();
  let dirty = false;

  async function save() {
    if (!directory || !filename || !dirty) return;
    await mkdir(directory, { recursive: true });
    await writeFile(filename + ".tmp", JSON.stringify([...state.values()]), { mode: 0o600 });
    await rename(filename + ".tmp", filename);
    dirty = false;
  }

  function listed(url: string, targets: CampusMenuTarget[]) {
    const site = state.get(url);
    if (!site) return;
    site.checkedAt = new Date().toISOString();
    site.note = targets.length ? undefined : "공개 메뉴 목록을 읽지 못했어요.";
    if (targets.length) {
      const previous = new Map(site.entries.map(entry => [entry.target.url, entry]));
      site.entries = [...new Map(targets.map(classifyMenu).map(target => [target.url, target])).values()].map(target => {
        const existing = previous.get(target.url)?.result;
        const prior = !target.dynamic && existing?.state !== "dynamic" && existing?.title === target.title ? existing : undefined;
        return {
          target, keys: prior && !target.dynamic ? previous.get(target.url)?.keys : undefined, result: { ...prior, title: target.title, url: target.url, group: target.group,
            state: target.dynamic ? "dynamic" : prior?.state ?? "pending" },
        };
      });
    }
    dirty = true;
  }

  function checked(target: CampusMenuTarget, bundle: Bundle | null) {
    const now = new Date().toISOString();
    for (const site of state.values()) {
      const entry = site.entries.find(row => row.target.url === target.url);
      if (!entry || entry.target.dynamic) continue;
      const hasText = Boolean(bundle?.passages.length);
      entry.keys = bundle ? bodyKeys(bundle.passages) : undefined;
      const note = bundle?.notices[0] ?? (hasText ? undefined : "본문 텍스트를 확인하지 못했어요.");
      entry.result = { ...entry.result, checkedAt: now, state: !hasText ? "failed" : note ? "partial" : "read", note };
      dirty = true;
    }
  }

  function nextBatch(mode: "read" | "retry" = "read") {
    const weight = ({ target, result }: Entry) => {
      const pending = result.state === "pending" ? 20 : 0;
      const mainTopics = /졸업\s*(?:논문|및 수료|인증)|모집\s*요강|교과과정|교육과정|이념 및 역사|학칙|교통안내|학과소개/;
      return pending + (mainTopics.test(target.title) ? 10 : 0);
    };
    const now = Date.now();
    const queues = [...state.values()].map(site => ({
      attempted: site.entries.filter(entry => entry.result.checkedAt).length,
      entries: site.entries.filter(({ target, result }) => !target.dynamic &&
        (mode === "retry" ? result.state === "failed" :
          result.state === "pending" || (result.state === "failed" && now - Date.parse(result.checkedAt ?? "") > 3_600_000) ||
          (Boolean(result.checkedAt) && now - Date.parse(result.checkedAt!) > 7 * 86400_000)),
      ).sort((a, b) => mode === "retry"
        ? (a.result.checkedAt ?? "").localeCompare(b.result.checkedAt ?? "")
        : weight(b) - weight(a)),
    }));
    const chosen = new Map<string, CampusMenuTarget>();
    while (chosen.size < 12) {
      const site = queues.filter(queue => queue.entries.length).sort((a, b) =>
        (mode === "retry" ? (a.entries[0].result.checkedAt ?? "").localeCompare(b.entries[0].result.checkedAt ?? "") : 0)
        || a.attempted - b.attempted)[0];
      const entry = site?.entries.shift();
      if (!entry) break;
      if (chosen.has(entry.target.url)) continue;
      chosen.set(entry.target.url, entry.target);
      site.attempted++;
    }
    return [...chosen.values()];
  }

  async function status(): Promise<CampusSiteStatus[]> {
    await ready;
    return [...state.values()].map(({ entries, ...site }) => ({ ...site, menus: entries.map(entry => ({ ...entry.result })) }));
  }

  async function hasLink(url: string) {
    await ready;
    return state.has(url) || [...state.values()].some(site => site.entries.some(({ target }) => target.url === url));
  }

  function listedTarget(matches:(target:CampusMenuTarget,owner:string)=>boolean) {
    for(const site of state.values()){
      const prior=site.entries.find(({target,result})=>!target.dynamic&&result.state!=="dynamic"&&matches(target,site.url));
      if(prior)return prior.target;
    }
  }

  function searchKeys(base:string) {
    return new Map((state.get(base)?.entries ?? []).map(entry=>[entry.target.url,entry.keys ?? ""]));
  }

  return { ready, searchKeys, status, listed, checked, nextBatch, save, hasLink, listedTarget };
}
