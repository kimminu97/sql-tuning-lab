# Phase 9-D Showplan 성능 경고 진단

PLAN001~003은 로컬로 연 Showplan 파일에서 검토할 XML 기록과 런타임 행 수 차이를 표시한다. 진단에는 규칙 ID·범주, 근거 종류·상태, 검토 절차·제약, 파일 안의 Statement·QueryPlan·RelOp 키를 담는다. XML 경고와 표현식의 존재는 파일에서 확인할 수 있다. 실행 성능 영향과 원인을 판정하려면 별도의 수집·검증이 필요하다. `isPerformanceMeasured`는 이 진단의 성능 영향에 대해 false다. [실제·예상 계획](https://learn.microsoft.com/en-us/sql/relational-databases/performance/display-and-save-execution-plans) · [실제 계획 분석](https://learn.microsoft.com/en-us/sql/relational-databases/performance/analyze-an-actual-execution-plan)

## PLAN001 암시적 형변환

| 근거 | 인식 범위 | 표시 |
| --- | --- | --- |
| XML 경고 | QueryPlan 또는 RelOp의 Showplan `Warnings/PlanAffectingConvert` | 공식 `ConvertIssue`인 `Seek Plan`, `Cardinality Estimate`를 표시. 그 밖의 값은 일반화된 지원 범위 밖 상태 |
| 구조화된 표현식 | 지원 RelOp의 본문·OutputList에 있는 `ScalarOperator/Convert`의 `Implicit=true` 또는 `1` | 암시적 변환 표현식 기록. 같은 노드의 `ScalarString`은 별도로 집계하지 않음 |
| 제한된 호환 입력 | 자식 요소가 없는 `ScalarOperator`이며 `ScalarString`이 직접 `CONVERT_IMPLICIT(…)` 형태 | ScalarString 근거 상태. 공식 XSD의 완전한 ScalarType에는 구조화된 자식이 필요 |

문서 전체 텍스트, `StatementText`, `ParameterList`, `InternalInfo`, 다른 네임스페이스는 진단 근거에서 제외한다. 경고 하나마다 원래 범위를 유지한다. QueryPlan 경고를 RelOp에 배정하지 않는다. 부분 XML에서 Statement에 직접 붙은 `Warnings`도 소유 문장에만 연결한다. 두 근거가 따로 기록되면 각각 조사할 수 있다. 자료형·우선순위, NULL과 변환 오류 동작, Collation 및 Seek Predicate를 실제 스키마와 계획에서 대조한다.

## PLAN002 Spill

한 `Warnings` 컨테이너의 Spill 요소를 한 카드에 원문 순서로 기록한다. 반복 상세 항목은 각각 표시하고 수치를 합산하지 않는다. RelOp의 물리 연산 자체는 진단 근거에 포함하지 않는다. 카운터는 손실 없는 부호 없는 정수 문자열이다. 값이 빠졌거나 해석할 수 없으면 미기록, 0이 기록됐으면 0을 표시한다.

| XSD 요소 | 지원 필드 |
| --- | --- |
| `SpillToTempDb` | `SpillLevel`, `SpilledThreadCount` |
| `SortSpillDetails`, `HashSpillDetails` | `GrantedMemoryKb`, `UsedMemoryKb`, `WritesToTempDb`, `ReadsFromTempDb` |
| `ExchangeSpillDetails` | `WritesToTempDb` |
| `SpillOccurred` | 요소 존재 |

메모리 필드의 단위는 XSD 이름의 KB를 사용한다. tempdb 읽기·쓰기에는 XSD가 별도 단위를 명시하지 않아 XML 카운터로 표시한다. 런타임 정보가 없는 계획과 Spill 경고가 기록되지 않은 계획도 표시한다. Memory Grant, 사용량, 행 수, Sort·Hash·교환의 역할과 tempdb 부하를 함께 검토한다. [Microsoft Memory Grant 문제](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-memory-grant-issues) · [SQL Server 메모리 관리](https://learn.microsoft.com/en-us/sql/relational-databases/memory-management-architecture-guide)

## PLAN003 추정·실제 행 수 차이

Phase 5-A의 직렬 단일 작업자 기준, 실행당 평균·비율 및 `ReviewCardinality`를 재사용한다. 양수 추정값과 비교 가능한 런타임 근거가 있을 때 기존 10배 이상·0.1배 이하 경계를 적용한다. 실제 0행은 유효한 카운터다. 예상 0 또는 미기록, 작업자 범위·병렬 교환, 실행 횟수 0, Nested Loops의 내부 입력과 스칼라 하위 쿼리, 재바인드·되감기, 불명확한 반복 실행, 완료 전 스캔, 행 목표로 달라진 추정값 및 상충하는 실행 모드는 보류한다.

부분 XML에서 기존 상세 화면이 보여 주던 스캔 종료 미기록 비율은 호환을 위해 남겨 두었다. PLAN003은 공식 XSD의 필수 카운터인 `ActualEndOfScans`가 빠진 경우에도 보류한다. `EstimateRowsWithoutRowGoal`은 행 목표 판별과 기존 표시에서만 사용한다. 전후 연산자 실측 비교는 Phase 6 정책을 계속 적용한다. [Phase 5-A 런타임 정책](../phase5/execution-plan-tree-design.md) · [Phase 6 비교 기준](../phase6/execution-plan-comparison-design.md)

## 공식 XSD와 버전

공식 Microsoft 스키마의 `WarningsType`, `AffectingConvertWarningType`, `ConvertType`, `ScalarType`, `RunTimeInformationType` 및 `RelOpType`을 비교했다. 모든 버전의 공통 Showplan XML 네임스페이스를 확인한다. 버전 번호는 표시용이며 지원 필드의 실제 구조를 읽는다.

| 확인한 XSD | 이번 검증 범위 |
| --- | --- |
| SQL Server 2012 RTM | 변환 경고와 `SpillToTempDb.SpillLevel` |
| SQL Server 2016 RTM·SP1, 2017 RTM | 위 항목과 `SpilledThreadCount`, Sort·Hash 상세 |
| SQL Server 2019·2022 RTM | 위 항목과 `ExchangeSpillDetails`, `SpillOccurred`, `EstimateRowsWithoutRowGoal` |

2017 CU의 공개 계획에는 Exchange 상세가 기록된다. RTM XSD의 필드 목록은 CU 지원 여부의 단일 기준으로 사용하지 않았다. 공식 인덱스의 최신 XSD는 SQL Server 2022이며 SQL Server 2025 고유 XSD는 확보하지 못했다. 17.x 공개 표본은 2022 XSD와 인식 가능한 구조로만 검증한다. [공식 Showplan XSD 인덱스](https://schemas.microsoft.com/sqlserver/2004/07/showplan/) · [2022 XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2022/showplanxml.xsd)

## 탐색, 전후 비교와 SSMS

- 계획 진단은 SQL001~008의 위치 기반 정적 진단과 별도로 표시한다. 자동 정확 일치와 사용자 지정 문장 연결을 기존 방식으로 사용할 수 있다. 명시적 CAST와 Showplan 암시적 변환의 개별 관계에는 추가 근거가 필요하다.
- 진단은 문장·QueryPlan·연산자 키를 사용한다. 같은 NodeId를 가진 다른 문장이나 다른 계획은 독립적이다. 문장·QueryPlan 범위 경고는 문장 선택으로 이동한다. RelOp 범위는 그래프를 열어 선택 상태와 상세를 표시한다. 500노드 초과 계획은 목록을 열고 연산자가 있는 쪽을 펼친다. 그래프 노드에서 XML 경고와 PLAN 규칙 ID를 따로 읽을 수 있다.
- 전후 화면은 선택 문장의 건수와 각 파일의 관측 상태를 보여 준다. 비교 가능한 행 수 기록이 없는 경우 PLAN003 비교를 보류한다. 연산자 대응은 기존 구조 후보와 사용자 확인을 사용한다.
- SSMS 통합 분석에서 선택 QueryPlan의 진단 건수와 사용자가 확인한 STATISTICS IO/TIME을 각 출처의 범위와 단위로 표시한다. 연결 상태와 동일 실행 여부는 기존 사용자 확인 기능을 사용한다.

## 보고서, 스냅샷과 보안

Markdown·HTML은 같은 보고서 모델로 건수, 근거 유형, 문장 번호, 보류 사유, 검토 권고와 SSMS 연결 상태를 표시한다. JSON V1·V2에 선택적인 요약 필드를 추가했다. 현재 로더는 이 필드가 없는 이전 파일도 읽는다. 이전 앱에서 새 요약이 들어 있는 파일을 읽으려면 해당 앱의 엄격한 스키마 검증 때문에 업데이트가 필요하다. 저장 데이터는 앱 버전, 허용된 규칙·경고 유형·보류 코드와 건수, 기존 런타임 상태에 한정한다. 복원된 데이터는 이전 분석 스냅샷이다.

신규 진단은 Expression·ScalarString·StatementText·Predicate, 개체·인덱스명 및 파라미터 원문을 응답이나 다운로드로 전달하지 않는다. 기존 Missing Index 상세는 기존 API 계약을 따른다. DTD 및 외부 엔터티 거부, 10 MiB·중첩 깊이 128·노드와 속성 합계 150,000 한도와 로컬 입력 처리를 유지한다. 파일은 분석 중 메모리에만 둔다.

## 검증 자료

`diagnostics-2012.sqlplan`은 2012 XSD로, `diagnostics-2022.sqlplan`은 2019·2022 XSD로 검증했다. 후자에서 Exchange·SpillOccurred 사례를 제거한 변형은 2016 RTM·2016 SP1·2017 RTM XSD로 검증했다. 합성 표본은 경고 범위, 규칙별 반례, 누락·0·최대 정수, 반복된 NodeId, 계산 경계 및 민감정보 마커를 다룬다. 일부 불완전한 XML의 호환 반례는 인라인 테스트에 별도로 둔다.

Phase 6-C에서 확보한 공개 계획은 재배포 대신 로컬 검증에 사용한다. SQL Server가 생성한 공개 계획과 이번 합성 파일의 출처는 해당 검증 문서에서 확인할 수 있다. [Phase 6-C 공개 자료와 라이선스](../phase6/real-showplan-validation-report.md#공개-자료와-합성-자료)

공개 계획 10개는 2022 XSD로 다시 검증했다. 네임스페이스를 지정한 XPath로 경고와 각 RelOp의 구조화된 변환을 집계하고, 작업자 카운터·조상 구조·실행 횟수를 별도로 대조했다. 앱의 진단 건수가 모든 공개 파일에서 일치했다.

| 공개 표본 | PLAN001 경고 / 표현식 | PLAN002 경고 그룹 | PLAN003 |
| --- | ---: | ---: | ---: |
| Microsoft Compare1 Slow | 11 / 11 | 0 | 5 |
| Microsoft Compare1 Fast | 11 / 11 | 0 | 0 |
| excellent-parallel-spill | 0 / 0 | 3 | 0 |
| exec_stored_procedure_plan | 0 / 1 | 0 | 0 |
| 나머지 6개 | 0 / 0 | 0 | 0 |

Exchange 경고 세 그룹의 각 `SpillToTempDb`와 `ExchangeSpillDetails`를 확인했다. 공개 표본의 Sort·Hash Spill은 확인하지 못해 합성 파일로 검증했다. 공개 자료의 진단 비교는 각 파일의 기록 검증이다. 실제 업무 SQL의 성능 변화나 SQL Server 빌드 전체의 지원은 별도 검증이 필요하다.

## 빌드와 브라우저

Phase 9-C 기준선 511개와 빌드를 먼저 확인했다. 최종 통과는 xUnit 355개, Vitest 172개, Chrome E2E 22개, Windows 호스트 4개로 고유 553개다. 신규 42개는 xUnit 36개, Vitest 3개, Chrome 3개다. 백엔드 빌드는 경고 0개였으며 프런트엔드 빌드는 기존 대형 번들 경고와 함께 통과했다.

Chrome에서 경고·표현식 구분, 키보드로 문장과 연산자 이동, 다중 문장 및 중복 NodeId, 360px, 500노드와 501노드 대체 경로, 오래된 응답, 전후 비교, SSMS 통계, Markdown·HTML·JSON 원문 제외와 스냅샷 복원을 확인했다. 공개 파일 3개는 실제 로컬 API를 사용하는 Chrome 시나리오에 추가했다. 이 시나리오는 Phase 6-C 공개 자료의 로컬 경로를 `SQL_TUNING_E2E_PHASE9D_PUBLIC_DIR`에 지정해 실행할 수 있다. 변경된 Windows x64 로컬 호스트에서도 호스트 4개와 신규 사용자 흐름의 대표 시나리오를 확인했다.

## 성능 측정

Windows 11 빌드 26200, Ryzen 5 5600, .NET 10, Chrome에서 측정했다. 노드 수별로 경고 없음, 소수, 다수 변형을 생성했다. 다수 변형은 모든 노드에 변환 경고와 표현식, Spill 기록과 런타임을 포함했다. 합성 성능 표본 9개는 2022 XSD로 검증했다.

시간 단위는 ms다. 백엔드 전체는 동일 프로세스에서 Phase 9-C·9-D Debug 빌드를 비교했고, 작업별 20회 워밍업 후 20회 평균을 9번 측정한 중앙값이다. 규칙별 측정은 준비한 XML 요소·연산자에서 규칙 호출과 진단 생성을 각각 실행했다. 이 값에는 측정 도구의 리플렉션 호출이 포함되며 전체 시간과 합산하지 않는다. Chrome은 두 버전의 Windows 로컬 호스트에서 파일 선택~API~완료 표시 후 두 프레임으로, 360px에서 1회 워밍업 후 3회 중앙값이다.

| 노드·경고 밀도 | 전체 9-C → 9-D | PLAN001 | PLAN002 | PLAN003 | Chrome 9-C → 9-D |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 · 없음 | 0.1957 → 0.1957 | 0.0000 | 0.0000 | 0.0004 | 49.6 → 49.7 |
| 10 · 소수 | 0.2178 → 0.2138 | 0.0011 | 0.0015 | 0.0007 | 49.9 → 49.8 |
| 10 · 다수 | 0.3457 → 0.3599 | 0.0092 | 0.0143 | 0.0028 | 49.6 → 66.5 |
| 100 · 없음 | 1.7867 → 1.8728 | 0.0001 | 0.0000 | 0.0046 | 66.4 → 82.9 |
| 100 · 소수 | 2.0470 → 2.2627 | 0.0023 | 0.0037 | 0.0050 | 83.3 → 83.6 |
| 100 · 다수 | 1.1588 → 1.3051 | 0.0623 | 0.0954 | 0.0230 | 82.7 → 99.9 |
| 500 · 없음 | 2.7374 → 2.8237 | 0.0001 | 0.0000 | 0.0203 | 99.9 → 99.7 |
| 500 · 소수 | 2.8007 → 2.8709 | 0.0056 | 0.0081 | 0.0221 | 116.6 → 99.8 |
| 500 · 다수 | 4.6632 → 5.4262 | 0.2762 | 0.3933 | 0.1089 | 133.1 → 183.2 |

500노드 다수 변형은 2,000건을 생성했다. 파싱·분석은 0.7630ms(16.4%), Chrome 표시는 50.1ms 증가했다. 전체 Chrome 회귀에서 500노드 그래프 이동·강조는 두 프레임까지 198.0ms였다. 일반 카드의 키보드 선택부터 그래프 선택까지 29.0ms, 보고서 미리보기까지 68.8ms였다. 이 세 값은 회귀 시나리오의 개별 관측이다.

## 변경 파일

- 파서와 모델은 `ShowplanParser.cs`, `PlanAnalysis.cs`, `PlanDiagnostics.cs`다.
- API 계약과 UI는 `executionPlanApi.ts`, `planDiagnostics.ts`, `PlanDiagnosticsPanel.tsx`, `ExecutionPlanPanel.tsx`, `ExecutionPlanTree.tsx`, `ExecutionPlanGraph.tsx`, `PlanComparisonPanel.tsx`, `styles.css`다.
- 저장·보고서·SSMS는 `analysisSnapshot.ts`, `localProject.ts`, `reportSources.ts`, `snapshotReport.ts`, `planStatistics.ts`, `planStatisticsReport.ts`다.
- 테스트와 Fixture는 `PlanDiagnosticTests.cs`, `planDiagnostics.test.ts`, `workflow.mjs`, `plan-diagnostics-workflow.mjs`, `diagnostics-2012.sqlplan`, `diagnostics-2022.sqlplan`이다.
- 문서와 Git 제외 규칙은 `README.md`, 이 설계 문서, `.gitignore`다. 제외 규칙에는 신규 합성 파일 두 개만 허용했다.

## Phase 9-E 인계

권한이 있는 환경에서 비식별 업무 SQL, 실제 전후 계획과 SSMS 지정 회차를 준비한다. SQL Server Build·호환성·데이터·파라미터·수집 설정을 기록하고 실제 계획에서 Seek Predicate와 자료형, Spill 상세 및 작업자 카운터를 각각 대조한다. 공개 표본이 드문 Sort·Hash Spill, 같은 데이터에서 경고가 사라지는 전후 사례, 행 목표·병렬 실행의 오탐을 우선 검증한다. 후속 분석 후보는 메모리 Grant 경고와 통계 경고이며 공식 XSD와 실제 자료로 의미를 확인한 뒤 범위를 결정한다.
