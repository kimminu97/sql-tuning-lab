# Phase 13-B-4 실행계획·병목 정확성 검증

2026-12-08, Windows 로컬 작업 트리에서 실행했다. Phase 13-B-3의 13개 파일과 기준선 xUnit 912개를 확인한 뒤 `974d128`을 로컬 `main`에 fast-forward로 통합했다. Phase 13-B-4 변경은 `codex/phase-13-b-4` 작업 트리에 미커밋으로 남겼다. 이번 단계의 검증은 Showplan과 로컬 API를 사용한다.

## 분석 계약과 표본

파서는 Statement·QueryPlan·RelOp와 작업자별 카운터를 구분한다. PLAN001~006, 병목의 지표별 검토 순위, 구조적 전후 대응, 사용자가 확인한 SSMS 실측 연결을 대조했다. 예상 비용, XML에 직접 기록된 값, 파생 계산 및 사용자 확인 관측은 각각 기록한다. [기존 Showplan 검증](../phase9/validation-results.md) · [PLAN001~003](../phase9/showplan-diagnostics-design.md) · [PLAN004~006](../phase10/memory-lookup-statistics-diagnostics-design.md) · [병목 정책](../phase10/bottleneck-analysis-design.md) · [종합 분석](integrated-tuning-analysis-design.md)

기존 독립 XPath 검사에서 공개 10개와 기존 합성 6개를 재검증했다. 기존 공개 자료는 15 Statement, 13 QueryPlan, 108 RelOp, 133 Worker 기록이다. 새 공개 자료 7개, 2022 XSD 유효 합성 계획 1개, 별도 최소 XML·자료형·정밀도 반례를 추가했다. 신규 공개 7개는 7 Statement·7 QueryPlan·65 RelOp·345 Worker이며, 신규 합성 파일은 2 Batch·2 Statement·2 QueryPlan·4 RelOp·4 Worker와 Missing Index 그룹 1개를 갖는다. 합성 파일과 공개 원본의 계수를 따로 유지한다. [기존 출처·해시](../phase6/real-showplan-validation-report.md) · [합성 계획](../../backend/SqlTuningLab.Tests/Fixtures/Showplan/final-scope-2022.sqlplan) · [독립 XPath 도구](../../scripts/verify-final-plan-golden.ps1)

### 신규 공개 Showplan 원본

수집일은 2026-12-08이다. PerformanceStudio의 고정 커밋 `5b504ea2d9d6ec5fe0327acb5983b0f825788e28`에서 MIT 라이선스와 함께 원본 바이트를 확보했다. 파일은 수정하지 않았고 Git에서 제외된 로컬 폴더에 보관했다. Build는 XML의 값으로 SQL Server 2022 계열을 확인하며, 실행 서버의 수집 환경은 확인하지 않았다. [원본 디렉터리](https://github.com/erikdarlingdata/PerformanceStudio/tree/5b504ea2d9d6ec5fe0327acb5983b0f825788e28/tests/PlanViewer.Core.Tests/Plans) · [라이선스](https://raw.githubusercontent.com/erikdarlingdata/PerformanceStudio/5b504ea2d9d6ec5fe0327acb5983b0f825788e28/LICENSE)

| 원본 파일 | Build | 2022 XSD | RelOp / Worker | SHA-256 |
| --- | --- | --- | ---: | --- |
| `exchange_spill_plan.sqlplan` | 16.0.4210.1 | 통과 | 3 / 5 | `0cbbf82282151db1d9e066ca65093e74ceca20600885b05178ea3b29e37d11af` |
| `memory_grant_wait_plan.sqlplan` | 16.0.4210.1 | 통과 | 14 / 109 | `b8bc1f75986eb4d3465237562d909612d25249069286bfded06f215d79f53e4e` |
| `parallel_row_over_batch_plan.sqlplan` | 16.0.4003.1 | 불일치 | 5 / 15 | `7216cd6f45a9c28581d9df9abf3f95309b0365638aed3a819b14aff15aa2f2cd` |
| `rid_lookup_plan.sqlplan` | 16.0.4210.1 | 불일치 | 3 / 0 | `52478ad77363871fb19e261a0e5312c2be11e6f8d31efe14d0458c79c5cbd231` |
| `serially-parallel.sqlplan` | 16.0.4222.2 | 통과 | 15 / 97 | `2e711d526b071a5e405425d7ac1a59ab336003cced9b1eae41660740e67bd4b7` |
| `spill_plan.sqlplan` | 16.0.4210.1 | 통과 | 14 / 109 | `03c3f946d778a15a3db6d966b6b27fb014df8a5506934b7b1b68df9a105d78c2` |
| `udf_plan.sqlplan` | 16.0.4222.2 | 통과 | 11 / 10 | `9a703100c2ae6ae9320ec1f2b7c347fe6db24b5b3e34cc6e07df41e8ac76ebaf` |

불일치 두 원본은 XML 문법은 유효했다. Row/Batch 표본은 필수 `ActualEndOfScans`가 빠져 있고, RID Lookup 표본의 `Prefix`에 필수 `RangeExpressions`가 없다. 일치하는 필드의 파싱은 XPath로 확인했으며 XSD 유효 표본 집계에는 포함하지 않았다. 의도적으로 만든 오류 표본은 누락 Worker, 잘못된 카운터·기록 등이며 개발용 공개 원본과 따로 분류했다. 신규 공개 파일은 Row/Batch, Exchange·Sort Spill, 병렬 기록, 조회 구조의 범위를 넓혔다. 신규 공개 파일에서 명시적인 Memory Grant 경고와 통계 누락 경고는 확인되지 않아 합성 사례로 대조했다.

### 공식 스키마와 런타임 정의

Microsoft 공개 목록은 SQL Server 2022 RTM까지 확인했다. 공식 구문 파일은 저장소 도구 디렉터리의 2012·2016·2016 SP1·2017·2019·2022 복사본을 대조했고, 기존 및 신규 표본 검증에는 2012와 2022 XSD를 사용했다. 2025 전용 XSD는 공개 목록과 공식 경로 검색에서 확보하지 못했다. 소스에 없는 필드나 상위 버전 호환성은 별도 확인이 필요하다. 제품 파서는 XSD를 내려받거나 외부 스키마를 해석하지 않는다. [공식 Showplan 스키마](https://schemas.microsoft.com/sqlserver/2004/07/showplan/) · [연산자 정의](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference)

`SET SHOWPLAN_XML`은 추정 계획을, `SET STATISTICS XML`은 실행이 수반된 런타임 근거를 설명한다. 이 프로젝트에서는 유효한 QueryTimeStats 또는 작업자 기록 존재로 런타임 정보 포함을 표시한다. 카운터가 없어도 빌드·파일명으로 실행 형태를 추정하지 않는다. 기록된 RelOp에서 실제 0행과 미기록은 각각 표시하고, 실행 횟수 0은 별도 상태다. DMV의 유사 필드 이름으로 Showplan 단위나 집계 기준을 추론하지 않는다. [STATISTICS XML](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-statistics-xml-transact-sql) · [SHOWPLAN_XML](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-showplan-xml-transact-sql) · [실행 프로파일 DMV](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-exec-query-profiles-transact-sql)

## 계층·카운터·수치 검증

- XML Batch·Statement, 조건·함수·프로시저 문맥의 Statement, 커서 작업의 두 QueryPlan을 각각 대조했다. QueryPlan마다 독립적인 RelOp 키가 있으며 동일 NodeId는 그 키와 함께 귀속된다. 원시 XML 경고에도 소속 QueryPlan과 RelOp 키를 붙이고 목록은 선택 계획 및 Statement 수준만 표시한다. 진단 및 파일 전체 집계는 각자의 기존 범위를 보존한다.
- UTF-8 및 BOM이 있는 UTF-16 표본으로 같은 결과를 대조했다. 기존 회귀에 Namespace·인코딩 불일치, 외부 네임스페이스와 비지원 요소, 문자열 공백, 비교용 텍스트가 포함된다. 부분 문서에서 인식한 경로를 유지하고 XML 선언·문법 오류는 거부한다.
- Worker 행은 XML 순서대로 보존한다. 동일 `(BrickId, Thread)`가 반복되거나 여러 행의 Worker 식별 근거가 불완전하면 합계를 보류한다. 서로 다른 Brick의 같은 Thread 번호는 개별 기록이다. 합계는 카운터마다 모든 대상 기록을 확인하며 누락·잘못된 값에 0을 대입하지 않는다. Thread 0, 비연속 Thread, 기록된 Worker 수와 DOP는 서로 다른 정보다.
- 실제 행·실행 횟수·읽은 행·스캔 종료의 합계는 Worker 누적 기록이다. CPU·경과시간·읽기 종류·실제 스캔·재바인드·되감기는 개별로 유지한다. Row/Batch가 섞이거나 병렬·교환인 경우 비교 조건이 부족한 항목은 보류한다. 경과시간을 Worker끼리 더해 쿼리 전체 시간으로 표현하지 않는다.
- 2³¹, 2³², 2⁵³−1, 2⁵³, 2⁵³+1, UInt64 상한, 그 범위를 넘는 원본 속성을 검사했다. 유효 Worker 합계가 UInt64를 넘는 경우 십진 문자열을 정확히 보존한다. 예를 들어 서로 다른 두 Worker의 합 `18446744073709551616`을 표시한다. 단일 속성의 초과, 음수, 소수, NaN, INF는 미기록으로 남긴다. JavaScript의 단일 Counter 순위 및 정수 차이는 BigInt를 사용한다.

## PLAN001~006 독립 판정

다음 표는 새 합성 스코프 Fixture 및 명시한 PLAN003 임계값·루트 진행 사례의 판정 단위다. 보류는 양성·음성 판정 분모와 구분하며, PLAN004의 원문 기록 탐지와 해당 기록으로 비율을 계산할 수 있는지는 독립 판정이다. 기존 및 공개 XPath의 구조·Worker 필드 대조를 이 표의 분모에 합산하지 않았다.

| 규칙 / 단위 | 표본 | TP | FP | FN | TN | 올바른 보류 | 잘못된 보류 | 단위·귀속 오류 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PLAN001 / QueryPlan 경고의 소유 범위 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |
| PLAN001 / ScalarOperator | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| PLAN002 / Warnings 그룹 | 3 | 1 | 0 | 0 | 2 | 0 | 0 | 0 |
| PLAN003 / RelOp 및 경계 단위 | 18 | 9 | 0 | 0 | 4 | 5 | 0 | 0 |
| PLAN004 / QueryPlan 메모리 정보 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| PLAN004 / QueryPlan 경고 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |
| PLAN005 / RelOp 조회 방식 | 4 | 1 | 0 | 0 | 3 | 0 | 0 | 0 |
| PLAN006 / QueryPlan 통계 사용 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |
| PLAN006 / QueryPlan 통계 경고 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |

### SQL 암시적 형변환과 Spill

PLAN001은 `Warnings/PlanAffectingConvert`의 Seek Plan 및 Cardinality Estimate 유형과, 구조로 확인한 `ScalarOperator/Convert[@Implicit]`를 구분한다. 실제 경고와 표현식 기록을 각각 표시하고, 구조와 ScalarString이 같은 표현식에서 중복 적용되지 않는지 검사했다. 알 수 없는 ConvertIssue, 명시적 변환, StatementText·ParameterList의 유사 문자열, 비지원 AST와 원문 식별자 안전성을 기존 회귀와 신규 스코프로 확인했다.

PLAN002는 `SpillToTempDb`, Sort·Hash·Exchange 상세, `SpillOccurred`를 대조했다. 하나의 `Warnings` 그룹 안의 요약과 상세는 **PLAN002 한 건**이다. 원시 XML 기록 목록은 원소별로 표시한다. SpillLevel과 작업자 수를 발생 횟수로 쓰지 않는다. `GrantedMemoryKb`·`UsedMemoryKb`는 KB이며, XSD가 IO 단위를 명시하지 않는 TempDb 카운터는 변환 없이 XML 카운터로 표시한다. 경고 미기록을 실행 중 Spill이 없었다는 결론에 사용하지 않는다.

### PLAN003 행 수 비교

직렬 단일 Worker, 수집·완료 근거, 양수 추정값과 실제 실행 횟수, 동일 실행 단위를 확인한다. 반복 루트와 Nested Loops 내부·스칼라 하위 쿼리, 재바인드·되감기, Row Goal, 실행 모드 불일치, 스캔 종료 미기록을 각각 대조했다. 실제 0행은 기존 정책대로 양수 분모와 완료된 실행이 확인된 경우에만 0의 비교 근거를 가질 수 있다. 미기록·추정 0·실행 0은 애초에 분모 조건을 충족하지 않는다. 스캔 종료가 빠진 예전 XML의 상세 참고 비율은 유지했고 PLAN003, 그래프 배지와 실측 전후 차이는 보류한다.

10 및 0.1의 바로 아래·위와 동일값을 수기로 지정했다. 표시용 double 비율이 같아져도 경계 주변은 XML 추정값의 가수·지수와 실제 정수 카운터를 BigInteger 교차 곱으로 대조한다. UInt64 상한 실행 횟수에서 약 10⁻¹⁹ 및 10⁻²¹ 추정값이 반올림으로 경계의 반대쪽에 놓이는 사례도 확인했다. 경계에서 정확하게 해석할 수 없는 비정상적으로 긴 숫자는 계산을 보류한다. 루트의 완료 근거가 명시적으로 부족하면 완료 카운터가 있는 자식도 PLAN003을 보류한다. 부족한 근거를 특정 실행 원인으로 확정하지 않는다. [기존 비교 기준](../phase5/execution-plan-tree-design.md) · [독립 수치 회귀](../../backend/SqlTuningLab.Tests/ExecutionPlanFinalGoldenTests.cs)

### PLAN004 메모리 부여

MemoryGrantInfo는 소속 QueryPlan의 컴파일·요청·부여·사용 정보다. 2016 SP1 이후 확인한 XSD 주석의 Showplan `GrantWaitTime`은 초이며, 메모리 용량 항목은 KB로 유지한다. 2012와 2016 RTM XSD에는 속성 자료형만 있고 단위 주석은 없다. 제품은 XML의 수치를 초·밀리초 사이에서 변환하거나 DMV의 단위를 적용하지 않는다. 합성 4,096 KB 요청, 2,048 KB 부여, 3,072 KB 최대 사용에서 50%, 150%, 여유 차이 −1,024 KB와 2초를 확인했다. 요청·부여 0, 누락, 미완료는 각 계산의 분모 조건에 따라 보류한다. 경고 유형·부여량·Feedback·Spill은 별도 근거다. [Microsoft Memory Grant](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-memory-grant-issues) · [Memory Grant Feedback](https://learn.microsoft.com/en-us/sql/relational-databases/performance/intelligent-query-processing-memory-grant-feedback)

### PLAN005 Lookup

공식 Logical/Physical 조회 표기와 `IndexScan/@Lookup`을 대조했다. Key·RID Lookup, 일반 Seek, 플래그 유무·충돌과 같은 NodeId의 다른 계획을 검증했다. 완료 근거가 있는 합성 100회·500페이지는 5페이지/회를 반환한다. 스캔 종료 누락, 진행 중, 작업자 범위 미확인, 실행 0은 평균을 보류하면서 기록을 별도로 보인다. PLAN005·병목·인덱스 화면이 조회를 공유해도 IO를 같은 관측값에 더해서 집계하지 않는다.

### PLAN006 통계

통계 사용과 명시적 통계 경고는 별도 집계다. 0과 누락 ModificationCount, 0%·100%·소수 SamplingPercent와 비정상 범위, 시간대 포함 및 미포함 LastUpdate를 대조했다. 타임스탬프를 UTC나 로컬로 변환하지 않고 유효한 원문 시간만 유지한다. 통계 품질이나 변경 비율은 실제 테이블 분모·수집 문맥을 확인해야 한다.

## 병목과 전후 비교

병목은 동일 QueryPlan·지표·수집 기준에서 순위를 매긴다. BigInt 순위는 UInt64 경계에서 차이 1을 유지하고 동점은 동일 순위로 둔다. 보류된 기록은 순위에 넣지 않는다. CPU와 경과시간은 Row/Batch와 `ExclusiveProfileTimeActive`를 함께 평가하며, 혼합 시간 종류는 해당 비교를 보류한다. 부모·자식·Worker, QueryTimeStats, SSMS, 추정 비용을 합치지 않는다. 논리·물리·미리 읽기와 LOB는 별도 값이다. 읽은 행과 반환 행은 해당 접근 연산자에서 기초 카운터가 비교 가능한 경우에만 비율을 계산하며 0 분모, 역전, 누락, Worker 범위 부족은 보류한다. 500노드 초과 계획은 그래프 대신 목록을 표시하고 전체 분석은 유지한다. [병목 설계](../phase10/bottleneck-analysis-design.md)

전후 Statement는 XML 텍스트의 정확한 유일 일치만 자동 제안한다. 문자열 내부 공백, 다른 주석, 중복, 사용자 연결 해제를 기존 테스트에서 검증했다. 대응 후보는 QueryPlan 범위를 넘지 않으며 구조·객체·출력·Predicate·부모 자식 근거를 사용한다. 서로 다른 `Object/@Server`는 같은 DB·Schema·Table이어도 동일 접근 객체로 묶지 않는다. 비교에 쓰는 토큰은 원본 서버 식별자를 노출하지 않는다. 확인된 연산자는 비교 가능한 실측 값의 증감을 표시한다. CPU/경과시간의 연산자 속성 비교는 수집 조건을 확인할 근거가 없는 경우 차이를 보류한다. 0 분모로 감소율을 만들지 않으며 경고와 Missing Index의 존재 변화는 기록 변화로 다룬다. [Microsoft 전후 계획 비교](https://learn.microsoft.com/en-us/sql/relational-databases/performance/compare-execution-plans) · [구조적 대응](../phase6/operator-matching-design.md)

Missing Index 그룹·제안·Equality·Inequality·Include·ColumnId와 대상 계획을 구분했다. Impact는 0~100의 컴파일 시 추정치이며, 누락·비정상값과 실제 성능 관측을 따로 처리한다. XML 컬럼 순서로 최적 인덱스 키를 확정하지 않는다. [Missing Index 공식 제한](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/tune-nonclustered-missing-index-suggestions)

## SSMS 연결과 출력

같은 실행 사용자 확인, 변경된 회차·측정 조건, 계획과 QueryPlan 교체, 연결 해제와 재확인을 기존 Chrome 및 단위 회귀에서 검증했다. 이전 파일의 연산자 객체가 동일한 내부 키로 새 계획과 연결되던 경로는 현재 QueryPlan의 실제 객체 멤버인지 확인하도록 수정했다. 확인된 SSMS 측정의 독립 비교와 계획 연계 관찰을 분리하고, 연결이 오래됐으면 계획과 관측을 함께 해석하는 문장은 보류한다. RelOp 페이지 수와 SSMS 테이블 페이지 수를 합산하지 않는다. 이 국소 수정과 별도로 종합 분석의 B1-01~03은 13-B-7에서 확인한다. [SSMS 연계 설계](../phase9/plan-statistics-correlation-design.md)

동일 NodeId가 있는 다른 QueryPlan의 경고, 그래프 배지, 상세 및 보고서의 PLAN002 그룹 수를 확인했다. 기본 Markdown·HTML과 프로젝트 JSON은 요약에 필요한 전체 건수와 허용한 값만 내보낸다. StatementText, ScalarString, 스키마·테이블 등 원본 객체명, 파라미터 값, 원본 경로와 내부 키는 내보내기에 넣지 않는다. 기본 API 로그에서도 합성 표식을 확인한다.

## 결함과 동일 입력 재현

| ID | 최소 조건 | 수정 |
| --- | --- | --- |
| B4-01 | `Thread="0"`이 같은 Brick에 두 번 기록 | Worker 행은 유지하고 합계를 보류한다. 서로 다른 Brick의 합계와 UInt64 초과 합계는 십진 문자열로 유지한다. |
| B4-02 | 2⁵³ 부근에서 10·0.1의 반대쪽으로 반올림되는 실측/추정 조합 | 경계 근처의 임계값을 입력 숫자의 십진 교차 곱으로 대조한다. 표시 비율과 진단 판정은 각각 유지한다. |
| B4-03 | 루트에 실행 1·스캔 종료 0, 자식에 실행 완료와 큰 행 차이, 또는 Lookup 스캔 종료 누락 | 진행 중인 루트 아래 진단과 완료 근거가 부족한 조회 평균을 보류한다. 전후 화면도 스캔 종료 미기록에 대한 실제 차이를 보류한다. |
| B4-04 | 커서의 두 Operation에 NodeId=0 및 서로 다른 경고, 또는 QueryTimeStats만 존재 | 경고의 QueryPlan·RelOp 키를 유지하고 화면에서 해당 범위를 구분한다. 작업자 기록이 없어도 유효 QueryTimeStats를 런타임 근거로 인정한다. |
| B4-05 | 두 파일에서 DB·Schema·Table이 같고 `Object/@Server`가 다름, 또는 SSMS가 이전 파일의 연산자 객체를 전달 | 비교 토큰에 서버 범위를 포함한다. SSMS의 선택 연산자는 현재 계획의 객체일 때만 받는다. |
| B4-06 | `ActualScans="0"` 또는 큰 값이 기록됨 | XSD의 독립 UInt64 카운터를 유지하며 ActualExecutions·ActualEndOfScans를 대체하지 않는다. |

동일 신규 xUnit 표본의 13-B-3 기준 바이너리는 17 통과·21 실패, 수정본은 38 통과·0 실패다. 별도의 Vitest 두 반례도 기준에서는 실패하고 수정본에서 통과했다. 기존 경고 테스트 두 곳에 소유 키 기대값을 추가했고, UInt64 합계 테스트에는 XSD 필수 Thread를 지정해 기존의 정확한 합계 단언을 유지했다. [반례 테스트](../../backend/SqlTuningLab.Tests/ExecutionPlanFinalGoldenTests.cs) · [서버 파서](../../backend/SqlTuningLab.Core/ExecutionPlans/ShowplanParser.cs)

## 검증 결과와 성능

| 실행 | 기존 고유 | 신규 | 현재 고유 | 최종 실제 통과 |
| --- | ---: | ---: | ---: | ---: |
| xUnit | 912 | 38 | 950 | 950 |
| Vitest | 271 | 2 | 273 | 273 |
| 실제 Chrome E2E | 70 | 1 | 71 | 38 |
| Windows 호스트 | 4 | 0 | 4 | 미실행 |
| 합계 | 1,257 | 41 | 1,298 | 1,261 |

기준선 백엔드 912개, 최종 백엔드 950개를 각각 전체 실행했다. `dotnet build` 오류·경고 0건, 프런트엔드 타입 검사·Vite 배포 빌드와 Vitest 전체 273개를 확인했다. 이 환경에서는 프로젝트 로컬 TypeScript·Vite·Vitest CLI를 Node 24.22.3으로 실행했다. 샌드박스에서 모듈 경로 해석이 실패한 Vitest 실행은 실제 작업 트리에서 재실행해 통과했다. Vite의 기존 대형 진입 청크 경고는 계속 기록됐다.

Chrome 158의 로컬 ASP.NET Core 검증은 03~06·08·09·12~14·16·17·20~24·29~43·53·63·65·67~69·71을 실행했다. 최종 실패·취소·건너뜀 0건이며 Chrome 33개와 Windows 호스트 4개는 미실행이다. 중간 Chrome에서 발견한 기존 키보드 포커스 회귀를 수정했고, 신규 시나리오는 개별 그래프 상세 영역과 단일 분석 JSON V1 계약을 맞춰 확인했다. JSON V2는 기존 SSMS 연계와 복원 시나리오에서 검증했다. 재실행 횟수는 고유 테스트 수에 합산하지 않았다.

### 성능

기존 13-A의 2,000진단과 500노드 기록은 과거 참고값이다. 아래는 같은 합성 500 RelOp·2,000 PLAN 진단 입력, 같은 Chrome 158.0.8127.91 및 1440×900 뷰포트에서 13-B-3 기준과 최종 빌드를 재측정한 값이다. 브라우저 작업은 새 컨텍스트를 사용하고 3회 워밍업 후 7회를 측정했다. 파서 직접 측정은 동일 XML과 PowerShell 프로세스를 빌드마다 별도로 사용해 10회 워밍업 뒤 30회 수집했다.

| 구간 | 기준 중앙값 (최소~최대) | 최종 중앙값 (최소~최대) |
| --- | ---: | ---: |
| 안전한 XML DOM 읽기 | 6.85ms (5.49~12.72) | 7.99ms (6.65~14.62) |
| 파서 직접 호출 · 자원 검사·소유 범위 추출·PLAN 규칙 포함 | 19.88ms (14.55~31.67) | 24.13ms (19.08~31.98) |
| 분석 API · 루프백과 응답 읽기 | 53.30ms (46.27~71.15) | 53.99ms (43.51~66.59) |
| 병목 후보·지표별 순위 계산 | 2.63ms (1.56~3.17) | 2.11ms (1.67~2.82) |
| 전후 비교 API · 루프백과 응답 읽기 | 128.88ms (117.84~160.42) | 123.74ms (115.25~146.74) |
| 2,000/500 진단 최초 표시 | 357.05ms (325.17~402.95) | 347.95ms (295.18~384.90) |
| 500노드 그래프 표시 | 428.21ms (414.29~560.60) | 410.83ms (372.10~516.43) |
| 전체 계획 보고서 미리보기 | 199.93ms (165.71~216.57) | 181.49ms (165.63~216.83) |
| 분석 응답 본문 | 2,186,769바이트 | 2,262,945바이트 |
| 비교 응답 본문 | 4,494,722바이트 | 4,647,074바이트 |

측정에서 기존 500개 연산자·2,000진단을 유지했다. 경고 소유 키로 분석 응답 본문이 76,176바이트 증가했다. 직접 파서 중앙값은 4.25ms 늘었고 측정 범위는 대부분 겹친다. PLAN 규칙 개별 CPU 시간은 계측하지 않았으며, DOM 읽기 시간을 파서 시간에서 빼 규칙 처리 시간으로 해석하지 않는다. 신규 작업은 각 RelOp의 Worker 식별 검증, 경계 근처 수치 비교, 기존 경고를 순회할 때 소유 범위를 기록하는 것이다. RelOp 전체를 추가로 멀티패스하거나 진단을 생략하지 않는다. 상세 단계별 최적화는 13-B-8·9 범위다.

.NET XML 파서는 10 MiB, XML 깊이 128, 노드·속성 150,000 제한을 적용한다. 전후 비교 요청은 파일별 10 MiB와 멀티파트 전체 한도를 적용한다. DTD, 외부 엔터티·스키마 처리와 외부 네트워크를 막고 파싱 예외에 원문이 포함되지 않도록 기존 경계를 유지했다. 이 단계에서 확인한 보안은 XML 파싱, 작업 범위, 출력·로그에 한정한다. 전체 공격 표면은 13-B-12의 검증 범위다.

## 변경 파일

- 백엔드 · `ExecutionPlans/{ShowplanParser,PlanAnalysis,AdvancedPlanDiagnostics,OperatorEvidencePool}.cs`, `ExecutionPlanTests.cs`, 신규 `ExecutionPlanFinalGoldenTests.cs`와 `Fixtures/Showplan/final-scope-2022.sqlplan`.
- 프런트엔드 · `api/executionPlanApi.ts`, `advancedPlanEvidence.ts`, `planDiagnostics.ts`, `components/{BottleneckPanel,ExecutionPlanPanel,ExecutionPlanTree}.tsx`, `components/planComparisonMetrics.ts` 및 테스트, `statistics/planStatistics.ts` 및 테스트, 기존 `e2e/workflow.mjs`와 신규 `e2e/plan-final-accuracy-workflow.mjs`.
- 검증·문서 · `scripts/verify-final-plan-golden.ps1`, 신규 합성 입력만 허용하는 `.gitignore`의 단일 경로, 이 문서, 품질 검증 계획과 결함 백로그.

## 미검증 항목과 Phase 13-B-5 인계

SQL Server 2025 전용 XSD, XSD 불일치 공개 기록의 전체 엔진 속성, Worker 수집 방식이 불명확한 병렬 사례와 SSMS 화면의 직접 대조는 미검증이다. 실제 서버 접속·SQL 실행·운영 병목 인과 및 개선 효과 검증은 수행하지 않았다. 표본에서 확인한 결과만 집계했다.

13-B-5에 Database·Schema·Table 식별과 실제 컬럼 바인딩, Collation·별칭 가림, OUTER JOIN의 NULL 확장, CTE·파생 테이블, 임시 객체 재정의, TVP, 사용자 정의 자료형, 컬럼 길이와 바이트 단위, PK·UNIQUE·CHECK, 충돌과 생성 전제조건을 인계한다. 실제 카탈로그 추출 SQL의 서버별 출력과 운영 스키마 최신성은 별도 검증 항목으로 남긴다. [오프라인 스키마 설계](../phase12/schema-aware-analysis-design.md) · [검증 계획](final-quality-validation-plan.md) · [백로그](final-quality-backlog.md)
