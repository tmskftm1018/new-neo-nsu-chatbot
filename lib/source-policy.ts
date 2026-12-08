export const institutionalDomains = [
  "go.kr", "law.go.kr", "korea.kr", "kosis.kr", "bok.or.kr", "kdi.re.kr", "kasi.re.kr",
  "nasa.gov", "noaa.gov", "usgs.gov", "nih.gov", "cdc.gov", "fda.gov", "census.gov", "bls.gov",
  "gov.uk", "europa.eu", "esa.int", "who.int", "un.org", "oecd.org", "worldbank.org", "imf.org",
  "nature.com", "science.org", "thelancet.com", "nejm.org", "bmj.com", "pnas.org", "plos.org",
  "sciencedirect.com", "springer.com", "wiley.com", "jstor.org", "acm.org", "ieee.org",
];

export const excludedDomains = [
  "namu.wiki", "namu.moe", "thewiki.kr", "rigvedawiki.net", "wikipedia.org", "wikimedia.org",
  "wikidata.org", "wiktionary.org", "wiki.gg", "fandom.com", "miraheze.org", "wikia.com",
  "blog.naver.com", "cafe.naver.com", "kin.naver.com", "brunch.co.kr", "tistory.com", "blogspot.com",
  "wordpress.com", "medium.com", "velog.io", "tumblr.com", "reddit.com", "quora.com", "dcinside.com",
  "fmkorea.com", "theqoo.net", "clien.net", "instiz.net", "youtube.com", "youtu.be", "facebook.com",
  "instagram.com", "tiktok.com", "twitter.com", "x.com", "threads.net",
];

const newsroomDomains = ["reuters.com", "apnews.com", "afp.com", "bbc.com", "bbc.co.uk", "yna.co.kr", "kbs.co.kr", "imbc.com", "sbs.co.kr", "ytn.co.kr"];
const institutionalSuffix = /\.(?:gov|edu|mil|go\.(?:kr|jp|id)|gov\.(?:uk|au|nz|in|sg|hk|tw|cn|br|mx)|gob\.(?:es|mx|cl|ar)|gouv\.fr|gc\.ca|admin\.ch|ac\.(?:kr|uk|jp)|edu\.(?:au|sg|tw)|re\.kr)$/;
const matchesDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export type SourceTier = "institutional" | "newsroom" | "unclassified";
export const sourcePriority: Record<SourceTier, number> = { institutional: 0, newsroom: 1, unclassified: 2 };

export function sourceTier(url: string): SourceTier | "excluded" {
  const { hostname, pathname } = new URL(url);
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (excludedDomains.some(domain => matchesDomain(host, domain)) || /(?:^|\.)(?:wiki|forum|forums|community|blog)\./.test(host)) return "excluded";
  if (/(?:^|\/)(?:~[^/]+|wiki|forum|forums|community)(?:\/|$)/i.test(pathname)) return "excluded";
  if (institutionalSuffix.test(host) || institutionalDomains.some(domain => matchesDomain(host, domain))) return "institutional";
  if (newsroomDomains.some(domain => matchesDomain(host, domain))) return "newsroom";
  return "unclassified";
}
