const compact=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
const modeQuestion=/팀(?:단위|별)(?:로|로만|인지|였|이었|여부|야|신청|접수)|개인(?:단위|신청|접수)|개별(?:신청|접수)|신청(?:형태|단위)|접수단위/;
const teamQuestion=/몇(?:개)?팀|선발팀수|모집팀수|팀규모|선발규모|모집규모/;
const noApplicationClaim=/문의|결과|선발후|구성후|창단후|확정후|합격후|예시|예년|이전|변경|취소|당선/;
const countRole=/^(?:(?:공모|참가|참여|모집|선발|운영|교육|지원)(?:대상(?:자)?|인원|규모|정원|선정팀|팀수)|대상|정원|팀수|모집규모)[:：-]?/;
const limits=/팀당|팀별평가|팀별지원|팀마다|우수팀|상금|시상|참가팀당|별도분야|전년도|지난해|수상팀|잔여팀/;

export function asksTeamIntake(q:string){
  const s=compact(q);
  return q.length<=260&&teamQuestion.test(s)&&modeQuestion.test(s)&&/선발|모집|신청|참여|접수|지원/.test(s)&&
    !/내가|제가|내(?:팀|신청|지원)|본인(?:의)?신청내역|학번|개인정보|정정|변경|연장|취소|최신|추가모집|비교(?!과)/.test(s);
}

export function selectedTeamCount(row:string){
  const s=compact(row);
  if(/예를들|가정|예시|현재까지|신청현황|접수현황|선발결과/.test(s)||limits.test(s))return;
  const teams=[...s.matchAll(/(?<!\d)([1-9]\d{0,3})(?:개)?팀(?!당|별|마다|씩)/g)];
  if(teams.length!==1)return;
  const m=teams[0];
  const right=s.slice(m.index!+m[0].length);
  if(!countRole.test(s)&&!/^(?:총)?(?:신규)?(?:선발|모집|선정)[:：]?\d+(?:개)?팀/.test(s)&&!/^(?:내외|가량|정도|이내)?(?:를|을)?(?:신규)?(?:선발|모집|선정)/.test(right))return;
  const left=s.slice(Math.max(0,m.index!-12),m.index);
  const cap=right.match(/^(?:내외|가량|정도|이상|이하|이내|미만|초과)/)?.[0]??
    left.match(/(?:약|최대|최소)$/)?.[0]??"";
  // Approximate vs exact is display precision, not a different group.
  // Hard caps remain different from a target size.
  const constraint=/이하|이내|최대/.test(cap)?"max":/이상|최소/.test(cap)?"min":/초과|미만/.test(cap)?cap:"target";
  if(/(?:분야별|회차별|부문별|유형별|분반별)/.test(s))return;
  return constraint+":"+m[1];
}

export function intakeMode(row:string){
  const s=compact(row);
  if(noApplicationClaim.test(s)||/개인정보|각팀의프로그램|단체별지원금|지원금수령|포상|승인완료/.test(s))return;
  const method=/^(?:참가|참여|모집|접수)?(?:신청|접수|지원)(?:방법|형태|단위|방식)[:：-]/;
  const bare=method.test(s)?s.slice(s.match(method)![0].length):"";
  if(/^(?:팀|개인|개별)(?:만|전용|으로만)?[.!]?$/.test(bare))return bare.startsWith("팀")?"team":"individual";
  const simpleBoth=/(?:개인(?:별|단위)?|개별)(?:또는|혹은|및|과|와|및\/또는)팀(?:단위|별)?(?:로|으로)?(?:신청|접수)|팀(?:단위|별)?(?:또는|혹은|및|과|와)(?:개인(?:별|단위)?|개별)(?:로|으로)?(?:신청|접수)/;
  if(simpleBoth.test(s)&&!/불가|불허|하지않|할수없|제외|아니라|아닌/.test(s))return "team-or-individual";
  const unit=/팀단위|팀별|팀대표(?:자)?|팀장/;
  const individual=/개인(?:별|단위)?|개별/;
  const acts=/신청|접수|(?:참가|참여|지원)신청서.{0,12}제출/;
  const validates=(pattern:RegExp)=>{
    const at=s.search(pattern);
    if(at<0)return false;
    if(method.test(s)){
      const details=s.slice(s.match(method)![0].length);
      if(pattern.test(details)&&(/^.{0,8}(?:팀단위|팀별|팀대표자?|팀장|개인별?|개별)(?:로|별|만|또는|이나|과|와|,|\/|$)/.test(details)||
         /신청|접수|신청서.{0,12}제출/.test(details)))return true;
      if(/^(?:팀|개인|개별)(?:만|으로만)?$/.test(details))return pattern===unit?details.startsWith("팀"):!details.startsWith("팀");
    }
    const tail=s.slice(at,at+42);
    if(pattern===unit&&/^(?:팀대표자?|팀장)(?:가|이|만|은|는)?/.test(tail)&&!/신청서.{0,12}제출|대표자?(?:가|이|만)(?:직접|일괄)?(?:신청|접수)|팀장(?:이|만)(?:직접|일괄)?(?:신청|접수)/.test(tail))return false;
    return acts.test(tail)&&/^(?:(?:팀단위|팀별|개인(?:별|단위)?|개별)(?:로|으로|만|또는|이나|과|와|·|,|\/){0,2}(?:만|직접|일괄)?(?:신청|접수)|(?:팀대표자?|팀장)(?:가|이|만|은|는)?(?:직접|일괄)?(?:신청|접수|(?:참가|참여|지원)?신청서.{0,12}제출))/.test(tail);
  };
  const team=validates(unit);
  const person=validates(individual);
  if(!team&&!person)return;
  if(/불가|불허|하지않|할수없|접수하지않|받지않|제외|아니라|아닌/.test(s)){
    const negativePart=s.match(/.{0,14}(?:불가|불허|하지않|할수없|받지않|제외|아니라|아닌)/)?.[0]??"";
    if(unit.test(negativePart)===individual.test(negativePart))return;
    if(person&&individual.test(negativePart))return team?"team":undefined;
    if(team&&unit.test(negativePart))return person?"individual":undefined;
    return;
  }
  return team&&person?"team-or-individual":team?"team":"individual";
}
