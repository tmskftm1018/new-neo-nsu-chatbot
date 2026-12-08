export type Claim = { id: string; text: string; excerpt: string; searchQuery?: string; alternateQuery?: string; searchOnly?: boolean };
export type Verdict = "supported" | "partial" | "contradicted" | "unresolved";
export type Evidence = { url: string; title: string; quote: string; relevance: string; translation?: string; sourceRole?: "primary" | "secondary" };
export type Investigation = { label: string; detail: string; url?: string };
export type Result = {
  verdict: Verdict;
  summary: string;
  limits: string;
  evidence: Evidence[];
  candidateSources?: Evidence[];
  investigation: Investigation[];
};

export const verdictLabels: Record<Verdict, string> = {
  supported: "근거와 일치",
  partial: "일부 확인",
  contradicted: "근거와 불일치",
  unresolved: "판단 보류",
};

export function normalized(text: string) {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function safeWebUrl(value: string) {
  if (value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (!host.includes(".") || host.endsWith(".local") || /^[\d.]+$/.test(host)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function validateEvidence<T extends Evidence>(items: T[], documents: Map<string, string>) {
  const checked: T[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const url = safeWebUrl(item.url);
    const quote = normalized(item.quote);
    const key = `${url}\n${quote}`;
    const original = url ? documents.get(url) : undefined;
    if (!url || !original || quote.length < 12 || !normalized(original).includes(quote) || seen.has(key)) continue;
    seen.add(key);
    checked.push({ ...item, url });
  }
  return checked;
}
