export function campusPostingTime(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(value + "T00:00:00+09:00");
  return Date.parse(value.includes("T") ? value : value.replace(" ", "T") + "+09:00");
}
