# Phase 10-B 메모리·Lookup·통계 실행계획 진단

Phase 10-A-1의 변경 19개와 빌드·테스트 652개를 다시 확인했다. 별도 작업 트리에서 `bb2c4ba191120522dfe096a9ab979f1c251a522b`로 기준선 커밋을 만들고 로컬 `main`에 fast-forward했다. Phase 10-B는 같은 검증 작업 디렉터리의 `codex/phase-10-b`에서 진행했다. 적용 범위는 입력 Showplan XML의 기록과 검토 절차다. 진단은 성능 영향을 **미측정**으로 표시한다. [Phase 10-A-1 검증](large-diagnostics-rendering-optimization.md)

## 근거와 지원 버전

| Showplan 요소·속성 | 로컬 공식 XSD에서 확인한 버전 | 단위와 필수 여부 | 미기록 처리 |
| --- | --- | --- | --- |
| QueryPlan/MemoryGrantInfo | 2012, 2016, 2016 SP1, 2017, 2019, 2022 | 요소는 선택. 직렬 필수·희망 KB는 필수, 나머지 KB는 선택 | 요소 없음 또는 개별 값 미기록 |
| GrantWaitTime | 같은 6종 | 선택. 2016 SP1 이후 확인한 XSD 주석은 초로 정의 | 미기록. DMV의 밀리초 대기와 별도로 표시 |
| Warnings/MemoryGrantWarning | 2016 SP1, 2017, 2019, 2022 | 요소 선택. 유형 및 요청·부여·최대 사용 KB 필수 | 경고 기록 없음 또는 세부 유형 미확인 |
| LastRequestedMemory, IsMemoryGrantFeedbackAdjusted | 2019, 2022 | 선택. 이전 요청 KB와 열거된 상태 | 미기록과 지원 범위 밖 상태 구분 |
| IndexScan/Lookup, RID Lookup 연산자 값 | 같은 6종 | Lookup은 선택 boolean. Key Lookup 명시 값은 2016 이후 확인 | 지원되는 형태에서 Lookup을 식별할 근거 필요 |
| ActualLogicalReads, ActualPhysicalReads, ActualReadAheads | 같은 6종 | 작업자별 선택값, 페이지 | 미기록과 0을 구분 |
| ActualRowsRead | 2016, 2016 SP1, 2017, 2019, 2022 | 작업자별 선택값, 행 | 미기록 |
| QueryPlan/OptimizerStatsUsage/StatisticsInfo | 2017, 2019, 2022 | 사용 목록은 선택. 통계명·변경 카운터·샘플링 % 필수, DB·스키마·테이블·갱신 시각 선택 | 미기록 또는 미지원. 객체명은 로컬 파서의 중복 확인에만 사용 |
| Warnings/ColumnsWithNoStatistics | 같은 6종 | 선택 열 참조 목록 | 경고 기록 없음 |
| Warnings/ColumnsWithStaleStatistics | 2022 | 선택 열 참조 목록 | 경고 기록 없음 |

Showplan의 공통 네임스페이스와 명시적 부모·자식 경로를 확인한다. 표의 버전은 확보한 Microsoft XSD에서 해당 구조를 확인했다는 뜻이다. 제품 파서는 기존 호환 정책대로 파일 전체를 XSD에 강제하지 않으며, 부분 캡처의 필드 누락과 알 수 없는 열거형을 표시한다. SQL Server 17.x 공개 캡처 일부는 2022 XSD에 맞는 범위에서 확인했다. 별도 17.x XSD 및 그 버전만의 새 구조는 미검증이다. [공식 Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/)

## PLAN004 메모리 부여

QueryPlan의 `MemoryGrantInfo` 하나를 정보성 진단으로 표시한다. 직렬 필수·희망, 선택 DOP의 필수·희망, 요청·부여·최대 사용 및 쿼리 상한, 이전 요청을 원래 KB 단위로 보여준다. `GrantWaitTime`은 XSD 설명에 따라 초로 표시한다. 부여량 대비 최대 사용량과 요청량 대비 부여량은 소수 6자리까지 표시하고, 부여량 − 최대 사용량은 부호를 포함해 보존한다. 원시 부호 없는 정수는 문자열이라 JavaScript에서 자릿수를 잃지 않는다. [Microsoft 메모리 부여 진단](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-memory-grant-issues) · [메모리 부여 DMV](https://learn.microsoft.com/sql/relational-databases/system-dynamic-management-views/sys-dm-exec-query-memory-grants-transact-sql)

쿼리 경과 시간 기록과 같은 QueryPlan의 유일한 루트에서 실행한 작업자의 종료 카운터를 요구한다. 실행 완료 근거 부족, 필드 누락·형식 오류, 분모 0이면 해당 계산을 보류한다. 이 조건이 실제 캡처 환경 전체를 확인해 주지는 않는다. 사용량이 부여량보다 큰 기록은 100%를 넘는 비율과 음수 차이를 표현한다. 절감 가능량과 SQL Server 프로세스·OS 사용량은 별도 조사 범위다.

`MemoryGrantWarning`은 XML의 원래 범위에 별도 기록한다. XSD 열거값 Excessive Grant, Used More Than Granted, Grant Increase를 허용한다. 알 수 없는 유형은 고정 문구로 안내한다. 수치가 낮다는 이유로 XML 경고를 생성하지 않는다. 피드백은 첫 실행, 정확한 부여, 비활성 기록, 조정 중, 안정, 백분위수 기준 조정을 고정 코드로 표시한다. 미기록은 기능 활성화 여부를 설명하지 않는다. PLAN002 Spill은 별도 XML 근거로 남으며 두 진단만으로 원인을 확정할 수 없다. [Memory Grant Feedback](https://learn.microsoft.com/en-us/sql/relational-databases/performance/intelligent-query-processing-memory-grant-feedback)

## PLAN005 Lookup

명시적 Key/RID Lookup 논리·물리 값과 `Clustered Index Seek + IndexScan.Lookup=true/1`을 지원한다. 상충하는 명시적 Lookup 유형과 일반 Seek는 제외한다. 개별 RelOp에 한 번만 기록하며 직접 상위 Nested Loops는 같은 계획의 구조로만 표시한다. 개별 카운터는 SQL Server가 보고한 누적값이다. 반환 행 수를 실행 수와 구분하며 읽기량에 실행 수를 곱하지 않는다. [Microsoft Showplan 연산자 설명](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference)

Parallel=false/0, Thread 0 하나, BrickId 미기록인 RelOp만 단일 작업자 합계 및 실행당 행·논리적 읽기를 계산한다. 실행 0은 별도 상태이며 평균은 보류한다. 병렬·불완전·중복 작업자에서는 XML 작업자별 카운터만 보여준다. 추정 행 수와 하위 트리 비용은 원래 연산자 기록이다. 반복 접근은 테이블 크기·조회 선택도·쓰기 부담과 함께 검토한다.

## PLAN006 통계

QueryPlan마다 사용 통계 목록을 진단 하나로 표시한다. DB·스키마·테이블·통계명 네 요소와 유효한 기록값이 모두 같은 중복 항목은 한 번 집계한다. 식별이 불완전하면 별도 기록으로 남긴다. 목록에는 변경 카운터, 0~100%의 샘플링 및 유효한 XSD 날짜·시간만 표시한다. 입력에 시간대가 없으면 새 시간대를 적용하지 않는다. QueryPlan 밖의 다른 통계 구조는 범위에 포함하지 않는다. [SQL Server 통계](https://learn.microsoft.com/en-us/sql/relational-databases/statistics/statistics) · [통계 메타데이터](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-stats-properties-transact-sql)

통계 사용과 명시적 열 경고를 분리한다. 미기록은 DB 객체가 없다는 뜻이 아니다. 낮은 샘플링, 변경 카운터 및 오래된 날짜만으로 통계 품질을 판정하지 않는다. PLAN003과 함께 표시하더라도 오차 원인은 별도 검증이 필요하다.

## 화면, 비교와 저장

- 기존 계획 목록은 30개씩 표시하며 규칙 필터를 제공한다. 근거는 펼칠 때 렌더링하고 큰 통계·작업자 표는 20개씩 보여 준다. 문장·QueryPlan 기록은 해당 범위로 이동하고 RelOp만 그래프나 목록에서 해당 노드를 선택한다.
- 전후엔 선택한 문장과 QueryPlan 범위의 기록을 보여 준다. 메모리 산술 변화는 양쪽 문장 모두 단일 QueryPlan이고 유형·변형이 일치하며 완료 근거가 있을 때 계산한다. Lookup의 런타임 변화에는 같은 Lookup 유형, 단일 작업자 수치와 사용자 확인 대응이 필요하다. 통계는 객체·환경 정합성을 확인하기 전까지 기록 수만 대조한다.
- SSMS 통합 표는 선택 QueryPlan 기록과 사용자가 선택한 회차의 CPU·시간·IO를 각각 표시한다. RelOp 읽기와 STATISTICS IO 테이블 합계를 별도로 제공한다.
- Markdown·HTML에는 안전한 건수, 메모리 수치, Lookup·통계 기록 및 보류 요약, 전후 변화와 가이드를 포함한다. JSON V1/V2는 기존 128 KiB 한도와 스키마를 유지해 규칙 ID·건수 및 허용 경고 코드만 저장한다. 이전 앱에서는 새 ID를 거부할 수 있다. 복원 시 이전 분석 스냅샷으로 구분한다.
- 새 응답에는 안전한 조정 코드와 수치만 포함한다. 통계 개체명, 파라미터, 원문 XML·SQL 및 알 수 없는 Feedback 문자열은 내보내기와 로그에 포함하지 않는다. XML 크기·노드·중첩 제한, DTD 금지와 외부 엔터티 거부는 기존 파서를 사용한다.

## 독립 검증 방법

10개 공개 Showplan과 합성 계획은 별도 네임스페이스 XPath로 조사한다. 실제 XML 메모리 속성, 단일 작업자 누적 카운터, 통계 속성과 경고를 제품 출력에서 독립적으로 산출한 뒤 대조한다. 범위·실행 0·누락·정밀도·비율·중복·음성 사례는 수기 기대값의 xUnit으로 추가 검증한다. 사용 통계 정보 1단위는 QueryPlan의 목록, Lookup 1단위는 RelOp, 각 경고 1단위는 해당 XML 기록이다. 경고와 정보성 기록을 따로 집계한다. [XPath 검증 스크립트](../../scripts/verify-advanced-plan-golden.ps1) · [공개 출처](../phase6/real-showplan-validation-report.md#공개-자료와-합성-자료)

10개 공개 계획에서 메모리 정보 13건, Key Lookup 2건, 통계 사용 목록 8건, 피드백 상태 1건을 확인했다. 공개 표본에서 Memory Grant 경고, RID Lookup과 통계 경고는 관측되지 않아 합성 계획으로 보완했다. 신규 전후 합성 계획 2개와 기존 2012·2022 대조 계획 2개를 포함해 14개 XSD 검증이 통과했다. 10·100·500노드 성능 입력도 모두 2022 XSD에 유효했다.

| 판정 단위 | TP | FP | FN | TN |
| --- | ---: | ---: | ---: | ---: |
| PLAN004 MemoryGrantInfo / QueryPlan | 17 | 0 | 0 | 4 |
| PLAN004 MemoryGrantWarning / Warnings 범위 | 1 | 0 | 0 | 13 |
| PLAN005 Key 또는 RID Lookup / RelOp | 5 | 0 | 0 | 118 |
| PLAN006 사용 통계 목록 / QueryPlan | 10 | 0 | 0 | 11 |
| PLAN006 명시적 통계 경고 / Warnings 범위 | 1 | 0 | 0 | 13 |

표에서 TP는 기록 확인, TN은 같은 단위에서 해당 기록이 없는 경우다. 부분 실행, 병렬 작업자, 0 분모 및 미지원 값의 정당한 보류는 별도 xUnit으로 분리했다. 표본의 성능 문제 정확도는 이 집계로 추정할 수 없다. 기존 PLAN001~003 XPath 검증도 동일 기대값으로 다시 통과했다.

## 성능

Windows 11, Ryzen 5 5600, .NET 10 Release에서 합성 XML을 사용했다. 백엔드는 3배치 워밍업 후 10배치, 배치당 10회 호출 평균의 중앙값이다. 생성만의 수치는 준비된 XML과 모델에 각 규칙을 호출해 측정했으며 전체 파싱 시간에 합산하지 않는다.

| RelOp / QueryPlan | 바이트 | 신규 진단 | 파싱(ms) | PLAN004 생성(ms) | PLAN005 생성(ms) | PLAN006 생성(ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 / 2 | 12,884 | 14 | 0.1611 | 0.0041 | 0.0063 | 0.0237 |
| 100 / 5 | 70,063 | 110 | 0.8625 | 0.0123 | 0.0986 | 0.0695 |
| 500 / 10 | 292,629 | 520 | 3.0143 | 0.0151 | 0.1779 | 0.0722 |

기존 규칙만 보이는 500노드·2,000개 출력의 전체 파싱 중앙값은 8.3382 → 6.9037ms였다. 이 값은 같은 합성 XML의 파서 관측이다.

Chrome 157 + Windows Release + 360px에서 신규 입력은 1회 워밍업 후 3회 중앙값으로 표시를 측정했다. 10·100·500노드의 표시 시간은 각각 49.6ms, 66.4ms, 133.0ms였다. 최대 사례는 QueryPlan 10개, Lookup 490개, 사용 통계 기록 250개, 신규 진단 520개였다. 같은 사례의 별도 관측에서 페이지 66.5ms, 통계 상세 101.9ms, 그래프 선택 64.7ms, 보고서 99.6ms, JSON 다운로드 126.9ms였다. 다운로드 시간에는 브라우저 파일 전송이 포함된다.

Phase 10-A-1의 동일 출력량 Chrome 비교와 같은 환경에서 3회 워밍업 후 10회 중앙값을 확인했다. SQL 응답 SHA-256이 두 단계에서 모두 일치했고 기존 PLAN은 2,000개 진단과 페이지당 30개 카드가 일치했다. [측정 스크립트](../../frontend/e2e/measure-finding-performance.mjs)

| 동일 출력량 지표 | Phase 10-A-1(ms) | Phase 10-B(ms) |
| --- | ---: | ---: |
| SQL 196,000자 · 1,088개 최초 표시 | 154.29 | 141.13 |
| SQL 대형 Monaco 강조 | 47.79 | 45.43 |
| SQL 대형 보고서 미리보기 | 66.68 | 63.78 |
| PLAN 500노드 · 2,000개 최초 표시 | 207.03 | 209.20 |

별도 E2E 한 번의 관측에서 기존 2,000개 계획의 페이지 이동은 71.8 → 71.8ms, 그래프 선택은 154.9 → 155.9ms, 보고서는 99.9 → 99.9ms였다. 이 값들은 반복 중앙값과 별도로 기록한다.

## 변경 범위와 검증

| 영역 | 파일 |
| --- | --- |
| Showplan Core | `PlanAnalysis.cs`, `ShowplanParser.cs`, `AdvancedPlanDiagnostics.cs` |
| 백엔드 검증 | `AdvancedPlanDiagnosticTests.cs`, `advanced-before-2022.sqlplan`, `advanced-after-2022.sqlplan`, 합성 픽스처용 `.gitignore` |
| 계획 UI와 모델 | `executionPlanApi.ts`, `planDiagnostics.ts`, `advancedPlanEvidence.ts`, `PlanDiagnosticsPanel.tsx`, `AdvancedPlanDetails.tsx`, `ExecutionPlanPanel.tsx`, `PlanComparisonPanel.tsx` |
| SSMS, 보고서·프로젝트 | `planStatistics.ts`, `planStatisticsReport.ts`, `reportSources.ts`, `analysisSnapshot.ts`, `localProject.ts` |
| 프런트엔드와 독립 검증 | `planDiagnostics.test.ts`, `advanced-plan-workflow.mjs`, `correlation-workflow.mjs`, `workflow.mjs`, `verify-advanced-plan-golden.ps1`, `verify-showplan-golden.ps1` |
| 문서 | `README.md`, 이 문서 |

빌드와 xUnit 461개, Vitest 199개, Chrome E2E 33개, Windows 로컬 호스트 4개가 통과했다. 고유 테스트 697개 중 신규는 45개다. 최종 실패·취소·건너뜀은 0개다. Vite의 기존 청크 크기 경고가 출력됐다. 초기 Chrome 회귀에서 기존 query-level PLAN001 포커스 변경을 발견해 레거시 탐색 동작을 복원한 뒤 전체를 통과했다.

Chrome 시나리오에서 명시적 메모리 경고와 계산 정보, Lookup 접근량·그래프 이동·사용자 확인 대응, 통계와 경고·보류, SSMS 반복 회차와 안전한 Markdown·HTML·JSON, 360px에서 대량 통계 상세의 페이지 이동을 확인했다. 기존 지연 응답·500노드 초과 목록·XML과 SQL 제한 회귀를 함께 실행했다. 실제 SQL Server의 성능 영향과 스키마에 기초한 개선안, 장시간 워크로드의 통계 품질, 실제 스크린 리더는 미검증이다.

## Phase 10-C 인계

작업자 CPU·경과시간, 실제 읽기량과 반복 실행 횟수, Spill, QueryPlan 부여량 및 비교 가능한 행 수 차이를 병목 후보의 독립 신호로 사용할 수 있다. 10-B의 읽기량 확장은 Lookup 작업자에 한정된다. 단위, 누락 여부, 작업자·RelOp·QueryPlan 범위와 수집 조건을 후보에 함께 표시한다. 같은 범위의 근거가 충분할수록 우선 검토하고 충돌하거나 비어 있는 지표는 보류한다. 원인 및 성능 변화 확정은 실제 SQL Server 환경에서 별도로 검증한다.
