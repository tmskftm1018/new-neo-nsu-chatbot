// Positive scope for the existing annual, non-cohort student-life edition.
// A missing result from the semester parser is not proof of this scope:
// a separate or contradictory semester marker can make that parser fail.
const semester=/학\s*기|(?<!\d)20\d{2}\s*[-.]\s*[12](?!\d)/;
const cohort=/신\s*입\s*(?:생|학|학생)|편\s*입\s*(?:생|학|학생)|새\s*내\s*기|입\s*학\s*(?:생|연도|년도)|(?<!\d)(?:20)?\d{2}\s*학\s*번|기\s*수|코\s*호\s*트/;

export function annualStudentEdition(text:string,year:number){
  const value=text.normalize("NFKC");
  const years=[...new Set(value.match(/(?<!\d)20\d{2}(?!\d)/g)??[])];
  return years.length===1&&years[0]===String(year)&&
    /(?<!\d)20\d{2}\s*학\s*년\s*도/.test(value)&&/대학\s*생활\s*가이드북/.test(value)&&
    !semester.test(value)&&!cohort.test(value);
}
