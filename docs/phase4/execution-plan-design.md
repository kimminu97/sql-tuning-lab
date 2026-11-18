# 실행계획 파일 분석

SQL Server가 이미 작성한 `.sqlplan` 파일에서 문장, 연산자, 런타임 카운터와 경고를 읽는다. 파일에 담긴 한 번의 관찰과 옵티마이저의 추정값을 구분할 수 있도록 표시한다.

## 입력과 응답

브라우저는 선택한 파일의 확장자와 크기를 확인한 뒤 원본 바이트를 로컬 `POST /api/execution-plan/analyze`에 `Content-Type: application/xml`로 보낸다. 파일명은 브라우저에만 표시한다. API는 XML 선언과 BOM에 따라 파일을 읽는다. 정상 응답은 200, 빈 본문·XML 문법·네임스페이스·구조 오류는 400, 10 MiB 초과는 413, 지원하지 않는 미디어 유형은 415다.

| 응답 필드 | 추출 및 해석 |
| --- | --- |
| `planInformation` | 루트의 `Version`, `Build`, 지원하는 연산자 카운터로 판단한 `runtimeStatus` |
| `statements[]` | 배치 번호, 문서 안에서 부여한 문장 ID, 원본 `StatementId`, 요소 종류, `StatementType`, 비어 있지 않은 `StatementText`의 존재 여부, `StatementSubTreeCost` |
| `statements[].operators[]` | 문장 ID, 원본 `NodeId`, 물리·논리 연산자, 분류, `EstimateRows`, `EstimatedTotalSubtreeCost`, 런타임 합계와 비교 결과 |
| `statements[].warnings[]` | 문장 또는 연산자에 붙은 경고 종류. 연산자 경고에는 원본 노드 번호가 있으면 같이 표시 |
| `statements[].missingIndexes[]` | 대상 데이터베이스·스키마·테이블, 비교 종류별 컬럼과 원본 그룹의 `Impact` |
| `limitations[]` | 화면에서 비용, 행 수 및 인덱스 제안을 읽을 때 확인할 조건 |

루트는 `{http://schemas.microsoft.com/sqlserver/2004/07/showplan}ShowPlanXML`이어야 하며 `BatchSequence/Batch/Statements`를 확인한다. XML 접두사는 자유다. 같은 네임스페이스의 `StmtSimple`, `StmtCond`, `StmtCursor`, `StmtReceive`, `StmtUseDb`를 문서 순서로 읽는다. 하위 `Statements`는 새 문장으로 열고, 각 `QueryPlan` 아래의 `RelOp`를 소속 문장에 연결한다. 배치와 문장 번호는 1부터 시작한다. 두 문장이 각각 `NodeId=0`을 사용해도 별개로 표시된다. 원본 ID가 빠진 경우 해당 칸은 ‘미기록’이다. [Microsoft Showplan 스키마 목록](https://schemas.microsoft.com/sqlserver/2004/07/showplan/)

## 카운터와 추정값

`present`는 한 연산자 이상에 `RelOp/RunTimeInformation/RunTimeCountersPerThread`가 있음을 뜻한다. 인식한 연산자는 있지만 해당 카운터가 없으면 `absent`(런타임 정보 없음), 인식한 연산자가 없으면 `unknown`(계획 구분 불가)이다. 한 파일 안에서도 일부 연산자에만 카운터가 있을 수 있다. 버전 번호나 파일명만으로 파일이 어떻게 수집됐는지 결정할 수 없다. [Microsoft 실행계획 및 런타임 정보](https://learn.microsoft.com/en-us/sql/relational-databases/performance/analyze-an-actual-execution-plan?view=sql-server-ver17)

- **예상 행/회**는 `EstimateRows`, **추정 하위 트리 비용**은 해당 연산자와 하위 연산자의 누적 추정 비용이다. 비용 단위에서 경과 시간이나 병목을 계산할 수 없다. [Microsoft Showplan 속성 설명](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-showplan-all-transact-sql?view=sql-server-ver17)
- **실제 행 합계**, **작업자 실행 횟수 합계**, **실제 읽은 행 합계**는 같은 연산자의 카운터 항목들에서 `ActualRows`, `ActualExecutions`, `ActualRowsRead`를 각각 더한 값이다. 병렬 작업자 둘이 한 번씩 실행하면 실행 횟수 합계는 2다. 작업자 수 또는 합계만으로 논리적인 연산자 호출 횟수를 알 수 없다. 수치 중 하나라도 빠지면 해당 지표만 `null`로 둔다. 기록된 0은 그대로 표시한다. 큰 정수의 정밀도를 유지하려고 이 세 합계는 JSON에서 십진 문자열로 전달한다. [SQL Server 2022 Showplan XSD의 RunTimeInformationType](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2022/showplanxml.xsd)
- **행 수 차이 검토**는 이 도구의 선별 기준이다. `Parallel=false`인 연산자에 `Thread=0`인 카운터가 하나 있고 `BrickId`가 없을 때만 실제 행 합계를 실제 실행 횟수로 나눈다. 실행 횟수와 예상 행 수가 모두 양수일 때, **실제 평균 행/회 ÷ 예상 행/회**가 10 이상 또는 0.1 이하면 표시한다. 예를 들어 예상 100행, 실제 총 20,000행, 실행 2회면 회당 10,000행으로 예상의 100배다. 병렬 작업자, 부분 수집, 미실행, 예상 0 등으로 비교할 근거가 부족하면 ‘비교 보류’를 표시한다. 원인으로 통계 노후화나 특정 파라미터를 단정할 수 없다.

## 연산자, 경고와 Missing Index

| 표시 | 의미 및 확인할 점 |
| --- | --- |
| Table Scan, Clustered Index Scan, Index Scan | 테이블 또는 인덱스를 스캔하는 접근 방식. 대상 크기와 실제로 읽고 반환한 범위를 함께 본다. |
| Clustered Index Seek, Index Seek | 키를 이용해 탐색하는 접근 방식. 탐색 범위와 반복 횟수에 따라 읽는 양이 달라질 수 있다. |
| Key Lookup | 물리 연산자 이름 또는 Clustered Index Seek의 논리 이름·`IndexScan/@Lookup` 표식으로 식별한다. 조회 횟수와 가져오는 컬럼을 함께 본다. |
| Sort | 정렬 연산. 입력 행 수와 스필 경고를 함께 본다. |
| Hash Match | 해시 기반 조인·집계 등에 쓰인다. 상세의 논리 연산 이름이 실제 용도를 구분한다. |
| Nested Loops, Merge Join | 각각 바깥쪽 행을 기준으로 안쪽 입력을 반복 처리하거나, 정렬된 입력을 병합하는 조인이다. 입력 크기와 양쪽의 접근 경로를 함께 본다. |

그 밖의 연산자도 원본 물리·논리 이름을 표시한다. 쿼리 또는 연산자의 `Warnings`에서는 활성 부울 표식과 자식 경고 요소 이름을 읽는다. 식이나 상수가 포함될 수 있는 경고 본문은 수집 대상에서 제외한다. [Microsoft 논리·물리 연산자 참조](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference?view=sql-server-ver17)

`QueryPlan/MissingIndexes/MissingIndexGroup`의 `Impact`는 컴파일 시 옵티마이저가 추정한 그룹 단위 영향이다. 그룹 안의 각 대상 및 `EQUALITY`, `INEQUALITY`, `INCLUDE` 컬럼을 보여준다. 여러 제안의 백분율을 합산하거나 실측 개선율로 해석할 수 없다. 인덱스 변경을 판단하려면 기존 키·포함 컬럼과의 중복, 쓰기·저장 비용, 다른 쿼리의 사용 패턴을 별도로 확인해야 한다. [Microsoft Missing Index 제안 해석](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/tune-nonclustered-missing-index-suggestions?view=sql-server-ver17)

## 입력 보안과 화면 동작

- 요청당 최대 10 MiB(10,485,760바이트)로 제한한다. 서버는 선언된 길이와 실제 읽은 길이를 모두 검사한다. 본문은 메모리에서만 처리한다.
- 두 XML 읽기 단계 모두 `DtdProcessing.Prohibit`, `XmlResolver=null`, 명시적 문자 수 제한을 사용한다. 첫 단계에서 최대 깊이 128과 읽은 노드·속성 합계 150,000을 확인한 뒤 트리를 생성한다. 업로드 경로에서는 외부 스키마 조회, 엔터티 해석, XSL 변환을 수행하지 않는다.
- 응답에는 SQL 텍스트의 존재 여부만 담는다. 파라미터 값과 XML 원문은 응답·로그에서 제외한다. Missing Index의 테이블·컬럼명 등 요청한 메타데이터는 현재 결과에 표시한다. 오류에는 XML 파서의 원본 예외 메시지를 넣지 않는다.
- 파일 선택과 동시에 분석을 시작한다. 새 파일을 선택하면 앞선 요청을 취소하고 그 결과를 지운다. 문장을 선택한 뒤 50개 단위 연산자 표와 상세를 탐색할 수 있다. 파일명과 메타데이터는 React 텍스트로 렌더링한다. SQL 편집기와 계획 업로드의 상태는 독립적이다.

## 검증 범위와 후속 작업

두 회귀 파일은 DB 접속 없이 작성한 **합성 XML**이다. 2012 파일은 런타임 카운터가 없는 스캔을, 2022 파일은 문장 간 노드 번호 재사용, 직렬·병렬 카운터, Lookup, 경고와 인덱스 제안을 포함한다. .NET `XmlReaderSettings.ValidationType = Schema`로 로컬에 받은 해당 버전의 공식 XSD를 지정하고 각 문서 전체를 읽어 모두 통과했음을 확인했다. 필드 누락 등 관용적인 입력 처리를 검사하는 단위 테스트 조각은 별도로 관리한다. [2012 XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2012/showplanxml.xsd) · [2022 XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2022/showplanxml.xsd)

Microsoft의 Plan Comparison 공개 샘플도 Chrome에서 확인했다. 저장소 파일의 BOM은 UTF-8이고 XML 선언은 UTF-16이어서 원본 업로드는 형식 오류를 표시했다. XML 텍스트를 그대로 두고 UTF-16로 저장한 검증용 사본에서는 문장 1개, 연산자 27개, 작업자 카운터 17개를 읽었다. 루트 Hash Match의 290행·1회와 전체 개수를 독립적인 XML 조회 결과와 대조했다. [Microsoft 공개 샘플 원본](https://github.com/microsoft/sql-server-samples/blob/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/samples/demos/Plan-Comparison/Offline/Compare1_Plan2_Fast.sqlplan)

업로드 경로는 XML 문법과 필수 상위 구조를 검사한다. 전체 XSD 검증은 합성 파일 검증 절차에서 수행한다. 다른 네임스페이스, 분산 계획의 내장 XML 문자열, `InternalInfo` 내부 구현, 경고의 상세 페이로드, 작업자별 타이밍·대기와 메모리 분석은 지원 범위 밖이다. 한 문장에 여러 세부 계획이 있으면 연산자 표는 문장 단위로 모은다.

그래프를 추가할 때는 먼저 익명화된 실제 직렬·병렬·커서 계획과 SSMS의 표시 값을 대조할 필요가 있다. 이어서 문장 안의 개별 QueryPlan 식별자와 부모·자식 RelOp 관계를 보존하면, 원본 NodeId가 재사용되는 경우에도 간선을 정확히 연결할 수 있다.
