# New Neo 남서울대 챗봇

**2026년 12월 15일 업데이트** · 한 공지에서 여러 항목을 확인할 때 Gemini가 원문 행을 선택하고 앱이 인용을 대조합니다. Gemini가 503을 반환하면 같은 질문에서 재호출을 멈추고 30초 동안 모델 호출을 쉽니다. 이때 공식 공지에서 확인 가능한 항목은 원문 발췌로 표시합니다. 학교 자료를 새로 조회하려면 네트워크가 필요합니다.

아래 수치는 이 업데이트 이전 버전의 결과입니다. 이번 버전은 [모의 장애 테스트](desktop/test/article-fallback.test.mts)와 저장된 공지를 이용해 점검했습니다. 실제 API 재평가는 중단했고 새로운 정답률은 아직 확정하지 않았습니다.

**새 20문항 평가** · [결과와 실패 사례](docs/benchmark/blind.md) · [발표용 그래프](docs/benchmark/blind.svg) · [문항별 CSV](docs/benchmark/blind.csv) · 2026년 12월 15일

필수 정보 40개 중 검색 없는 Gemini API는 2개(5%), 같은 모델을 사용한 New Neo는 20개(50%)를 맞혔습니다. New Neo는 모든 문항에서 기준 공지 링크를 보여줬고, 두 항목을 모두 맞힌 문항은 6/20개였습니다. 처리 시간 중앙값은 14.50초였습니다.

**이전 개발용 평가** · [같은 10문항 재시험](docs/benchmark/fields.md) · [최초 비교](docs/benchmark/fresh.md)

처음 측정한 필수 사실 정답 수는 검색 기능이 없는 Gemini API 1/20개, New Neo 9/20개였습니다. 이후 개발에 사용한 같은 문항에서 New Neo는 상충하는 표시가 없는 정답 16/20개, 처리 시간 중앙값 6.40초를 기록했습니다.

남서울대학교의 공개 공지와 공식 안내를 찾아 원문과 함께 보여주는 Windows 데스크톱 프로젝트입니다. 본교, 학과, 입학처, 도서관, 생활관의 공개 자료를 사용합니다.

**발표 준비** · [성능 비교와 발표 흐름](docs/benchmark/README.md) · [문항별 판정과 공식 근거](docs/benchmark/results.md) · [차트용 CSV](docs/benchmark/summary.csv) · [실험 기준](docs/benchmark/protocol.md)

학교가 운영하는 서비스와 구분되는 학생 개발 프로젝트입니다. 로그인한 개인의 성적이나 합격 여부는 조회할 수 없습니다.

## 실행

공개본은 Windows에서 Node.js 24와 Microsoft Edge로 실행할 수 있습니다. 저장소 루트에서 실행합니다.

```powershell
cd desktop
npm ci
npm test
npm run local
```

앱의 **API 연결 설정**에서 본인의 Gemini 키와 필요 시 Tavily 키를 입력합니다. 앱의 샘플과 지원 게시판의 기본 목록 조회는 키 없이 사용할 수 있습니다.

의미 검색에 쓰는 E5 모델은 `npm run setup:embeddings`로 별도 다운로드합니다. 모델과 사전 수집한 검색 색인은 저장소에 포함하지 않았습니다. 새 설치에서의 수집 범위와 속도는 실험 PC와 다를 수 있습니다. 빌드 후 `npm run smoke:offline`으로 샘플 동작을 점검할 수 있습니다.

## 소스 구성

- `desktop/src/renderer`는 질문, 답변 기록, 공식 근거를 보여주는 React 화면입니다.
- `desktop/src/campus-catalog.ts`와 게시판별 수집 코드는 학교가 공개한 목록과 글을 읽습니다.
- `desktop/src/documents.ts`는 웹 본문, PDF 쪽, 이미지 OCR에서 근거를 추출합니다.
- `desktop/src/actions.ts`와 `providers.ts`는 조사 흐름과 모델 연결을 처리합니다.
- `desktop/src/retrieval.ts`, `answer-review.ts`, `agency-research.ts`는 관련 구절 선택, 근거 검증, 외부 공식 기관 보완 조사를 담당합니다.
- `desktop/test`는 공식 근거 확인과 날짜·출처 판정에 대한 테스트를 담습니다.

## 데이터 처리

- 로컬 브라우저 실행 서비스는 `127.0.0.1`에서만 연결을 받습니다. 조사 API는 앱의 로컬 세션과 요청 출처를 확인합니다.
- API 키는 현재 Windows 사용자 계정의 암호화 저장소를 사용합니다. 앱 설정에 입력한 키는 로컬 저장 프로필에 보관됩니다.
- 모델이 필요한 질문에서는 질문과 답변에 필요한 근거가 사용자가 연결한 외부 모델에 전달될 수 있습니다. Tavily 보완 검색을 사용하는 경우 검색어가 Tavily에 전달됩니다.
- 이 저장소는 소스와 개발에 필요한 파일을 공개합니다. 운영 설정, 질문 기록, 학교에서 내려받은 자료, 실행 파일은 별도 환경에 저장합니다.
