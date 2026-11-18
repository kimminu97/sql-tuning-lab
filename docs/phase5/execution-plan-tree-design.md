# 실행계획 계층과 런타임 카운터

## 계층과 식별자

`.sqlplan` 파일 안의 순서는 Showplan → Batch → Statement → QueryPlan → RelOp로 보존한다. 배치, 배치 안 문장, 문장 안 QueryPlan에 각각 1부터 번호를 붙인다. 원본 XML의 `StatementId`, `StatementCompId`, `QueryVariantID`, `NodeId`는 별도 필드에 보존하며 누락값은 `null`이다. 번호는 그 파일을 분석한 결과 안에서만 유효하다. [SQL Server 2022 Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2022/showplanxml.xsd)

| 범위 | 키와 참조 |
| --- | --- |
| `batches[]` | `batchIndex`와 문장 순서대로 정렬된 `statementKeys` |
| `statements[]` | `statementKey` 예시 `b1/s1`, 배치 내 `statementIndex`와 문서 전체의 기존 `id` |
| `queryPlans[]` | `planKey` 예시 `b1/s1/p2`, `planIndex`, 커서·Receive의 `operationType`, 루트 키와 연산자 키 목록 |
| `operators[]` | `operatorKey` 예시 `b1/s1/p2/o1`, 소속 키, 부모와 자식 키, 깊이 및 형제 순서 |

배치와 QueryPlan은 키로 하위 객체를 참조하므로 연산자 데이터는 문장 배열에서 한 번만 직렬화된다. 기존 `id`, `batch`, `xmlStatementId`, 평면 연산자 목록, 경고와 Missing Index 응답을 계속 제공한다. 커서와 Receive는 각 Operation의 QueryPlan을 따로 읽는다. 조건문의 Condition 계획은 해당 조건문에 속하고, Then·Else 및 UDF·StoredProc의 Statements는 별도의 문장이 된다. QueryPlan이 없는 문장은 계획 배열이 비어 있다. 인식한 QueryPlan에 루트가 없으면 빈 계획으로 표시한다.

## RelOp 관계와 화면

QueryPlan의 직속 RelOp에서 시작한다. 각각의 연산자 실행 본체인 `NestedLoops`, `Hash`, `Merge`, `Sort`, `Filter`, `ComputeScalar`, `IndexScan` 등 XSD에 정의된 래퍼 안에서 바로 들어 있는 RelOp를 자식으로 읽는다. `ScalarOperator/Subquery/RelOp`도 그 스칼라 식을 포함하는 연산자에 붙인다. 하위 RelOp를 찾으면 그 RelOp에서 다시 같은 절차를 적용한다. 다른 네임스페이스와 `InternalInfo` 등의 메타데이터는 관계를 만들 때 사용하지 않는다.

연산자 번호는 계획별 전위 순회 순서이며, 형제 순서는 XML에 나타난 순서다. 루트의 부모 키는 `null`, 깊이는 0이다. NodeId가 계획을 넘어 반복되거나 빠진 경우에도 키와 부모·자식 링크가 유지된다. 이 순서에서 실제 실행 시점, 호출 횟수 또는 작업자 스케줄링을 추론할 수 없다.

**목록 보기**는 선택한 계획의 연산자를 50개씩 표시한다. **계층 보기**는 루트에서 시작하며 펼친 가지에 한해서 하위 목록을 그린다. Tab으로 노드와 펼치기 버튼에 이동하고 Enter 또는 Space로 조작한다. 부모를 접어 선택한 노드가 숨겨지면 부모의 상세가 열린다. 들여쓰기는 모바일 가독성을 위해 깊이 5까지 적용하며 깊이 숫자는 계속 표시한다. 선택 노드에서 XML 경고와 작업자 카운터를 조회할 수 있다.

## 런타임 값과 비교

- `EstimateRows`는 실행당 추정치다. XSD가 선택적으로 제공하는 `EstimateRowsWithoutRowGoal`은 행 목표의 영향이 없는 추정치로 함께 표시한다. 비교의 분모는 현재 계획의 `EstimateRows`다. `EstimatedTotalSubtreeCost`는 옵티마이저의 추정 비용 단위다. [Showplan 속성 설명](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-showplan-all-transact-sql?view=sql-server-ver17) · [Microsoft 행 목표 예제](https://techcommunity.microsoft.com/blog/sqlserversupport/rowgoal-impacts-the-estimated-row/1447504)
- `RunTimeCountersPerThread`를 XML 순서대로 보존한다. `ActualRows`는 연산자가 반환한 행 수, `ActualRowsRead`는 읽은 행 수, `ActualExecutions`는 해당 작업자의 기록된 실행 횟수다. `ActualEndOfScans`는 연산자가 스트림의 끝에 도달한 횟수다. 네 지표는 독립적으로 합산하며 항목 하나라도 빠지면 그 지표의 합계는 미기록이다. 값 0은 그대로 유지한다. 큰 정수 카운터는 JSON 십진 문자열로 전달한다. [연산자와 런타임 카운터](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference?view=sql-server-ver17) · [작업자별 공개 카운터](https://techcommunity.microsoft.com/blog/sqlserver/added-per-operator-level-performance-stats-for-query-processing/384689/)
- 병렬 작업자 네 명이 1회씩 실행하면 실행 횟수 합계는 4다. 이 수치로 전체 쿼리 실행 횟수나 논리적인 호출 횟수를 얻을 수 없다. 교환 연산자(예: Repartition Streams), 병렬·분산 카운터, 누락 카운터와 실행 0은 비교에서 제외한다.
- 직렬 `Thread=0` 항목이 하나이고 `BrickId`가 없으며 실제 행과 양수 실행 횟수가 있으면 실행당 실제 평균을 표시한다. 비교 비율은 양수 추정 행 수가 있고 Nested Loops 내부 입력 가지·스칼라 하위 쿼리·재바인드·되감기가 없는 경우에만 계산한다. 기록된 스캔 종료가 실행 횟수보다 적으면 보류한다. 반복 실행에서는 예상 재바인드·되감기가 모두 명시적 0인 QueryPlan 루트에만 이전 단계의 평균 비교를 유지한다. 내부 입력에서는 실행마다 입력과 재사용 상태가 달라질 수 있어 단순 평균의 오해를 줄이기 위해 비교를 보류한다. 기존 경계 테스트의 반복 루트에는 XSD에 정의된 두 예상값을 추가했으며 경계의 기대 결과는 유지한다. [Microsoft 실행당 추정치와 전체 실제 행 수 설명](https://techcommunity.microsoft.com/blog/sqlserver/operator-progress-changes-in-lqs/384783/)
- 허용된 비교에서 비율 10 이상 또는 0.1 이하면 ‘행 수 차이 검토’를 표시한다. 이 평균 비교는 SSMS의 전체 예상 행 수나 진행률 계산과 별개다. 행 수 차이와 추정 비용으로 실제 성능, 병목 또는 원인을 확정할 수 없다.

## 검증 자료

- [tree-2022.sqlplan](../../backend/SqlTuningLab.Tests/Fixtures/Showplan/tree-2022.sqlplan)은 여러 배치, 계획 없는 문장, 커서 계획 두 개에서 반복되는 NodeId, 깊이 4의 트리를 담은 합성 파일이다. SQL Server 2022 XSD를 통과했다. 이전 합성 파일은 직렬 반복 실행, 병렬 카운터, 누락과 0, 경고와 Missing Index 회귀에 사용했다.
- Microsoft Plan Comparison의 실제 공개 예제는 XML 인코딩 선언과 바이트가 일치하도록 검증용 사본을 만든 뒤 사용했다. 독립적인 XML 조회에서 문장·QueryPlan, 연산자 27개의 NodeId와 부모, 작업자 카운터 17개를 대조했다. [Microsoft 공개 계획 원본](https://github.com/microsoft/sql-server-samples/blob/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/samples/demos/Plan-Comparison/Offline/Compare1_Plan2_Fast.sqlplan)
- Microsoft 블로그의 실제 병렬 스캔 카운터 발췌를 합성 XML 껍데기에 넣어 검증했다. 항목 13개, 반환 8,001행, 작업자 실행 합계 12회, 스캔 종료 합계 12회다. Thread 0의 읽은 행 수가 생략돼 해당 합계는 미기록이다. 자료 범위는 공개된 런타임 블록이다. [Microsoft 병렬 스캔 발췌](https://techcommunity.microsoft.com/blog/sqlserver/added-per-operator-level-performance-stats-for-query-processing/384689/)

### SSMS 수동 대조

사용자가 제공한 비식별 .sqlplan 파일의 SSMS 대조는 수행하지 않았다. 파일이 제공되면 같은 파일을 SSMS와 앱에서 열고 다음 항목을 비교한다. [SSMS에서 저장된 계획 열기](https://learn.microsoft.com/en-us/sql/relational-databases/performance/analyze-an-actual-execution-plan?view=sql-server-ver17)

1. 배치와 문장, 커서의 Populate·Fetch 같은 계획 범위를 먼저 맞춘다.
2. 계획별 연산자 수와 루트, NodeId를 대조한다. NodeId가 반복될 때는 소속 계획과 출력 순서를 함께 확인한다.
3. 연산자 속성의 물리·논리 이름을 대조하고 부모의 입력과 자식 XML 순서를 확인한다.
4. 예상 행, 실제 반환 행, 실행 횟수, 읽은 행과 스캔 종료를 확인한다. SSMS의 실행 전체 합계와 실행당 값을 매번 구분한다.
5. 병렬 연산자는 Thread와 BrickId 단위의 원시 카운터를 대조한다. 작업자 0의 누락값, 0회 실행, 재바인드와 되감기를 따로 적는다.

## Phase 5-B 인계

그래프의 노드 키는 `operatorKey`, 간선은 같은 `planKey` 안의 `parentOperatorKey`와 `childOperatorKeys`를 사용한다. 루트와 형제 순서가 배치 기준이다. 복수 계획을 한 그래프에 넣을 때는 계획 경계를 별도로 표시한다. 스칼라 하위 쿼리를 일반 입력과 시각적으로 구분하려면 레이아웃 단계 전에 간선의 XML 문맥을 모델에 추가할 수 있다. 큰 계획은 접힌 가지의 노드 배치 지연, 가상 렌더링, 확대 수준별 라벨과 응답 크기 측정을 검토한다.

분산 계획에 문자열로 내장된 별도 Showplan, XSD 운영 검증, 미인식 래퍼와 상세 경고 페이로드는 지원 범위 밖이다. Phase 4-C의 입력 크기·깊이·노드 수 한계와 DTD·외부 리소스 제한을 적용한다. [입력 보안](../phase4/execution-plan-design.md#입력-보안과-화면-동작)
