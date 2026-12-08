export const clean = (value: string) => value.replace(/\s+/g, " ").trim();

export function dateFrom(value: string) {
  const match = value.match(/\b(\d{4}|\d{2})[.-](\d{2})[.-](\d{2})\b/);
  if (!match) return "";
  const [, year, month, day] = match;
  return [year.length === 2 ? "20" + year : year, month, day].join("-");
}

export function numberFrom(value: string) {
  const digits = clean(value).replaceAll(",", "");
  if (!/^\d+$/.test(digits)) return undefined;
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function sameOriginLink(raw: string, base: string) {
  if (!raw.trim()) return undefined;
  try {
    const url = new URL(raw, base);
    return url.origin === new URL(base).origin && !url.username && !url.password ? url : undefined;
  } catch { return undefined; }
}
