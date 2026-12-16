import type { CampusInfoResult, Claim, NoticeSchedule, Status } from "../contracts.ts";

// Display copy also applies when an older saved answer is opened.
// Never rewrite the question, user claims, or quoted evidence.
export const labels: Record<Status, string> = {
  supported: "원문과 일치해요",
  partial: "일부만 일치해요",
  contradicted: "원문과 달라요",
  conflict: "자료마다 달라요",
  unknown: "",
};

export const notFound = "공식 자료에서 해당 내용을 찾을 수 없어요.";

// Preserve the full citation in history, deduplicate only at display time.
export function sectionText({heading,text}:{heading:string;text:string}){
  const m=/^([가-힣 ]{2,15})\s*[:：]\s*(.+)$/s.exec(text);
  return m&&m[1].trim()===heading?m[2]:text;
}
const missingTerm = "해당 학기의 공식 공지를 확보하지 못해 확인 결과를 확정하지 못했어요.";
const defaultUnknown = "공개 원문에서 확인하지 못했어요.";

export function groupMissing(items: Claim[]) {
  return items.length > 0 && items.every(item => item.status === "unknown" && !item.evidence.length &&
    (!item.reason || item.reason === defaultUnknown || item.reason === missingTerm));
}

export function claimCopy(item: Claim) {
  if (item.status === "conflict" && (!item.reason || item.reason === "공식 근거에서 하나의 마감을 확정하지 못했어요.")) {
    return "각 공지의 게시일과 신청 대상을 비교해 주세요.";
  }
  if (item.status !== "unknown") return item.reason || item.claim;
  if (item.reason === missingTerm) return "해당 학기의 공식 공지를 찾을 수 없어요.";
  if (item.reason.includes("원래 게시일")) return "카톡 공지가 처음 올라온 날짜를 입력하면 ‘내일’ 같은 표현을 날짜로 바꿀 수 있어요.";
  if (item.reason.includes("자동 인식")) return "이미지에서 읽은 글자만으로는 정확히 알기 어려워요. 원본에서 확인해 주세요.";
  if (item.reason && item.reason !== defaultUnknown) return noteCopy(item.reason);
  if (item.evidence.length && item.evidence.every(value => value.kind === "user")) {
    return "보내주신 자료만으로는 학교 공식 공지와 일치하는지 알 수 없어요.";
  }
  return notFound;
}

const missingFields = /^(?:요청한 값을 대조하지 못해 보류했어요\.|공식 원문으로 확인하지 못한 항목이 있어요\.) (.+)$/;

export function noteCopy(text: string) {
  const missing = missingFields.exec(text);
  if (missing) return "공식 자료에서 ‘" + missing[1] + "’ 항목은 확인할 수 없어요.";
  if (text.startsWith("샘플 자료와 모의 API")) return "기능을 보여드리기 위해 만든 예시예요. 실제 공지가 아니에요.";
  if (text === "원문에서 확인되지 않은 답변 항목은 보류했어요.") return "원문에서 확인할 수 있는 내용만 정리했어요.";
  if (text.startsWith("원래 게시일이 없어서")) return "카톡 공지가 처음 올라온 날짜를 알려주시면 ‘내일’ 같은 표현을 날짜로 바꿀 수 있어요.";
  if (text.startsWith("AI 요약을 확정하지")) return "질문과 관련된 부분을 원문 그대로 보여드려요.";
  return text.replace(/확정하지 못했어요/g, "확인할 수 없었어요")
    .replace(/(^| · )([^·]+) 미확인$/, "$1$2 확인이 어려워요.")
    .replace(/보류했어요/g, "확인할 수 없었어요");
}

const importantNote = /^저장된 목록에서|^저장된 공식 안내|^공식 페이지를 .{1,60}저장한 내용|현재도 같은지는 확인하지 않았|현재 적용 여부 미확인|^최근 확인한 학교 목록|확인한 공식 안내를 다시 사용|^저장된 공지 본문|^개인 .+앱에서 확인할 수 없어요|질문에서 지정한|질문한 값을 공식 원문에서 확인하지 못|요청한 항목 중|같은 항목에 대한 안내가 달라|서로 일치하지|서로 달라|충돌|상충|Gemini.{0,22}연결되지|공식 공지 링크|미완료|실시간.{0,16}응답|자료.{0,12}확인하지 못|첨부 파일 대신 안내 화면|이미지로 된 안내|학교가 전달한 메뉴|확정하지 못했어요|보류했어요|공식 원문으로 확인하지 못한 항목|(?:상대 날짜|마감 시각)(?:를|은) 확인할 수 없어요|원래 게시일이 없어서|추가 검증을 마치지|저장된 자료를 사용|본문 미확인|첨부파일은 열지 않았|글자를 정확히 확인하기 어려워|일부 .{0,24}확인하지 못했어요/;
const contextNote = /^(?:샘플 자료|사용자 제공 카카오톡|공식 공지의 관련 문구를 직접 발췌)/;
const failureNote = /응답하지|연결하지|연결할 수 없|본문을 읽지 못|시간이 초과|API 키|사용량|(?:사용|요청) 한도|읽기에 실패|요청이 처리되지|설정한 Gemini 모델/;

// A matching title is a navigation hint only. Never promote it to evidence.
export function relatedGuide(result: CampusInfoResult) {
  if (result.sections.length || result.followUp || result.agencyGuide || !result.question ||
      !result.notes.some(n => n.includes("인용으로 확인된 답변")) ||
      result.notes.some(n => failureNote.test(n) || /개인 |충돌|기관별|같은 항목에 대한 안내가 달라/.test(n))) return;
  const terms = (result.question.match(/[가-힣]{3,}/g) ?? [])
    .map(term => term.replace(/(?:에서|이나|이랑|하고|은|는|을|를|과|와|나|랑|도|이|가)$/, ""))
    .filter(t => t.length >= 3 && !/남서울|어디|어떻|어떡|알려|신청|어떤|언제|공지|확인|안내|가능|관련|있어|방법|학생들|학교|찾아/.test(t));
  const year = result.question.match(/20\d{2}/)?.[0];
  return result.sources.find(({label, url}) => {
    const title = label.replace(/\s/g, "");
    return /^https:\/\/(?:[a-z\d-]+\.)*nsu\.ac\.kr\//i.test(url) && /안내|방법|발급|이용|절차|가이드/.test(title)
      && (!year || title.includes(year)) && terms.some(t => title.includes(t));
  });
}

export const relatedCopy = {title: "관련 학교 안내를 찾았어요", help: "세부 내용은 확인하지 못했어요. 아래에서 학교 안내를 열어볼 수 있어요."};

export function presentNotes(notes: string[], message?: ReturnType<typeof emptyMessage>, schedule?: NoticeSchedule) {
  const remaining = [...new Set(notes)].filter(note => !(schedule && !schedule.start && !schedule.end &&
    /^(해당 학기의 공식 신청 기간|공식 게시글을 찾았지만 학생 신청 기간)을 확정하지 못했어요\.$/.test(note)));
  const intro: string[] = [], limits: string[] = [], details: string[] = [];
  for (const note of remaining) {
    const value = noteCopy(note);
    if (contextNote.test(note)) intro.push(value);
    else if (message && (value === message.help || note.startsWith("공개 원문에서 질문에 답할 자료") ||
      note.startsWith("공식 자료에서 인용으로 확인된 답변") || note.startsWith("질문과 관련된 공식 원문 구절"))) continue;
    else if (importantNote.test(note) || failureNote.test(note)) limits.push(value);
    else details.push(value);
  }
  return { intro, limits, details };
}

export function emptyMessage(notes: string[], items?: Claim[]) {
  if(notes.some(n=>n.startsWith("저장된 목록에서")))return {title:"저장된 공지 제목만 찾았어요.",help:"아래 링크에서 본문을 확인하거나 저장 자료 제한을 빼고 다시 질문해 주세요."};
  const personal = notes.find(note => /^개인 .+앱에서 확인할 수 없어요/.test(note));
  const failure = notes.find(note => failureNote.test(note));
  const guidance = notes.find(note => /모집요강|공식 요강|개별 제목|입력해 주세요|알려 주세요|아래에서 공식 자료|지금 적용되는 내용/.test(note));
  if (personal) return { title: "본인 계정으로 확인해 주세요", help: personal };
  const mismatch=notes.find(n=>n.startsWith("같은 항목에 대한 안내가 달라"));
  if(mismatch)return {title:"기관별 안내가 달라요",help:mismatch};
  if (failure) return { title: "자료 확인을 마치지 못했어요", help: failure };
  if (items?.some(item => item.reason === missingTerm)) {
    return { title: "해당 학기의 공식 공지를 찾을 수 없어요.", help: "신청하려는 학기가 맞는지 확인하거나 공식 공지 링크를 보내 주세요." };
  }
  const agency=notes.find(n=>n.includes("원문에서 해당 항목을 확정하지 못했어요"));
  if(agency)return {title:"학교와 담당 기관 자료에서 답을 확인하지 못했어요.",help:agency};
  if (notes.some(note => note.includes("인용으로 확인된 답변"))) {
    return { title: "원문에서 답변을 뒷받침할 근거를 찾지 못했어요.", help: "학과나 학기를 덧붙이거나 공지 제목을 알려주세요." };
  }
  if (guidance) return { title: "공식 자료에서 답을 확인하기 어려워요", help: noteCopy(guidance) };
  return { title: notFound, help: items ? "공지 제목이나 공식 게시글 링크를 넣고 다시 확인해 보세요." :
    "학과명, 학기 또는 공지 제목을 질문에 덧붙여 보세요." };
}

export function scheduleCopy(schedule: NoticeSchedule) {
  switch (schedule.status) {
    case "접수 기간": return "접수 중";
    case "공식 공지 확인 필요": return "해당 학기의 신청 공지를 찾을 수 없어요.";
    case "신청 기간 확인 필요": return "공식 공지에서 신청 기간을 확인할 수 없어요.";
    case "접수 상태 확인 필요": return "현재 접수 중인지 확인할 수 없어요.";
    case "시작일 확인 필요": return "신청 시작일을 찾을 수 없어요.";
    case "접수 시각 미표기": return "접수 시각을 확인할 수 없어 지금 신청할 수 있는지 알기 어려워요.";
    case "변경 전 신청 마감 확인 필요": return "변경 전 마감일을 찾을 수 없어요.";
    case "변경 공지의 신청 마감 확인 필요": return "변경 공지에서 최종 마감일을 확인할 수 없어요.";
    default: return schedule.status;
  }
}

// Compare calendar days only. Missing times never become guessed timestamps.
export function compareEndDates(sections: CampusInfoResult["sections"]) {
  if (sections.length !== 2) return;
  const days = sections.map(s => {
    const m = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일/.exec(s.period?.end ?? "");
    if (!m) return;
    const date = new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
    if (date.getUTCMonth() === +m[2]-1 && date.getUTCDate() === +m[3]) return date.getTime();
  });
  const [first,second] = days;
  if (first === undefined || second === undefined) return;
  if (first === second) return "두 일정의 마감 날짜가 같아요. 마감 시각은 각각 확인해 주세요.";
  const earlier = sections[first < second ? 0 : 1].heading;
  const diff = Math.abs(first-second) / 86400000;
  return "‘" + earlier + "’ 마감일이 " + diff + "일 더 빨라요.";
}
