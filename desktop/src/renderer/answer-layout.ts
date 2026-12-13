// Keep the answer text intact. Only emphasize explicit values with a unit.
const valuePattern =
  /(?:20\d{2}년\s*)?\d{1,2}월\s*\d{1,2}일(?:\s*\([월화수목금토일]\))?(?:\s*(?:오전|오후)?\s*\d{1,2}(?::\d{2}|시(?:\s*\d{1,2}분)?))?|(?:오전|오후)\s*\d{1,2}시(?:\s*\d{1,2}분)?|(?<!\d)\d{1,2}:\d{2}(?!\d)|(?:최소\s*|최대\s*)?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:학점|시간|학기|학년(?!도)|(?:백만|억|만|천)?\s*원|일간|개월|권|점|%)(?:\s*(?:이상|이하|초과|미만))?/g;

export function answerTokens(text: string) {
  const tokens: { value: string; strong: boolean }[] = [];
  let start = 0;
  for (const m of text.matchAll(valuePattern)) {
    if (m.index > start) tokens.push({ value: text.slice(start, m.index), strong: false });
    tokens.push({ value: m[0], strong: true });
    start = m.index + m[0].length;
  }
  if (start < text.length) tokens.push({ value: text.slice(start), strong: false });
  return tokens;
}
export function answerBlocks(value: string) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const raw of value.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(?:[-•●▪▶]|\*(?!\*))\s+(.+)$/.exec(line);
    if (match) {
      if (!blocks.at(-1)?.list) blocks.push({ list: true, lines: [] });
      blocks.at(-1)!.lines.push(match[1]);
      continue;
    }
    const lines: string[] = [];
    for (const sentence of line.split(/(?<=[가-힣][.!?]|[!?])\s+(?=\S)/)) {
      const current = lines.at(-1);
      if (current && current.length + sentence.length < 100) lines[lines.length - 1] += " " + sentence;
      else lines.push(sentence);
    }
    blocks.push({ list: false, lines });
  }
  return blocks;
}

// Put the topic first when several records start with the same term.
export function historyLabel(question: string) {
  const match = /^((?:20\d{2}\s*(?:학년도|년)\s*)?[12]\s*학기)\s+(.+)$/u.exec(question.trim());
  return match ? { topic: match[2], period: match[1] } : { topic: question, period: undefined };
}
export function allTimesMissing(periods: ({ start?: string; end?: string } | undefined)[]) {
  return (
    periods.length > 0 &&
    periods.every((period) =>
      [period?.start, period?.end].every(
        (value) => value && /^\d{4}년\s+\d{1,2}월\s+\d{1,2}일\s*·\s*시각 미표기$/.test(value.trim()),
      ),
    )
  );
}
