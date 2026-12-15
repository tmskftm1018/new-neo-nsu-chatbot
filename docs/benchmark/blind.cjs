// Run node docs/benchmark/blind.cjs --write to regenerate the chart and CSV.
// Without --write the script checks both artifacts. No API or network is used.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const file = name => path.join(__dirname, 'blind' + name)
const read = name => fs.readFileSync(file(name), 'utf8').replace(/\r\n/g, '\n')
const raw = read('-questions.json')
assert.equal(require('node:crypto').createHash('sha256').update(raw).digest('hex'),
  '5eaf7ab9f0603461e6fb4fb8ad35bd2a1414e9f673b066b36eddc9e36ea96e02')
const questions = JSON.parse(raw)
const marks = JSON.parse(read('-marks.json'))
const systems = ['gemini', 'neo']
const categories = [...new Set(questions.map(q => q.category))]
assert.equal(questions.length, 20)
assert.equal(marks.length, 20)
assert.equal(categories.length, 5)
assert.equal(new Set(questions.map(q => q.source)).size, 20)
questions.forEach(({id, facts, source}, i) => {
  assert.equal(marks[i].id, id)
  assert.equal(facts.length, 2)
  assert.match(source, /^https:\/\/[\w.-]+\.nsu\.ac\.kr\//)
  for (const key of systems) {
    const r = marks[i][key]
    assert.match(r.grade, /^[CWM]{2}$/)
    assert.equal(typeof r.link, 'boolean')
    for (const n of [r.calls, r.tokens, r.waitMs, r.web]) assert(Number.isSafeInteger(n) && n >= 0)
    if (r.ms === null) assert.equal(r.grade, 'MM')
    else assert(Number.isSafeInteger(r.ms) && r.ms >= r.waitMs)
  }
})
function median(ms) {
  const a = ms.sort((x, y) => x - y)
  return a.length ? (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2000 : null
}
function stats(key, subset = marks) {
  const rows = subset.map(r => r[key])
  const timed = rows.filter(r => r.ms !== null)
  const count = test => rows.filter(test).length
  const total = field => rows.reduce((n, r) => n + r[field], 0)
  const grades = rows.map(r => r.grade).join('')
  const [C,W,M] = [...'CWM'].map(g => grades.split(g).length - 1)
  assert.equal(C+W+M, rows.length*2)
  return { C,W,M, correctPct: C*100/grades.length, wrongPct: W*100/grades.length,
    missingPct: M*100/grades.length, wrongGivenAnswerPct: C+W ? W*100/(C+W) : null,
    both: count(r => r.grade === 'CC'), one: count(r => r.grade.split('C').length === 2),
    link: count(r => r.link), linkNoCorrect: count(r => r.link && !r.grade.includes('C')),
    timed: timed.length, medianSec: median(timed.map(r => r.ms)),
    netMedianSec: median(timed.map(r => r.ms - r.waitMs)),
    calls: total('calls'), tokens: total('tokens'), web: total('web') }
}
const summary = systems.map(k => stats(k))
console.log(JSON.stringify({gemini:summary[0],neo:summary[1]}, null, 2))
const neo = marks.map(r => r.neo)
console.log({
  cited: neo.filter(r => r.cited).length,
  invalid: neo.filter(r => r.audit === 'invalid').length,
  extraSearch: neo.filter(r => r.extraSearch).length,
  doneButNotComplete: neo.filter(r => r.audit === 'done' && r.grade !== 'CC').length,
  over20s: neo.filter(r => r.ms > 20000).length,
  slowestMs: Math.max(...neo.map(r => r.ms ?? 0))
})
console.table(categories.map(category => {
  const group = marks.filter((_, i) => questions[i].category === category)
  assert.equal(group.length, 4)
  const { C,W,M,link,both } = stats('neo',group)
  return {category, geminiC:stats('gemini',group).C, C,W,M,link,both}
}))
const csv = [['문항','분야','질문','기준1','기준2', ...['Gemini','New Neo'].flatMap(k =>
  ['판정1','판정2','기준 URL 표시','밀리초','호출 간격 대기 밀리초','모델 호출','보고 토큰','외부 검색 호출'].map(s => k+' '+s)), '공식 근거']]
questions.forEach(({id,category,q,facts,source},i) => {
  csv.push([id,category,q,...facts,...systems.flatMap(k => {
    const r = marks[i][k]
    return [...r.grade, r.link ? 'O' : 'X', r.ms ?? '', r.waitMs,r.calls,r.tokens,r.web]
  }),source])
})
function artifact(ext, value) {
  if (process.argv.includes('--write')) fs.writeFileSync(file(ext), value)
  else assert.equal(read(ext), value)
}
artifact('.csv','\uFEFF' + csv.map(row => row.map(v => '"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n')+'\n')
const labels = ['검색 없는 Gemini API', 'New Neo']
const round = n => n.toFixed(2)
const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="810" viewBox="0 0 1440 810" role="img" aria-labelledby="title desc">',
  '<title id="title">남서울대 공지 20문항에서 필수 정보 40개를 얼마나 맞혔나</title>',
  '<desc id="desc">'+summary.map((s,i)=>labels[i]+' 정답 '+s.C+'개, 오답 '+s.W+'개, 미제공 '+s.M+'개').join(' / ')+'</desc>',
  '<rect width="1440" height="810" fill="#101a31"/>',
  '<g font-family="Pretendard, Malgun Gothic, Noto Sans CJK KR, sans-serif" fill="#f6f9ff">'
]
function text(x,y,s,size=26,color='#f6f9ff',weight=500,anchor='start') {
  svg.push(`<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${s}</text>`)
}
text(80,73,'NEW NEO     /     남서울대 공개 공지     ·     2026. 12. 15.',24,'#94baff',700)
text(80,151,'질문에 필요한 정보 40개 중 몇 개를 맞혔을까?',53,'#ffffff',700)
text(80,206,'Gemini 3.5 Flash-Lite   ·   새 질문 20개 × 필수 정보 2개   ·   공식 원문 기준 수동 채점',27,'#cedaf0')
const colors = ['#5ae1c0','#ffac91','#3b4b6b']
summary.forEach(({C,W,M,correctPct,medianSec,both,link}, i) => {
  const y = 294+i*198
  text(80,y,labels[i],34,'#ffffff',700)
  text(1360,y,`정답 ${C} / 40    (${correctPct}%)`,33,colors[0],700,'end')
  let x = 80
  for(const [j,n] of [C,W,M].entries()){
    if(!n) continue
    svg.push(`<rect x="${x}" y="${y+24}" width="${n*32}" height="58" fill="${colors[j]}"/>`)
    text(x+n*16,y+63,n,29,j===2?'#ffffff':'#101a31',700,'middle')
    x+=n*32
  }
  text(80,y+126,`두 항목 모두 정답  ${both}/20      ·      기준 링크 포함  ${link}/20      ·      처리 시간 중앙값  ${round(medianSec)}초`,26,'#cedaf0')
})
for(const [j,s] of ['정답','틀린 단정','미제공 · 불완전'].entries()){
  const x = [80,240,465][j]
  svg.push(`<rect x="${x}" y="668" width="24" height="24" rx="4" fill="${colors[j]}"/>`)
  text(x+38,690,s,25)
}
text(80,757,'텍스트 공지 5개 분야에서 4개씩 선정했습니다. 이 결과로 전체 환각률이나 검색형 Gemini의 성능을 추정할 수 없습니다.',22,'#b4c6e5')
svg.push('</g></svg>')
artifact('.svg',svg.join('\n')+'\n')
