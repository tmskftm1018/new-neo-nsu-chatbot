import { safeWebUrl } from "../../lib/verification.ts";
import { sourceTier } from "../../lib/source-policy.ts";

// The model can choose a public service, never supply a host, URL or search text.
// Only audited hosts (not all subdomains or all government sites) can be fetched.
export type Agency = { name: string; hosts: string[]; topics: string[] };
export const agencies: Agency[] = [
  {
    name: "한국장학재단",
    hosts: ["www.kosaf.go.kr", "kosaf.go.kr"],
    topics: [
      "국가근로장학금",
      "국가장학금",
      "학자금대출",
      "학자금 지원구간",
      "다자녀 국가장학금",
      "푸른등대",
      "주거안정장학금",
      "대학생 청소년교육지원",
      "농촌출신대학생 학자금융자",
    ],
  },
  {
    name: "교육부",
    hosts: ["www.moe.go.kr", "moe.go.kr"],
    topics: ["국가장학금", "학자금대출", "교육급여", "교원자격", "대학입학전형", "고등교육법", "대학 등록금"],
  },
  {
    name: "병무청",
    hosts: ["www.mma.go.kr", "mma.go.kr"],
    topics: ["병역판정검사", "입영연기", "재학생 입영", "입영 신청", "사회복무요원", "동원훈련", "병적증명서"],
  },
  {
    name: "예비군",
    hosts: ["yebigun1.mil.kr", "www.yebigun1.mil.kr"],
    topics: ["예비군", "예비군훈련", "전국단위훈련", "휴일예비군"],
  },
  {
    name: "고용24",
    hosts: ["www.work24.go.kr", "work24.go.kr", "m.work24.go.kr"],
    topics: [
      "국민취업지원제도",
      "국민내일배움카드",
      "청년 일경험",
      "구직촉진수당",
      "직업훈련",
      "실업급여",
      "취업지원",
    ],
  },
  {
    name: "정부24",
    hosts: ["www.gov.kr", "gov.kr"],
    topics: [
      "졸업증명서",
      "재학증명서",
      "성적증명서",
      "휴학증명서",
      "병적증명서",
      "주민등록표 등본",
      "출입국사실증명",
    ],
  },
  {
    name: "큐넷",
    hosts: ["www.q-net.or.kr", "q-net.or.kr"],
    topics: ["국가기술자격", "국가전문자격", "정보처리기사", "산업기사", "기사 시험", "응시자격", "자격증 발급"],
  },
  {
    name: "하이코리아",
    hosts: ["www.hikorea.go.kr", "hikorea.go.kr"],
    topics: ["외국인등록", "체류기간 연장", "유학생 시간제취업", "체류자격 변경", "유학 비자"],
  },
  {
    name: "국민건강보험공단",
    hosts: ["www.nhis.or.kr", "nhis.or.kr"],
    topics: ["건강보험", "자격득실확인서", "건강검진", "피부양자"],
  },
];

export const fields = [
  "신청 방법",
  "신청 기간",
  "신청 대상",
  "제출 서류",
  "금액",
  "예외",
  "이용 기간",
  "연장 방법",
  "제도 안내",
  "연락처",
  "운영 시간",
  "위치",
];
const compact = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
export function covers(topic: string, text: string) {
  const t = compact(text);
  if (t.includes(compact(topic))) return true;
  switch (topic) {
    case "국가근로장학금":
      return /국가근로/.test(t);
    case "국민내일배움카드":
      return t.includes("내일배움카드");
    case "입영연기":
      return /입영.{0,5}연기/.test(t);
    case "졸업증명서":
      return /졸업.{0,5}증명/.test(t);
    case "예비군훈련":
      return /예비군.{0,8}훈련/.test(t);
    default:
      return false;
  }
}
export function permitted(agency: Agency, address?: string) {
  if (!address) return false;
  const safe = safeWebUrl(address);
  if (!safe) return false;
  const u = new URL(safe);
  return (
    u.protocol === "https:" &&
    !u.port &&
    !u.username &&
    !u.password &&
    agency.hosts.includes(u.hostname) &&
    sourceTier(safe) !== "excluded" &&
    !/\/(?:login|logout|mypage|community|forum|qna|member)(?:[./?]|$)/i.test(u.pathname) &&
    ![...u.searchParams.keys()].some((k) => /token|password|session|redirect|returnurl|^url$|^key$/i.test(k))
  );
}
export function guideSeed(agency: Agency, topic: string, field: string) {
  if (agency.name === "한국장학재단" && topic === "국가근로장학금" && field === "신청 방법")
    return "https://www.kosaf.go.kr/ko/scholar.do?pg=scholarship05_04_04p";
  if (agency.name === "정부24" && topic === "졸업증명서" && field === "신청 방법")
    return "https://www.gov.kr/mw/AA020InfoCappView.do?CappBizCD=13404000009";
}
