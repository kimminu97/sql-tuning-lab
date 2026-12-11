# Phase 13-B-11 UI·UX와 업무 흐름 검증

## 기준선과 환경

Phase 13-B-10 변경 12개를 검토했다. 이전 기록의 xUnit 1,154개, Vitest 294개, Chrome 79개, Windows 로컬 호스트 4개와 작업 범위를 대조했다. `38f923b3a06df84b0edb74daf6549d765b8b9472`로 커밋하고 깨끗한 로컬 `main`에 fast-forward했다. 13-B-11 수정은 `codex/phase-13-b-11`에 남긴다. 검증 자료와 브라우저 프로필은 로컬 Git 제외 경로에 저장했다.

Windows 11 25H2, Chrome 158.0.8127.109, Node 24.22.3, .NET SDK 10.0.404·런타임 10.0.15 환경이다. 기준과 수정판을 일반 Release Vite 자산으로 실행했다. 기능 회귀에서 실제 로컬 ASP.NET Core를 호출했으며 제품 페이지의 HTTP(S) 요청을 루프백으로 제한했다. 소형 T-SQL, SQL009~011 진단 1,088개를 생성하는 합성 입력, 199,892자·521문장 프로시저, 10·100·500·501 연산자 합성 계획, 기존 공개 Showplan, DDL·JSON 및 SSMS 메시지 표본을 사용했다. [13-B-10 검증](memory-stability-final-validation.md)

## 화면 구조와 업무 시나리오

작업 공간은 SQL 편집과 진단, 오프라인 스키마, 프로시저와 문장 연결, 단일·전후 실행계획, 종합 검토, 보고서·실측·프로젝트가 같은 페이지에 있다. 원본 근거는 각 소유 영역에서 표시하고 종합 화면에서 탐색할 수 있다.

| 경로 | 실제 Chrome에서 수행한 조작과 확인 |
| --- | --- |
| SQL만 분석 | 최초의 합성 SQL과 사용자 입력, SQL 분석, 진단 선택으로 Monaco 이동, 조건과 검증 전 예제, 생성과 복사를 확인했다. 분석 후 요청 SQL 보존, 한글·보충 Unicode와 UTF-16 위치, Undo/Redo의 기존 편집 동작을 검토했다. 1,088개 진단에서 규칙·심각도 필터, 25·50·100개 페이지와 전체 집계를 비교했다. |
| ERP 형태 프로시저 | 199,892자·521문장 규모를 실제 붙여넣기했다. 합성 구조 회귀에서 여러 JOIN, 임시 객체, 반복 UPDATE, 분기, WHILE/CURSOR, 외부 호출, 동적 SQL 경계를 살폈다. 읽기·쓰기, 임시 객체 재생성, 원문 이동, 단일 문장 흐름 그래프와 보고서 요약을 확인했다. 반복 참조는 정적 기록으로 읽는다. |
| 실행계획·병목 | 합성 및 기존 공개 계획을 입력했다. 복수 Statement와 QueryPlan, 중복 NodeId, PLAN001~006, 누락과 0, 관계 범위, 실제 행 수·추정치, Memory Grant·Spill, 병렬·미완료 카운터 보류를 확인했다. 순위는 해당 QueryPlan과 선택한 지표를 기준으로 읽는다. 경고·연산자·SQL 링크 이동을 재검증했다. |
| 그래프 | 10·100·500개 노드, 501개 목록 대체, 폭과 깊이가 다른 계획을 확인했다. 키보드 노드 선택과 이동, 확대, 화면 맞춤, 드래그, 계획 전환 및 노드 상세를 점검했다. 표시 기준과 데이터 범위는 기존과 같다. |
| 스키마와 초안 | DDL·JSON 스키마 적용과 SQL Server 2016 이상 카탈로그 추출 SQL 복사, 대상 DB·NULL·자료형·기존 인덱스 확인을 재현했다. 지원 SQL002·004·005·009·011의 초안 범위, 조건 확인, 이름·자료형 충돌, 차단 후 이전 복사 제거를 대조했다. 인덱스는 Equality·Inequality·INCLUDE, 기존 Key·INCLUDE 구성, 환경 확인 후 검토용 초안과 생성 보류를 확인했다. XML Impact는 추정값으로 표시한다. |
| 전후·SSMS | Before/After 업로드, Statement/연산자 자동 후보와 사용자 확인, 회차 선택·제외·복원, Compile/Execution, 동시 수집 확인 해제, 중앙값 및 비교 보류, 서로 방향이 다른 경과시간·CPU·읽기를 확인했다. 경고 변화와 실측 결과를 보고서에서 대조했다. 계획 연결이 오래되면 연결된 근거가 무효화되고 독립 SSMS 비교는 조건에 따라 유지된다. |
| 종합·저장 | 입력 현황에서 우선 검토 그룹, 조건·경고·실측 근거, 목록과 페이지, 상세와 관계, 원본 근거 이동, 사용자 검토 상태를 확인했다. 화면 필터와 전체 집계의 차이를 대조했다. 보고서 HTML·Markdown 다운로드, V1/V2 JSON, 이전 스냅샷 복원, 파일 교체 확인·취소와 포커스를 검증했다. |

## 확인된 문제와 개선

| ID | 우선순위 | 기준에서 재현한 문제 | 수정과 확인 |
| --- | --- | --- | --- |
| B11-01 | P2 | 첫 화면에서 SQL만으로 시작할 수 있는지와 선택 자료의 위치가 분명하지 않았다. 종합 검토와 저장에 가려면 화면을 내려가야 했다. | 소개에서 SQL과 선택 자료를 안내하고 작업 영역 링크 6개를 추가했다. 주요 목적지 제목 또는 펼침 컨트롤에 한 번의 조작으로 도달한다. Monaco의 기본 Ctrl+M·Tab 이동을 안내한다. Chrome 80. |
| B11-02 | P2 | 360px에서 종합 필터 10개가 표시되고, 항목을 Enter로 열어도 포커스가 목록에 남았다. | 기본 필터 3개와 접을 수 있는 상세 필터 7개를 제공한다. 접으면 적용 수를 표시한다. 항목을 열면 상세로 이동하고 돌아가기 버튼은 해당 행을 접고 포커스를 복구한다. 제목에서 첫 검토 행까지 기준 1,393px, 수정 919px로 같은 입력에서 474px 줄었다. Chrome 81. |
| B11-03 | P1 | 미리보기가 열려도 포커스는 토글에 남았다. Object URL 생성 실패를 주입하면 보고서 다운로드 핸들러가 예외를 처리하지 않아 사용자 피드백이 없었다. 프로젝트 저장 성공 시 다운로드 버튼이 사라지면 포커스는 문서로 빠졌다. | 미리보기 영역에 포커스를 주고 다운로드 준비 오류를 화면에 표시한다. 현재 확인 상태에서 재시도할 수 있고 브라우저에 전달한 요청만 성공으로 알린다. 프로젝트 저장, Escape 취소 및 복원 후 해당 작업 버튼에 포커스를 둔다. Chrome 82. |
| B11-04 | P2 | 잘못된 스키마 교체 뒤 기존 스키마가 유지되는지 오류에서 알 수 없었다. 단일 실행계획 교체 실패 뒤 현재 유효한 계획과 복구 방법이 오류에서 드러나지 않았다. | 스키마 보존 또는 재적용 안내와 단일 계획 재선택 안내를 표시한다. 파일 취소 시 현재 계획 유지, 실패한 대체 입력의 단일 계획 무효화, 별도 SQL 결과 유지 계약을 대조했다. Chrome 83. |

SQL 탐지와 근거 범위, 조건 만족·충돌·미확인, 추정·실측·보류, 임시 객체 수명, 인덱스 및 개선 SQL 생성·검증 기준은 기존 결과를 사용한다. 사용자의 검토 완료와 ScriptDom 구문 검증, SQL Server 결과 동등성·실행 성능은 각각 별도 상태다. 파일이 잘못됐을 때 요청 원문이나 예외 세부 정보가 표시되지 않도록 다운로드 오류 문구는 고정했다.

## 화면 및 접근성

- 실제 Chrome에서 1920×1080, 1366×768, 1280×800, 1024px, 768px, 360px와 320 CSS px를 사용했다. 기준·수정 주요 화면에서 페이지 전체 가로 넘침이 없었다. Monaco, 그래프와 표의 내부 가로 탐색은 유지했다. 320px은 별도 뷰포트 측정이다. [WCAG Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow)
- 격리 Chrome 프로필의 실제 페이지 확대 설정을 125%, 150%, 200%로 바꿨다. `devicePixelRatio`가 각각 1.25, 1.50, 2.00이고 CSS 뷰포트가 1,080·900·675px로 줄어든 것을 측정했다. SQL 분석과 키보드로 종합 검토 상세 열기 및 가로 넘침 부재를 확인했다. [Chrome 페이지 확대](https://support.google.com/chrome/answer/96810)
- 실제 Tab, Shift+Tab, Enter, Space, Escape와 그래프 방향키 흐름을 점검했다. 작업 영역은 링크, 필터는 기본 select, 검토 단계는 기본 details/summary를 사용한다. 비교 화면의 보기 버튼은 누름 상태가 있는 버튼 그룹이다. 프로젝트 교체는 인라인 확인이며 Escape로 취소할 수 있다. 포커스를 배경에 가두는 모달 동작은 사용하지 않는다. [WAI 키보드 인터페이스](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/) · [탭](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) · [모달 대화상자](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
- Chrome 접근성 트리에서 주요 제목과 분석 컨트롤 이름을 확인했다. 주요 링크·필터·버튼의 계산된 색을 확인했다. 화면 안내 9.91:1, 작업 링크 13.51:1, SQL 분석 버튼 11.19:1, 계획 오류 9.81:1, 종합 필터 16.05:1이었다. 이 표본은 일반 텍스트의 4.5:1 기준을 충족한다. 스크린 리더, 전체 색상 조합과 WCAG 적합성 인증은 검증 범위 밖이다. [WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [WCAG Quick Reference](https://www.w3.org/WAI/WCAG22/quickref/)

| 대상 | 기준과 수정본의 같은 파일명 |
| --- | --- |
| 최초 및 SQL | `01-start.png`, `02-sql.png`, `12-dense.png` |
| 계획, 스키마, 개선 SQL | `03-graph.png`, `04-schema.png`, `05-rewrite.png` |
| 종합·보고서·오류 | `06-integrated.png`, `07-report.png`, `08-plan-error.png` |
| 작은 화면과 프로시저 | `09-small.png`, `10-small-integrated.png`, `11-small-project.png`, `13-procedure.png` |

로컬 `.phase2-tools/phase13b11-before` 및 `phase13b11-after`에 캡처했다. 두 빌드의 작은 화면 배치·대비 대조는 `phase13b11-layout-{before,after}`, 실제 확대는 `phase13b11-zoom-final`, 복구와 40단계 깊은 그래프는 `phase13b11-recovery-final`, `phase13b11-graph-final`에 있다. 캡처와 시간은 자동화된 조작 결과다. 사용자 만족도와 업무시간 절감률을 측정하지 않았다.

## 오류 복구, 데이터 보호와 후속 보안

SQL 분석 실패, XML 문법·형식·인코딩과 크기 오류, 스키마 실패, 요청 경쟁, 프로젝트 저장·복원의 유효성 및 다운로드 준비 실패를 재현했다. 로컬 API 요청의 연결 거부를 브라우저에서 한 번 모사한 뒤 현재 SQL을 그대로 전송해 복구했다. 360px에서 DDL 2,001객체 입력의 거부와 기존 120자 식별자 객체 보존, 가로 넘침 부재를 확인했다. 프로젝트에서 저장되는 항목은 작성 정보·실측 기록·선택된 요약이며 SQL·Showplan·스키마 원문은 복원에 포함되지 않는다.

13-B-12에서 Host·Origin·Fetch Metadata와 CORS, XML DTD·외부 엔터티, JSON·DDL과 크기·깊이 제한을 재검증한다. 개선 SQL·인덱스 생성 API와 로컬 자산, 로그·브라우저 저장소, 다운로드 Object URL 및 내보내기, 프로젝트 JSON, 의존성, 계측 자료와 오류 메시지도 인계한다. 이번 변경의 오류 경로와 보고서 내보내기에서는 합성 예외 문자열의 미노출을 확인했다. 실제 DB, SQL·DDL 실행, 원격 연동, 운영 사용자 실험은 수행하지 않았다.

## 정확성, 테스트와 빌드

| 검사 | 기존 고유 | 신규 | 최종 통과 | 실패·취소·건너뜀 |
| --- | ---: | ---: | ---: | ---: |
| xUnit | 1,154 | 0 | 1,154 | 0 |
| Vitest | 294 | 0 | 294 | 0 |
| Chrome E2E | 79 | 4 | 83 | 0 |
| Windows 로컬 호스트 | 4 | 0 | 4 | 0 |
| 합계 | 1,531 | 4 | 1,535 | 0 |

Chrome은 공개 계획을 포함해 전체를 다시 실행했다. B1-01 이전 검토 재활성화, B1-02 중복 이동, B1-03 생략 집계 6쌍을 포함한다. 입력과 연결 무효화, 타입·NULL·Collation 보호, PLAN 경고 소유와 런타임 보류, 스키마·인덱스·프로시저 증거, JSON V1/V2와 다운로드 기존 검증을 유지했다. 네 개의 집중 시나리오는 기준의 누락·포커스 문제를 재현하고 수정판에서 통과했다. 새 시나리오에서 제공된 Playwright 파일 선택 취소는 빈 입력 이벤트를 확인했으며 Windows 파일 선택 대화상자의 직접 키 입력은 별도 범위다.

.NET Release 코어·API·테스트와 Windows 호스트 모드 빌드, TypeScript 타입 검사, Vite 배포 빌드가 통과했다. Vite의 500kB 청크 경고는 남아 있다. 로컬 Windows 호스트 빌드는 검증용이며 최종 패키징은 13-B-14로 인계한다.

## 성능 및 메모리 회귀

동일 Release API·합성 입력·Chrome 뷰포트에서 두 번 워밍업하고 7개씩 측정했다. 대표 중앙값과 양쪽 관측 범위를 기록했다. 측정은 조작과 목표 요소, 해당 케이스에서 두 프레임까지 포함한다. 다른 구간인 13-B-9의 최초 그래프 표시 비용과 직접 합산하지 않는다.

| 작업 | 13-B-10 중앙값 ms | 13-B-11 중앙값 ms | 기준 / 수정 범위 ms |
| --- | ---: | ---: | --- |
| 새 컨텍스트의 Monaco 입력 준비 | 437.39 | 466.55 | 421.56~462.76 / 450.10~493.96 |
| 대형 SQL 분석 | 210.10 | 197.00 | 193.93~291.98 / 194.45~245.36 |
| 1,088개 진단 최초 표시 | 208.80 | 172.37 | 141.76~243.27 / 125.54~275.99 |
| 1,088개 진단 중 25개 페이지 이동 | 42.64 | 45.13 | 39.41~57.20 / 42.17~56.52 |
| 1,088개 진단 중 100개 페이지 이동 | 101.37 | 65.61 | 76.16~134.86 / 56.74~69.60 |
| 500노드 반복 그래프 열기 | 211.71 | 237.22 | 170.32~272.67 / 176.60~313.98 |
| 500노드 선택 | 76.68 | 70.09 | 69.65~85.14 / 63.51~91.19 |
| 2,000객체 스키마 교체 | 120.44 | 118.00 | 114.39~179.13 / 115.37~131.31 |
| 종합 화면 열기 | 65.34 | 66.71 | 56.14~83.69 / 57.13~75.82 |
| 종합 상세 열기 | 46.88 | 46.74 | 43.57~50.33 / 45.88~47.66 |
| 보고서 미리보기 | 74.07 | 71.26 | 57.77~104.27 / 58.36~93.18 |

이 실행에서 최초 입력 준비와 500노드 열기 중앙값은 증가했다. 양쪽 표본 분포가 겹치며 성능 차이의 지속성과 원인 분리는 후속 항목이다. 그래프의 DOM 5,003개, 진단 25·50·100 페이지의 DOM 320·595·1,145개, 계측한 계획·그래프·종합 요약·SQL 응답 지문 12개는 두 판에 동일했다. 종합 열기·상세·미리보기와 최초 진단 표시의 표는 확인 화면을 실제로 해제한 다음 여는 별도 대조 값이다. 종합 열기의 DOM은 1,245→1,248개이며 React 커밋 중앙값은 양쪽 모두 2회였다. 로컬 원시 계측은 `phase13b11-timing-{before,after}.json` 및 `phase13b11-timing-focused-{before,after}.json`에 있다.

13-B-10의 최소 재현 세 건은 진단 GC 후 교체된 계획·스키마·분석 태그가 모두 없어졌다. 기준과 같은 파일 이벤트 대조 방식으로 수정본 혼합 업무를 10회 반복했다. 10회 진단 GC 후 힙은 19.84MiB였고 13-B-10의 동일 대조 10회는 19.78MiB였다. Monaco Model·Worker 각 1개, 활성 URL 0개, URL 33회 생성·33회 회수와 Observer 13회 생성·12회 해제를 확인했다. 앞선 두 혼합 실행은 시스템 가용 메모리 보호 기준에서 중단됐으며 위 값은 단독 재시도 결과다. 이 표본으로 수시간 사용 또는 전체 JS 객체의 수명을 재평가하지 않는다.

남은 UI 검토는 긴 요약을 가진 작은 화면의 세로 탐색, 실제 스크린 리더 사용, Windows 네이티브 파일 선택과 다운로드 권한 문제, 대형 그래프 최초 표시, Monaco 초기 입력 준비, 큰 스키마 교체 및 Vite 청크다. SQL 원문은 편집기에 붙여넣을 수 있으며 별도 SQL 파일 열기 컨트롤은 현재 화면에 없다.

## 변경 파일

- 제품 화면 · `App.tsx`, `AnalysisPanel.tsx`, `ExecutionPlanPanel.tsx`, `LocalProjectControls.tsx`, `TuningReportPanel.tsx`, `IntegratedTuningPanel.tsx`, `integrated.css`, `SchemaPanel.tsx`, `styles.css`.
- 실제 Chrome 계측과 테스트 · `audit-workspace.mjs`, `workspace-ux-workflow.mjs`, `workflow.mjs`, `measure-frontend-performance.mjs`.
- 사용 가이드와 인계 · `README.md`, `local-project-design.md`, `tuning-report-design.md`, 이 보고서, 최종 품질 검증 계획과 백로그.

## 로컬 재현

```powershell
Set-Location frontend
$env:SQL_TUNING_E2E_API_DLL = '<Release SqlTuningLab.Api.dll>'
$env:SQL_TUNING_E2E_DIST = '<Vite 배포 자산>'
node e2e/audit-workspace.mjs $env:SQL_TUNING_E2E_DIST '<로컬 캡처 경로>' '<합성 521문장 파일>'
$env:SQL_TUNING_AUDIT_ZOOM = '1'
node e2e/audit-workspace.mjs $env:SQL_TUNING_E2E_DIST '<별도 로컬 확대 캡처 경로>'
Remove-Item Env:SQL_TUNING_AUDIT_ZOOM
$env:SQL_TUNING_AUDIT_RECOVERY = '1'
node e2e/audit-workspace.mjs $env:SQL_TUNING_E2E_DIST '<별도 로컬 복구 캡처 경로>'
Remove-Item Env:SQL_TUNING_AUDIT_RECOVERY
$env:SQL_TUNING_AUDIT_GRAPH = '1'
node e2e/audit-workspace.mjs $env:SQL_TUNING_E2E_DIST '<별도 로컬 그래프 캡처 경로>'
Remove-Item Env:SQL_TUNING_AUDIT_GRAPH
node --test --test-reporter=spec --test-name-pattern='^(80|81|82|83) ' e2e/workflow.mjs
$env:SQL_TUNING_BENCH_WARMUP = '2'
$env:SQL_TUNING_BENCH_ROUNDS = '7'
$env:SQL_TUNING_FRONTEND_CASES = '^(startup|graph|integrated|schema|sql-pages|monaco)$'
node e2e/measure-frontend-performance.mjs $env:SQL_TUNING_E2E_DIST '<로컬 계측 JSON>'
```
