# New Neo 남서울대 챗봇

학생이 한 번에 여러 가지를 물으면 남서울대 공개 자료에서 항목별로 답을 찾고, 확인한 내용과 원문 링크를 함께 보여주는 학생 개발 프로젝트입니다.

**[경진대회 발표안 · 6장, 5분](docs/presentation/README.md)** · [작동 원리·사용 기술·수치 계산법](docs/presentation/기술과-측정.md) · [비교 그래프 PNG](docs/presentation/비교.png) · [실험 보고서](docs/presentation/결과.md) · [실제 답변과 채점 근거](docs/presentation/채점.md)

발표 순서는 팀명 및 발표 제목 → 아이디어 소개 → 개발 방법과 비교 실험 → 서비스 시연입니다. [발표 가이드](docs/presentation/README.md)에는 장별 멘트와 시연 질문, [기술과 측정](docs/presentation/기술과-측정.md)에는 코드 위치와 문항별 채점, 엑셀 계산식이 있습니다.

## 2026년 12월 16일 최종 비교

같은 Gemini 3.5 Flash Lite 모델에 남서울대 공지에 관한 새 질문 8개를 한 번씩 입력했습니다. 일반 Gemini는 날짜와 질문만 받았고, New Neo는 학교 자료 검색과 원문 검증을 함께 사용했습니다.

| 측정 항목 | 검색 없는 Gemini API | New Neo |
|---|---:|---:|
| 정확하게 답한 핵심 정보 | 3/16 (18.75%) | **13/16 (81.25%)** |
| 두 항목을 모두 맞힌 질문 | 1/8 | **5/8** |
| 원문과 모순된 핵심 정보 | 1/16 | **0/16** |
| 확인하지 못한 핵심 정보 | 12/16 | **3/16** |
| 정답 공지 직접 링크 | 0/8 | **8/8** |
| 평균 처리 시간 | **1.78초** | 4.70초 |

New Neo는 정확하게 답한 항목이 10개 더 많았고 평균 2.92초 더 걸렸습니다. 양쪽에서 서버 오류가 한 번씩 발생했습니다. 일반 Gemini가 응답을 반환하지 못한 문항을 양쪽에서 빼도 항목 정답률은 21.43%와 78.57%였습니다. 전체 환각률을 추정하기에는 표본이 작습니다.

[실험 기준](docs/presentation/protocol.md) · [항목별 CSV](docs/presentation/문항별.csv) · [최신 개선 사항과 시연 순서](docs/presentation/README.md#시연-순서)

## 질문 처리 과정

1. [질문 분석](desktop/src/turn-plan.ts)에서 대화 맥락과 요청 항목을 정리합니다. 같은 질문 안에서만 분석 결과를 재사용합니다.
2. [학교 자료 검색](desktop/src/campus-catalog.ts)에서 저장된 자료와 학교 게시판을 확인합니다. 제목은 탐색에 쓰고 답변은 본문에서 검증합니다. 마감·변경처럼 시점이 중요하면 최신 원문 확인을 시도합니다.
3. [표 구조 복원](desktop/src/html-tables.ts)과 [관련 구절 선택](desktop/src/retrieval.ts)을 거쳐 필요한 부분을 추립니다. [첨부 문서](desktop/src/documents.ts)는 가능한 경우 출처와 쪽을 유지합니다.
4. [누락 항목 검토](desktop/src/field-review.ts)와 [추가 확인](desktop/src/answer-completion.ts)을 거칩니다. 같은 공지의 본문과 첨부부터 다시 살피고, 서로 다른 공지의 조건을 섞지 않도록 대조합니다.
5. [답변 화면](desktop/src/renderer/AnswerView.tsx)에 확인된 답과 근거를 표시합니다. 일부 질문은 모델 없이 원문에서 직접 답합니다. [공식 기관 보완 검색](desktop/src/agency-research.ts)은 필요할 때만 사용하며 최종 실험에서는 Tavily를 껐습니다.

## Windows에서 실행

Node.js 24와 Microsoft Edge를 준비한 뒤 저장소 루트에서 실행합니다.

```powershell
cd desktop
npm ci
npm run local
```

앱의 **API 연결 설정**에서 본인의 Gemini 키를 입력합니다. Tavily는 선택 사항입니다. 샘플은 키 없이 확인할 수 있습니다. 로컬 의미 검색 모델은 `npm run setup:embeddings`로 따로 설치합니다. 학교 자료와 색인은 포함하지 않아 새 환경에서의 속도와 결과는 실험 환경과 다를 수 있습니다.

### 검증

```powershell
npm test -- --test-concurrency=2
npm run build
npm run smoke:offline
```

최종 개발 검증에서 자동 테스트 310개가 통과했습니다. 첫 전체 실행 중 PDF 검증 프로세스가 한 번 종료되어 동시 실행 수를 2로 낮춰 재검사했습니다. [추가 회귀 테스트 12개](desktop/test/turn-flow.test.mts)는 질문 간 격리, 출처 일치, 첨부 보완과 저장본 전용 요청 등을 다룹니다. 이 검사는 실제 질문 정답률 평가와 별개입니다.

## 데이터 처리

- 학교 공식 서비스와 별도로 운영하는 학생 프로젝트입니다. 로그인한 사용자의 성적이나 개인별 합격 여부는 조회하지 않습니다.
- 로컬 실행 시 API 키는 Windows 사용자 계정으로 암호화해 저장합니다. 모델을 사용하는 경우 질문과 관련 근거가 선택한 제공자에 전달될 수 있습니다.
- 공개 자료에는 앱 소스, 실행·검증 도구, 최종 발표 자료와 평가용 질문·응답이 포함됩니다. 개인 대화 기록, 키, 사용자 프로필, 수집 캐시, 설치 파일은 제외했습니다.
