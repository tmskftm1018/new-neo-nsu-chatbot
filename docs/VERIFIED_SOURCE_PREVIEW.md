# New Neo 공식 출처 검증 미리보기 / Verified-source preview

이 브랜치는 학교 공식 자료의 **출처, 적용 범위, 원문 인용**을 서로 대조하는 변경을 검토하기 위한 소스 미리보기입니다. 설치 파일 또는 배포가 아니며, 검토 중인 기능이 실제 학교 자료를 자동으로 내려받도록 설정하지 않았습니다.

## 들어 있는 것

- 공식 안내와 공지의 소유 기관, 게시글·메뉴 식별자, 연도·학기·모집 단계가 일치하는지 확인하는 검색·답변 절차입니다. 표는 가능하면 행과 열 정보를 유지하며, 다른 행의 대상과 수치 또는 다른 전형을 합치지 않습니다.
- 독립적으로 승인된 원본만 검증하는 개발용 경로입니다. 동일 이름의 메뉴는 전체 상위 경로·숫자 ID·공식 링크를 대조하고, 공개 여부·버전·본문 해시는 별도로 확인합니다. PDF 검증은 원본 물리 페이지를 유지합니다. 표지 OCR은 참고 관찰일 뿐이며 공식 근거나 인용을 만들지 않습니다.
- 개발용 오프라인 수집 계획은 승인된 목록에서 변경 없는 자료를 건너뛰고, 접근 제한이 확인되면 계획을 중단합니다. **요청을 보내거나 실행 일정을 만들지 않습니다.** 합성 자료 6건을 같은 조건으로 비교했을 때 계획이 6건에서 3건으로 줄었으며, 이 테스트에서는 실제 요청을 하지 않았습니다.

일반 앱은 기존 질문 처리 경로를 사용합니다. 개발용 통합 검토(`NEO_UNIFIED_PILOT`)와 원문 우선 확인 실험(`NEO_INDEXED_ORIGINAL_PRIORITY`)은 명시적으로 켜기 전까지 기본 OFF입니다. 로컬 승인 판본 검토는 별도 개발 실행에서만 활성화됩니다. 이 미리보기에는 과거 평가 문항·정답, 사용자 프로필, 수집 원문·PDF, 인증 정보, 설치본을 새로 포함하지 않았습니다.

## 검증 범위

별도 승인된 공식 대학원 장학 안내 HTML 확인에서 표의 데이터 행 22개를 읽고 구조 정보를 유지했습니다. 이는 표를 읽을 수 있다는 확인입니다. 정책의 적용 시점이나 현재 장학 금액·자격을 확인한 것이 아니며, 실제 학생 질문에 대해 답변 품질을 측정한 것도 아닙니다. 미공개 질문 기준 **85% 목표는 아직 검증된 달성 상태가 아닙니다**.

## Local review / 로컬 확인

With the project dependencies already present and Node.js 24, from `desktop`:

```sh
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build
node build.mjs
node --experimental-strip-types --disable-warning=ExperimentalWarning --test
node scripts/smoke-offline.mjs
```

The focused menu and HTML tests use generated fixtures and the real desktop action with local adapters. The Korean OCR fixture draws a synthetic first-page image using an installed Korean system font and locally packaged OCR assets; it is not a live school-PDF test. These checks do not install or publish the app, acquire school pages, use Gemini, or establish real-world coverage or accuracy.

이 검토본에서 기존 로컬 의존성으로 컴파일·빌드, 테스트 298개, 오프라인 실행 점검이 통과했습니다. 대학원 장학 표의 구조 확인은 별도 읽기 결과이며, 그 페이지를 현재 장학 답변에 연결한 것은 아닙니다.
