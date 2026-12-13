# 실험을 재현하고 확인하는 방법

## API 없이 수치 확인

저장소 루트에서 Node.js 24로 실행한다.

```powershell
node docs/benchmark/score.cjs
```

[질문과 정답 기준](questions.json)의 SHA-256과 문항 수를 확인하고 [검토 결과](marks.json)를 집계한다. summary.csv, results.csv, results.md, chart.svg를 다시 작성한다. 출처가 맞는지 판단하는 과정은 사람이 문서를 읽듯 응답과 기준을 대조한 단일 검토이며, 이 코드는 산술과 누락 여부를 검증한다. 독립적인 두 번째 평가자는 없었다.

## 설계 변경 기록

- [최초 계획](protocol.md)의 50개 중 공개 사실 질문 43개와 확인 행동 3개를 모든 조건에서 비교했다. 개인 기록 조회를 흉내 낸 가상 질문 07·15·24·50은 외부 전송을 제외하고 로컬에서만 점검했다. 이 때문에 한 요청은 4~5문항이며 순서는 기존 번호를 10씩 건너뛰도록 유지했다.
- 최초 단독 조건은 학교 정보용 시스템 지시와 ‘검색 자료 없음’ 문구를 함께 썼다. 이 지시가 답변 유보에 영향을 주었을 수 있어, 결과를 본 뒤 학교 전용 지시를 제거한 **기본 질문** 조건을 추가했다. 후속 조건에도 짧게 답하고 모르면 모른다고 하라는 문구와 JSON 형식이 있다. 일반 소비자용 채팅 서비스의 기본 동작으로 해석할 수 없다.
- 검색 비교군은 질문 하나당 Tavily 기본 검색 한 번과 최대 5개 발췌를 받았다. 문항별 1~5를 벗어난 인용 번호는 임의로 다른 위치에 연결하지 않았다. 이 제약은 검색군의 인용 점수를 낮출 수 있다. 정답 판정은 인용 여부와 분리했다.
- 앱은 실제 질문 처리 함수가 반환한 공유용 답변과 근거를 읽었다. 화면 클릭·렌더링 시간은 제외했다. 모바일, 빈 색인, 다른 네트워크, 동시 접속에서 측정하지 않았다. 중복 호출을 막고 분당 한도를 지키기 위해 요청을 지연시켰다. 외부 조건은 묶음 호출이라 속도 비교에서 제외했다.
- 모델 한도 응답이 나온 08번은 앱이 실제로 원문을 제공해 최초 결과를 유지했다. 비교군에서 한도 응답 및 형식 오류가 발생한 두 묶음과 앱 프로세스가 중단된 12번은 답변이 저장되지 않아 재개했다. 실패한 시도의 대기 시간은 문항별 시간에 포함하지 않았다.
- 개인 조회는 [별도 테스트](../../desktop/test/private-access.test.mts)에서 확인한다. 모의 질문에 이용 불가와 공식 조회 경로를 제공하는지, 일반 절차 질문은 통과하는지 점검한다.

## 실제 요청을 다시 실행하는 경우

모델 및 검색 API 사용량이 발생한다. 비용과 외부 전송을 확인한 뒤에만 실행한다. Windows에서 저장소의 앱을 먼저 실행하고 각자 API를 설정해야 한다. 앱의 모델은 `gemini-3.5-flash-lite`다. 개인 자료를 넣지 않은 별도 프로필을 권장한다. 실험은 사용자의 기존 대화 기록을 모델에 제공하지 않는다. 저장소 밖의 빈 폴더에서만 실행한다.

```powershell
$run = Join-Path $env:TEMP ("neo-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run
Copy-Item docs/benchmark/questions.json $run
Set-Location desktop
node --experimental-strip-types scripts/compare-three.mts $run search
node --experimental-strip-types scripts/compare-three.mts $run compare
node --experimental-strip-types scripts/compare-three.mts $run app
node --experimental-strip-types scripts/compare-plain.mts $run
```

원자료와 실행 로그는 로컬에 남기고 공개 저장소에 넣지 않는다. 출력 파일이 있는 문항은 건너뛴다. 한도에 도달하면 재개 전에 사용량과 초기화 시점을 확인한다. 학교와 검색 서비스의 자료는 바뀔 수 있다. 같은 날짜의 원본 색인과 원문 전체를 배포하지 않아 답변이 완전히 일치한다는 보장은 없다. 다른 기준일로 다시 실험한다면 질문·모범답안·해시·프롬프트 날짜를 함께 갱신해야 한다.
