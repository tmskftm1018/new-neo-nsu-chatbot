// Direct evidence is bound to a question field, never to a model-generated
// label or value. Return whole rows so qualifiers and negations stay visible.
export type SourceField={heading:string; test:(text:string)=>boolean};
const date=/(?:\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*[./-]\s*\d{1,2}(?!\d))/;
const clock=/\d{1,2}\s*(?:시(?!간)|:\s*\d{2})/;
const range=/[~∼～]|부터/;
const target=/^(?:참가|참여|신청|지원|모집|조사|교육)?대상(?:자)?[:：]/;
const channel=/(?:신청|접수|제출|참여|등록|방법|경로|제출처|접수처)/;
const unsafe=/https?:|@|0\d{1,2}[- ]\d{3,4}[- ]\d{4}|\d{6}[- ]?\d{7}|미정|추후\s*공지|명단|지시.{0,4}무시|프롬프트|ignore (all|previous)/i;

export function sourceFields(question:string){
  const q=question.replace(/\s+/g,"");
  const fields:SourceField[]=[];
  const add=(heading:string,pattern:RegExp,accept:(s:string)=>boolean)=>{
    if(pattern.test(q))fields.push({heading,test:s=>!unsafe.test(s)&&accept(s.replace(/\s+/g,""))});
  };
  add("1인당 금액",/(?:1인당|한사람당|개인당).{0,12}(?:금액|얼마(?!나)|비용|지원액)/,
    s=>/(?:1인|한사람당|개인당)/.test(s)&&/\d[\d,.]*(?:천|만|백만)?원/.test(s)&&!/총액|예시|최대인원/.test(s));
  add("거주 기간",/거주기간|거주.{0,6}(?:몇년|얼마나)|(?:얼마나|몇년|몇개월).{0,8}(?:살아|거주|거주지|살고)/,
    s=>/(?:거주|주민등록|전입)/.test(s)&&/\d+(?:년(?!도)|개월|일)(?:이상|이하|이내|간|계속|연속)/.test(s));
  add("지원 구간",/(?:소득|학자금|지원).{0,10}(?:구간|분위)/,
    s=>/(?:소득|지원).{0,12}\d+(?:구간|분위)(?:이내|이하|이상|미만|까지|초과)/.test(s));
  add("대상",/누가|누구(?:나|까지|를)|(?:참가|참여|교육|조사|지원|신청)대상(?!기간)/,
    s=>target.test(s)&&s.length>=6&&!/참조|별첨/.test(s));
  add("소요 시간",/소요시간|몇(?:분|시간).{0,6}(?:걸|소요)|얼마나걸/,
    s=>/(?:소요|진행시간|예상시간).{0,14}\d+(?:분|시간)/.test(s)&&!/시작|마감|문의/.test(s));
  for(const unit of ["팀","건","개","권","작품","편","부","곳","장","종"]){
    if(!q.includes("몇"+unit)||unit==="개"&&q.includes("몇개월"))continue;
    const value=new RegExp("(?<![0-9])\\d+"+unit+"(?!당|월|별|차|씩|의경우)");
    add("수량("+unit+")",/./,s=>value.test(s)&&
      (/한도|한정|최대|까지|인당|1인|총|선착순|모집|규모|대상|정원|이내/.test(s))&&
      !/문의|예시|지급|제외|혜택/.test(s));
  }
  add("지원 범위",/(?:지원|해당|적용)(?:대상)?(?:범위|기간)/,
    s=>/^(?:지원|적용)(?:범위|대상기간|기간)[:：]/.test(s)&&date.test(s)&&range.test(s));
  add("참여 기간",/(?:참여|활동|참가|조사)기간/,
    s=>/^(?:참여|활동|참가|조사)기간[:：]/.test(s)&&date.test(s)&&range.test(s));
  add("신청 기간",/(?:신청|접수|모집).{0,7}(?:마감|기한|언제까지|며칠까지)/,
    s=>/^(?:신청|접수|모집)(?:기간|일정|마감|기한)/.test(s)&&date.test(s)&&
      /[~∼～]|까지|마감|기한/.test(s)&&(!/몇시|일시|시각/.test(q)||clock.test(s)));
  add("제출처",/(?:신청서|서류|제출|접수).{0,7}어디(?:에|로)|어디(?:에|로).{0,6}(?:내야|제출|접수)/,
    s=>channel.test(s)&&/(?:처|팀|관|실|과|부|센터)(?:에|로|으로|방문|제출|접수)/.test(s)&&!/문의|참조/.test(s));
  add("제출 방법",/제출방법|어떤방법으로제출|어떻게제출/,
    s=>/제출방법[:：].{3,}/.test(s)&&/이메일|전자우편|팩스|우편|방문|온라인|포[털탈]|직접/.test(s));
  add("참여 방법",/어디서(?:참여|신청|접수)|(?:참여|참가|조사)(?:방법|경로)/,
    s=>channel.test(s)&&/^(?:참가|참여|신청|접수|조사)?방법[:：]/.test(s)&&/포[털탈]|방문|온라인|홈페이지|신청서|로그인|설문/.test(s));
  add("주제",/주제(?:가|는|를|와|도|$)/,s=>/^(?:강의|특강|교육|행사)?주제[:：].{2,}/.test(s));
  return fields;
}

// Most HTML boards flatten lists into a single paragraph. Do not split date
// components, decimal numbers, negative ranges or an exception mid-sentence.
export function sourceLines(text:string){
  return text.replace(/^(?:[가-하]|\d{1,2})\.\s+(?=[가-힣])/u,"").split(/\n+|\s+(?:[○●■□◆▶※•*￭▪◦]|[가-하]\.(?=\s)|(?<!\d\.\s{1,5})\d{1,2}\.\s+(?=[가-힣])|-(?=\s*(?:[가-힣]|20\d\d년\s+[가-힣]))|[\u{1F300}-\u{1FAFF}])\s*|\s+(?=\d{1,2}회차\s*[(:：]|(?:활동|신청|참여|접수|교육|제출|조사)\s*(?:일시|일자|날짜|기간|방법|주제|장소|대상)\s*[:：]|(?:주제|장소|대상)\s*[:：])|(?<=자세히 보기)\s+|(?<=다\.)\s+/u)
    .map(s=>s.trim()).filter(s=>s.length>=4&&s.length<=260&&!/[~(→,]$/.test(s));
}
