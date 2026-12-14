import { normalized } from "../../lib/verification.ts";

// 요약한 학교 본사이트와 입학처의 공식 학과 링크. 첫 항목은 홈페이지, 이어지는 항목은 표기명이다.
// https://nsu.ac.kr/?m1=home
// https://www.namseoul.net/submenu.do?menuurl=CPXivKsqPciRonxE%2BiKYuQ%3D%3D
export const departments: readonly (readonly [string, string, ...string[]])[] = [
  ["https://vrar.nsu.ac.kr/","가상현실학과"],
  ["https://nsuic.nsu.ac.kr/","지능정보통신공학과"],
  ["https://cs.nsu.ac.kr/","인공지능소프트웨어학과","컴퓨터소프트웨어학과","컴퓨터소프트웨어학과(인공지능소프트웨어학과)"],
  ["https://mm.nsu.ac.kr/","AI 융합미디어학과","멀티미디어학과","멀티미디어학과(AI융합미디어학과)"],
  ["https://gis.nsu.ac.kr/","공간정보공학과","드론공간정보공학과"],
  ["https://aim.nsu.ac.kr/aim/guide.do","AI 모빌리티학과"],
  ["https://ee.nsu.ac.kr/","전자공학과"],
  ["https://arch.nsu.ac.kr/","건축학과(5년제)","건축학과"],
  ["https://ae.nsu.ac.kr/","건축공학과"],
  ["https://ie.nsu.ac.kr/","빅데이터경영공학과"],
  ["https://nsu.ac.kr/department/sfarm","스마트팜학과"],
  ["https://nsuvid.nsu.ac.kr/","시각미디어디자인학과"],
  ["https://hwanjo.nsu.ac.kr/","공간조형디자인학과"],
  ["https://ani.nsu.ac.kr/","영상예술디자인학과"],
  ["https://md.nsu.ac.kr/","유통마케팅학과"],
  ["https://trade.nsu.ac.kr/","글로벌무역학과"],
  ["https://ba.nsu.ac.kr/","경영학과"],
  ["https://adpr.nsu.ac.kr/","광고홍보학과"],
  ["https://hotel.nsu.ac.kr/","호텔경영학과"],
  ["https://tourism.nsu.ac.kr/","관광경영학과"],
  ["https://tax.nsu.ac.kr/","세무학과"],
  ["https://land.nsu.ac.kr/?_page=1","부동산학과"],
  ["https://sport.nsu.ac.kr/","스포츠비즈니스학과"],
  ["https://english.nsu.ac.kr/?_page=1","영어과"],
  ["https://jp.nsu.ac.kr/?_page=1","일어일문학과"],
  ["https://china.nsu.ac.kr/?m1=home%25","중국학과"],
  ["https://health.nsu.ac.kr/","보건행정학과"],
  ["https://nsubeauty.nsu.ac.kr/","뷰티보건학과"],
  ["https://hes.nsu.ac.kr/","스포츠건강관리학과"],
  ["https://dentalhygiene.nsu.ac.kr/","치위생학과"],
  ["https://pt.nsu.ac.kr/","물리치료학과"],
  ["https://nursing.nsu.ac.kr/","간호학과"],
  ["https://mt.nsu.ac.kr/","임상병리학과"],
  ["https://emt.nsu.ac.kr/","응급구조학과"],
  ["https://cwnuri.nsu.ac.kr/","아동복지학과"],
  ["https://sw.nsu.ac.kr/","사회복지학과"],
  ["https://wela.nsu.ac.kr/","휴먼케어학과"],
  ["https://biohealth.nsu.ac.kr/","바이오헬스컨디셔닝학과"],
  ["https://riahnhair.nsu.ac.kr/riahnhairart/index.do","(충남형)리안헤어뷰티아트학과","리안헤어뷰티아트학과"],
  ["https://pet.nsu.ac.kr/pet/index.do","반려동물보건학과"],
  ["https://free.nsu.ac.kr/free/index.do","자율전공학부"],
  ["https://nsumusic.nsu.ac.kr/","실용음악학과"],
  ["https://globalsports.nsu.ac.kr/globalsports/index.do","글로벌스포츠학과"],
  ["https://gks.nsu.ac.kr/","글로벌한국학과"],
  ["https://gkc.nsu.ac.kr/","글로벌한국어문화학과"],
];
export function relatedDepartments(question: string) {
  const compact = (value: string) => normalized(value).replace(/[^\p{L}\p{N}]/gu, "");
  const value = compact(question).replace(/컴소과|컴소학과/g, "컴퓨터소프트웨어학과");
  // A shorter department name embedded in another name is not a second
  // department. Keep it when the question actually names both separately.
  const hits = departments.flatMap(([url,...names]) => names.flatMap(name => {
    const key=compact(name), root=key.replace(/학과$|학부$/,"");
    return [key,...(root.length>=3?[root]:[])].flatMap(token=>{
      const spans=[];
      for(let i=value.indexOf(token);i>=0;i=value.indexOf(token,i+1))
        spans.push({url,start:i,end:i+token.length});
      return spans;
    });
  }));
  const chosen=new Set(hits.filter(h=>!hits.some(p=>p.start<=h.start&&p.end>=h.end&&
    (p.start<h.start||p.end>h.end))).map(h=>h.url));
  return departments.filter(([url])=>chosen.has(url)).slice(0,2);
}
