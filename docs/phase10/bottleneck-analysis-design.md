# Phase 10-C 실행계획 병목 후보 분석

병목 후보 화면은 저장된 Showplan의 기록을 근거별로 탐색하는 도구다. 실제 병목 원인과 변경 효과는 같은 실행 조건의 반복 측정과 결과 검증이 필요하다. Phase 10-B 기준점은 `206fdac57ba479aeaca2ddd18ac1bdd29da090d4`다. 기준선에서 xUnit 461개, Vitest 199개, Chrome 33개, Windows 로컬 호스트 4개, 합계 697개를 다시 확인했다.

## 입력과 분석 범위

- ASP.NET Core의 기존 Showplan 파서가 이미 읽는 `QueryPlan`, `RelOp`, `RunTimeCountersPerThread`에 필요한 몇 개의 숫자·상태를 추가했다. 파일 분석·비교 API는 그대로 사용한다. 프런트엔드의 순수 함수가 기존 PLAN001~006과 작업자 기록을 인덱싱해 후보와 순위를 계산한다. 지표를 바꿀 때 XML을 다시 읽거나 API를 호출하는 과정이 없다.
- Batch, Statement, QueryPlan 순서와 세션 키를 사용한다. NodeId는 화면의 참고 번호다. Statement 전체의 경고와 QueryPlan 전체의 Memory Grant·통계 기록은 해당 범위에 각각 한 번 배치한다. 개별 RelOp에 귀속하는 근거는 해당 연산자의 scoped key를 확인한다. 같은 NodeId를 가진 다른 문장이나 계획에 복제되지 않는다.
- PLAN001의 명시적 XML 경고와 암시적 변환 표현식, PLAN002 Spill, PLAN003의 비교 가능한 진단, PLAN004 Memory Grant, PLAN005 Lookup, PLAN006 사용 통계와 통계 경고를 기존 탐지 결과에서 가져온다. 같은 진단 식별자는 한 번만 연결한다. PLAN003이 보류한 근거의 기존 보류 이유를 유지한다. 관련 근거가 함께 발견돼도 서로의 원인으로 간주할 수 없다. 병목의 명시적 경고 건수는 PLAN 진단에 연결된 XML 경고를 센다. 기타 XML 경고는 기존 문장 화면에서 확인할 수 있다.

## CPU·경과시간과 실행 완료

`RelOp/RunTimeInformation/RunTimeCountersPerThread`의 `ActualCPUms`와 `ActualElapsedms`는 ms 단위다. `ActualExecutionMode`는 작업자에서 읽고, 시간 의미를 지정하는 `ExclusiveProfileTimeActive`는 QueryPlan에서 읽는다. 공식 2022 XSD가 설명하는 `true`는 해당 관계형 연산자 자체의 시간이다. 명시적 `false`와 실제 Row 모드가 함께 기록된 경우에만 하위 작업을 포함하는 기록값의 순서를 제공한다. `false`와 Batch, 속성 미기록, 실제 실행 모드 미확인은 의미를 보류한다. 파일 버전이나 실행 모드 하나로 누락된 속성을 보완할 수 없다. 동일 지표의 순위에 Row/Batch 또는 시간 의미가 섞이면 그 지표 순위를 보류한다. CPU와 경과시간은 독립 항목이다. [공식 Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/) · [SQL Server 2022 시간 기록 실험](https://www.sql.kiwi/2022/07/consistent-plan-timings-2022/)

실행 완료 근거는 PLAN004와 공유한다. QueryPlan의 `QueryTimeStats/@ElapsedTime` 기록, 단일 루트, 하나 이상의 양수 실행, 활성 루트 작업자의 각 `ActualEndOfScans >= ActualExecutions`가 필요하다. MVP에서 순위를 제공하려면 개별 RelOp에도 `Parallel=false`, 단일 `Thread=0`, BrickId 부재, 교환 연산자 제외, 유효한 실행 횟수와 스캔 종료 근거가 필요하다. 명시적 QueryPlan 병렬도 또는 유효 병렬도가 1로 확인되지 않으면 보류한다. 실제 계획이라도 짧게 종료된 브랜치, 전진 중인 캡처, 일부 실행 모드나 카운터의 미기록은 이 기준에서 빠질 수 있다. 작업자 기록은 그대로 확인할 수 있다. [실제 실행계획](https://learn.microsoft.com/en-us/sql/relational-databases/performance/display-an-actual-execution-plan) · [Showplan 연산자와 스캔 종료](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference)

부모·자식 시간의 합산이나 차감과 여러 작업자의 경과시간 합산을 사용하지 않는다. `QueryTimeStats/@CpuTime`과 `@ElapsedTime`은 선택 계획의 독립 기록이다. CPU가 경과시간보다 커도 원본을 표시한다. 표준·경량 프로파일링 및 버전에 따라 수집 필드가 달라진다. DMV의 실시간 카운터는 XML 속성 계약과 따로 검토한다. [Query Profiling Infrastructure](https://learn.microsoft.com/en-us/sql/relational-databases/performance/query-profiling-infrastructure) · [sys.dm_exec_query_profiles](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-exec-query-profiles-transact-sql?view=azuresqldb-current)

## 읽기, 행 수와 반복 실행

- `ActualLogicalReads`, `ActualPhysicalReads`, `ActualReadAheads`를 별도 페이지 카운터로 표시한다. 병렬, 분산, 일부 작업자 누락이나 다중 기록은 작업자 단위 참고값으로 남긴다. LOB, 페이지 서버, 세그먼트와 가속기 관련 카운터는 MVP 순위 범위에서 제외했다. RelOp 읽기와 SSMS의 테이블 단위 IO는 합산할 근거가 없다.
- Table Scan, Clustered Index Scan/Seek, Index Scan/Seek, Key/RID Lookup에서 동일 작업자에 유효한 두 행 수가 있고 실행 범위가 확인되면 `ActualRowsRead − ActualRows`와 `ActualRows / ActualRowsRead × 100`을 계산한다. 비율은 소수 둘째 자리까지 반올림해 표시한다. 읽은 행 0, 반환이 읽은 행보다 많음, 누락과 범위 불일치는 원본 기록을 두고 계산을 보류한다.
- `ActualExecutions`는 실제 실행 기록이다. `ActualRebinds`, `ActualRewinds`, `ActualEndOfScans`는 각각 별도 기록이다. 실행 횟수 0은 완료가 확인된 계획에서 실행 횟수 순위에 표시할 수 있다. 양수이며 동일 범위인 경우에만 실행당 반환 행과 논리적 읽기 평균을 제공한다. Lookup에는 기존 PLAN005 평균과 Nested Loops 직접 상위 관계를 재사용한다. 다른 연산자의 평균은 소수 6자리로 계산한다. 누적 카운터를 실행 횟수로 재곱셈하지 않는다.
- XSD의 `unsignedLong`은 API에서 정규화한 십진 문자열로 전달한다. 프런트엔드는 정수의 값, 순위, 차이와 비율을 BigInt로 계산한다. 유효 범위 밖 값과 누락은 보류하고 실제 0은 유지한다. 기존 PLAN003 비교의 실행당 절대 행 차이에는 부동소수점의 정확한 정수 범위를 벗어나는 카운터를 포함하지 않는다.
- `EstimateCPU`, `EstimateIO`, `EstimatedTotalSubtreeCost`, `StatementSubTreeCost`는 옵티마이저 추정 비용으로 표시한다. 추정 순위는 선택한 계획의 하위 트리 비용 원본 값 기준이다. 하위 트리를 공유하는 비용을 합산하거나 실제 CPU ms와 비교하는 계산은 없다. SSMS의 비용 백분율을 재현하는 기능은 포함되지 않는다. [SET SHOWPLAN_ALL](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-showplan-all-transact-sql)

## 후보와 검토 순서

CPU, 경과시간, 세 종류 읽기량, 실행 횟수, 행 수 차이, 비교 가능한 추정 행 수 차이, 추정 비용을 각자 내림차순으로 정렬한다. 동점은 동일 순위와 XML 순서를 유지한다. 다음 순위는 앞선 동일 순위 개수만큼 건너뛴다. 화면에는 지표별 비교 가능·보류 건수와 사유가 나온다. 한 연산자만 비교 가능하면 상대 순위의 범위가 제한된다는 안내가 나온다.

1. **A · 명시적 경고 확인**은 SQL Server의 XML에 기록된 PLAN 경고다.
2. **B · 런타임 수치 검토**는 양수 런타임 지표 중 하나 이상이 5위 이내인 경우다. 동점을 포함한다.
3. **C · 추정 및 구조 검토**는 PLAN 정보성 근거 또는 양수 추정 비용 상위 5위 이내인 경우다.
4. **D · 판단 보류**는 기록된 작업자 카운터가 있지만 우선 그룹에 해당하지 않고 필요한 값이나 비교 기준이 빠진 경우다.

연산자별 후보는 한 건이며 여러 PLAN 근거와 지표가 연결될 수 있다. 완전한 수치 중 하위에 있는 연산자는 지표 전체 목록에서 확인할 수 있다. 후보 집계와 기록별 순위는 목적이 다르다. 단위를 섞은 성능 점수는 없다. Lookup은 조회 컬럼·선택도·기존 인덱스·쓰기 비용, Scan/Seek는 Predicate·읽은 행·자료형·인덱스, Sort/Hash는 행 수·메모리·Spill, Nested Loops는 입력 및 반복 횟수를 검토한다. 각 가이드에는 검증 방법과 변경 시 결과 의미를 확인하는 절차가 포함된다.

## 화면과 연계

- 실행계획 파일 분석에서 문장·QueryPlan을 선택하고 **병목 후보 분석**을 펼친다. 순위는 10개씩, 후보는 30개씩 관리한다. 열린 후보에만 상세를 렌더링하며 작업자 상세는 20개씩 표시한다. 순위와 후보에서 연산자로 이동하면 기존 그래프에서 선택과 상세를 확인할 수 있다. 500노드 초과에서는 기존 목록과 선택된 상세를 연다. 계획·문장 후보는 범위만 선택한다.
- 전후 계획은 각 범위의 후보를 먼저 보여 준다. 선택한 두 연산자에 사용자 확인 대응이 있고 두 기록이 기존 런타임 비교 조건에도 맞을 때 수치 차이를 표시한다. 현재 비교의 실행 횟수는 양쪽 각각 1회, 동일 물리·논리·실행 모드가 필요한 기존 정책을 따른다. 시간 기준도 일치해야 한다. 전후 순위와 절대 변화는 따로 읽는다. 후속 파일에 같은 근거가 없을 때는 미기록 상태로 표시한다.
- SSMS 통합 분석은 사용자 확인 관계, 선택한 QueryPlan의 후보·경고와 선택 RelOp 읽기 기록, SSMS의 별도 중앙값·표본 수를 보여 준다. 기존 SSMS 비교 보류 조건을 적용한다. 같은 실행에서 수집했다는 확인은 RelOp와 전체 성능 간의 인과성을 입증하지 않는다.
- 현재 SQL 세션에서 자동 확인 또는 사용자가 연결한 Statement의 SQL001~011 진단 건수를 문장 범위에서 확인한다. SQL 편집, 재분석, 파일 또는 프로젝트 교체는 기존 연결 무효화와 요청 중단을 따른다.

## 보고서·JSON과 데이터 보호

Markdown과 HTML은 공통 모델에서 전체 범위 후보·그룹·비교 건수를 계산한다. 상세는 처음 5개 범위에서 지표별 상위 5개와 주요 후보 5개를 표시한다. 전후 선택 범위, 사용자 대응 수치와 SSMS 출처를 함께 기록할 수 있다. 화면의 지표·페이지는 집계에 영향을 주지 않는다.

JSON V1/V2와 128 KiB 제한을 유지한다. 선택한 분석 요약에는 정책 버전 1, 그룹별 후보 건수와 지표별 비교 가능·보류 건수만 추가할 수 있다. 기존 요약을 읽을 수 있고 복원된 결과에는 이전 스냅샷 표기가 붙는다. 선택 세션 키, 원본 SQL/XML, 파일명, 개체명, 파라미터 리터럴과 SSMS 원문은 병목 스냅샷에 포함하지 않는다. 구버전 앱의 엄격한 필드 검증에서는 새 선택 필드가 있는 프로젝트를 열 수 없을 수 있다.

기존 DTD와 외부 엔터티, 요청 크기, XML 깊이·노드 제한과 로컬 호스트 요청 출처 정책을 사용한다. 파서가 읽은 숫자와 고정 상태·가이드만 병목 근거에 전달한다. SQL 실행, DB 연결, 외부 AI 요청, 통계 갱신, 인덱스 생성 및 자동 SQL 재작성은 이 흐름에 없다.

## 독립 검증

- Microsoft와 PerformanceStudio의 공개 Showplan 10개, 이전 합성 4개와 신규 합성 1개를 공식 SQL Server 2012 또는 2022 XSD로 확인했다. `scripts/verify-advanced-plan-golden.ps1`은 namespace-aware XPath로 시간 플래그, CPU·경과, 추정 비용, 작업자와 읽기·행·실행 카운터를 독립 추출한다. 해석은 공식 2012, 2016, 2016 SP1, 2017, 2019, 2022 XSD의 선택 속성과 기록 차이를 참고한다. 2022의 명시적 시간 속성이 없는 수집 형식은 값이 존재해도 시간 순위가 보류될 수 있다.
- 합성 Fixture에서 CPU `49, 49, 0`의 순위 `1, 1, 3`, 1,000,000행 읽기에서 1,000행을 반환했을 때 차이 999,000행 및 0.1%, 논리적 읽기 최대 UInt64, 범위가 다른 NodeId, 부모·자식·Memory Grant 귀속을 별도 정답으로 사용했다. 대규모 실측 환경의 실제 병목에는 독립적인 정답이 없다.
- Chrome은 로컬 Windows 패키지의 ASP.NET API를 실제 호출한다. 순위 전환, 키보드 그래프 이동, 사용자 연산자 대응, SSMS의 상충 기록, 전체 보고서·JSON, 과거 스냅샷, 360px, 501노드 목록 전환, 지연 응답 무효화와 합성 민감 표식의 비노출을 검증한다. 패키지 테스트는 Node 24로 실행했다. Node 20에서 정적 파일 제외용 테스트 복사 결과에 `wwwroot`가 포함돼 기동 테스트가 타임아웃한 사례를 확인했다.

## 성능과 재현

`frontend`에서 `SQL_TUNING_E2E_WINDOWS_EXE`를 로컬 Release 패키지로 지정해 실행한다. 아래 스크립트의 출력 경로는 Git에서 제외된 로컬 경로를 사용한다.

```powershell
npm run test:e2e
npm run test:windows-package
node e2e/measure-bottleneck-performance.mjs $output
node e2e/measure-finding-performance.mjs $regression $baseline
```

브라우저 수치는 Playwright 입력과 DOM 조건, 이후 두 프레임까지 포함한다. 병목 계산 벤치마크는 이미 파싱된 API 응답을 사용하고, CPU 프로파일 표본을 후보 구성과 지표 정렬로 나눈다. API 시간은 별도 루프백 왕복과 JSON 디코딩을 포함한다. 기준선 비교는 같은 합성 SQL과 각 API의 SQL 응답 해시를 사용한다. Chrome 158.0.8127.88 headless와 Node 24.22.3을 사용했다. 360×850에서 측정한 최초 병목 후보 화면은 10노드 67.6ms, 100노드 예상 계획 65.9ms, 500노드 83.4ms, 501노드 일부 카운터 계획 82.6ms였다. 500노드에서는 지표 전환 66.0ms, 후보 페이지 이동 82.9ms, 열린 그래프의 선택 변경 66.6ms였다. 기존 그래프의 최초 배치와 렌더링을 포함한 이동은 299.8ms로 100ms 목표를 넘었다. 501노드 목록 이동은 99.0ms, 보고서 미리보기 116.6ms, JSON 다운로드까지 156.7ms였다.

| 합성 구성 | 기존 PLAN 진단 | 후보 | API 왕복·디코딩 중앙값 | 후보 구성·순위 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| 10노드, 전체 기록 | 12 | 11 | 2.40ms | 0.062ms |
| 100노드, 5개 문장 | 110 | 105 | 9.64ms | 0.423ms |
| 500노드, 전체 기록 | 502 | 501 | 30.63ms | 2.269ms |
| 500노드, 10개 문장 | 520 | 510 | 42.36ms | 2.300ms |
| 501노드, 일부 기록 | 503 | 502 | 22.02ms | 1.386ms |
| 500노드, 예상 계획 | 520 | 510 | 12.15ms | 1.061ms |

500노드 단일 계획에서 CPU 표본 기준으로 연산자 근거 구성에 약 1.10ms, 지표 정렬 및 순위 작성에 약 0.54ms가 집계됐다. 이는 500회 프로파일 표본의 평균 추정치다. 순수 파싱의 다른 측정에서는 동일한 500노드 단일 계획 기준으로 10-B 11.96ms, 10-C 11.72ms였다. 10/100/501노드는 각각 0.44→0.45ms, 3.33→4.29ms, 6.93→4.61ms였다. 파서 측정은 같은 Release 빌드 설정의 각 버전을 별도 PowerShell 프로세스에서 10회 워밍업 후 101회 실행한 중앙값이다.

### 기존 기능과 동일 입력 비교

다음 값은 같은 Chrome 158의 360×850 화면에서 양쪽 패키지에 동일 입력을 넣어 얻었다. 기존 SQL 성능 스크립트는 2회 워밍업 후 5회 중앙값을 사용했다. 196,000자와 1,088개 SQL 결과를 포함해 각 입력의 응답 SHA-256과 규칙별 건수가 같았다. 520개 PLAN은 별도의 독립 Chrome 시나리오에서 1회 워밍업 후 3회 중앙값이며, 보고서 미리보기는 시나리오당 한 번 쟀다.

| 지표 | Phase 10-B | Phase 10-C |
| --- | ---: | ---: |
| SQL 1,088개 최초 표시 | 160.03ms | 167.03ms |
| 대형 SQL Monaco 강조 | 45.07ms | 44.99ms |
| 대형 SQL 보고서 미리보기 | 64.01ms | 79.40ms |
| PLAN 2,000개 최초 표시 | 237.75ms | 269.42ms |
| 500노드·PLAN 520개 최초 표시 | 182.10ms | 166.70ms |
| 500노드·PLAN 520개 보고서 미리보기 | 116.62ms | 183.11ms |

기존 시나리오는 동일한 진단 출력량과 30개 PLAN 페이지를 유지했다. 위 첫 비교의 PLAN 2,000개 표시와 보고서 미리보기 시간은 증가했다. 520개 보고서는 후보 집계와 순위 자료를 추가했다. PLAN 2,000개는 재시작 순서를 C→B→B→C로 교차한 별도 실험에서도 단계별 3회 워밍업 후 10회씩 측정했다. 양쪽 각 20회 중앙값은 289.23→282.18ms, 응답 완료 이후 표시 구간은 175.40→179.00ms였다. 응답에는 새 API 필드로 26,000바이트가 추가됐다. 첫 비교의 최초 표시 증가 폭은 교차 실험에서 재현되지 않았다.

## 최종 회귀

`dotnet build`와 `dotnet test`, `npm run build`와 `npm run test`, Chrome E2E와 Windows 로컬 호스트를 실행했다. xUnit 477개, Vitest 215개, Chrome 38개, Windows 호스트 4개로 고유 734개가 모두 통과했다. 신규는 각각 16개, 16개, 5개와 0개다. 최종 실행의 실패·취소·건너뜀은 0개다. Vite는 기존과 같이 번들 크기 경고를 표시했다.

## 변경 파일

- **Git 및 문서** · `.gitignore`, `README.md`, `docs/phase10/bottleneck-analysis-design.md`
- **파서·계약** · `backend/SqlTuningLab.Core/ExecutionPlans/{PlanAnalysis,ShowplanParser,AdvancedPlanDiagnostics}.cs`, `frontend/src/api/executionPlanApi.ts`
- **후보 엔진·화면** · `frontend/src/{bottleneckAnalysis,bottleneckComparison}.ts`, `frontend/src/App.tsx`, `frontend/src/styles.css`, `frontend/src/components/{BottleneckPanel,BottleneckComparisonDetails,ExecutionPlanPanel,PlanComparisonPanel}.tsx`
- **보고·저장·SSMS** · `frontend/src/components/{LocalProjectControls,TuningReportPanel}.tsx`, `frontend/src/project/{analysisSnapshot,localProject}.ts`, `frontend/src/report/{bottleneckReport,reportSources,snapshotReport,planStatisticsReport}.ts`, `frontend/src/statistics/planStatistics.ts`
- **검증** · `backend/SqlTuningLab.Tests/BottleneckPlanMetadataTests.cs`, `backend/SqlTuningLab.Tests/Fixtures/Showplan/bottleneck-2022.sqlplan`, `frontend/src/bottleneckAnalysis.test.ts`, `frontend/e2e/{workflow,bottleneck-workflow,measure-bottleneck-performance}.mjs`, `scripts/verify-advanced-plan-golden.ps1`

## Phase 11-A 인계

Lookup의 반복 접근, 조회 컬럼, Scan/Seek의 읽기량과 반환 행, Predicate·Seek Predicate와 Missing Index 기록을 같은 Statement/QueryPlan 범위에서 인덱스 검토의 입력으로 사용할 수 있다. 운영 인덱스 정의, 키 순서, 포함 컬럼, 쓰기량, 데이터 분포, 조건 선택도, 통계, 인덱스 활용 및 전체 워크로드는 별도로 확인해야 한다. 샘플과 계획만으로 인덱스 생성 DDL이나 실제 효과를 결정할 수 없다. 검증에는 같은 파라미터와 대표 워크로드에서 변경 전후 결과 동등성, 반복 측정, 실행계획 및 읽기량 확인이 필요하다.
