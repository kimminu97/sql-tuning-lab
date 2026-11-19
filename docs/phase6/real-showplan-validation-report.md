
# Phase 6-C 실제 Showplan 검증 보고서

## 목적과 기준선

저장된 공개 실행계획을 로컬 API와 Chrome으로 분석하고 독립적인 XML 조회 결과와 대조했다. 연산자 대응의 정답은 XML 개체, 별칭, 투영, 계산식과 트리 역할로 작성했다. DB 접속과 SQL 실행 없이 검증했으며, 계획에 기록된 런타임 값의 집계와 실제 성능 비교를 구분했다.

작업 시작 시 로컬 main은 dbca032, origin/main은 8aebc15였으며 Phase 6-B 변경 19개가 작업 트리에 있었다. 해당 변경의 보안 점검, 빌드 및 기존 테스트 328개를 확인하고 로컬 기준점 463db7f를 만들었다.

## 공개 자료와 합성 자료

Microsoft의 공식 오프라인 비교 실습 2개와 PerformanceStudio 저장소의 공개 Showplan 표본 8개를 사용했다. Microsoft 파일은 원본 실습 설명이 두 계획의 비교를 안내한다. PerformanceStudio 파일은 SQL Server Build와 Showplan Version이 있는 저장소의 테스트 표본이다. 제3자 표본의 서버 설정과 개별 캡처 절차는 출처에서 확인하지 못했다. 서로 다른 공개 표본은 임의로 전후 쌍으로 사용하지 않았다.

두 저장소의 고정 커밋 라이선스는 MIT이며, 복사본을 재배포할 때 저작권과 허가 고지의 보존이 필요하다. 원본과 검증용 사본은 Git에서 제외되는 로컬 검증 폴더에 보관했다. 외부 표본, SQL 원문, 파라미터 값과 개체명은 보고서나 회귀 Fixture에 추가하지 않았다. 문서의 서버 제품 계열은 XML Build의 주 버전과 Microsoft 버전 목록을 대조했다. 개별 환경과 에디션은 확인 범위 밖이다. [Microsoft 비교 실습](https://github.com/microsoft/sql-server-samples/tree/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/samples/demos/Plan-Comparison/Offline) · [Microsoft 라이선스](https://raw.githubusercontent.com/microsoft/sql-server-samples/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/license.txt) · [PerformanceStudio 표본 디렉터리](https://github.com/erikdarlingdata/PerformanceStudio/tree/5b504ea2d9d6ec5fe0327acb5983b0f825788e28/tests/PlanViewer.Core.Tests/Plans) · [PerformanceStudio 라이선스](https://raw.githubusercontent.com/erikdarlingdata/PerformanceStudio/5b504ea2d9d6ec5fe0327acb5983b0f825788e28/LICENSE) · [Microsoft SQL Server 버전 목록](https://learn.microsoft.com/en-us/troubleshoot/sql/releases/download-and-install-latest-updates)

| 공개 자료 | Showplan Version / 엔진 Build | Batch / Statement / QueryPlan | RelOp / 작업자 항목 | 경고 / Missing Index | 검증 입력 |
| --- | --- | ---: | ---: | ---: | --- |
| [Compare1_Plan1_Slow](https://github.com/microsoft/sql-server-samples/blob/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/samples/demos/Plan-Comparison/Offline/Compare1_Plan1_Slow.sqlplan) | 1.4 / 13.0.700.1266 | 1 / 1 / 1 | 34 / 25 | 11 / 0 | UTF-16 사본 |
| [Compare1_Plan2_Fast](https://github.com/microsoft/sql-server-samples/blob/8fe3fd0c9a825fef3ae6d601e97537b612d7b214/samples/demos/Plan-Comparison/Offline/Compare1_Plan2_Fast.sqlplan) | 1.4 / 13.0.700.1266 | 1 / 1 / 1 | 27 / 17 | 11 / 0 | UTF-16 사본 |
| parallel-skew | 1.481 / 14.0.3076.1 | 1 / 1 / 1 | 6 / 26 | 0 / 1 | UTF-16 사본 |
| key_lookup_plan | 1.564 / 16.0.4222.2 | 1 / 1 / 1 | 3 / 3 | 0 / 0 | 원본 |
| row_goal_plan | 1.564 / 16.0.4210.1 | 1 / 1 / 1 | 2 / 0 | 0 / 0 | 원본 |
| excellent-parallel-spill | 1.481 / 14.0.3192.2 | 1 / 1 / 1 | 12 / 50 | 6 / 0 | 원본 |
| exec_stored_procedure_plan | 1.599 / 17.0.4050.1 | 1 / 6 / 4 | 12 / 0 | 0 / 0 | 원본 |
| pspo-example | 1.564 / 16.0.4085.2 | 1 / 1 / 1 | 4 / 4 | 0 / 0 | 원본 |
| outer_reference_function_self_join_plan | 1.564 / 16.0.4255.1 | 1 / 1 / 1 | 4 / 4 | 0 / 0 | 원본 |
| missing-join-predicate | 1.564 / 16.0.4222.2 | 1 / 1 / 1 | 4 / 4 | 1 / 2 | 원본 |
| 합계 | 엔진 주 버전 13, 14, 16, 17 | 10 / 15 / 13 | 108 / 133 | 29 / 3 | 10개 |

UTF-16 사본 세 개는 UTF-8로 저장된 바이트와 UTF-16 XML 선언이 불일치한 파일에서 만들었다. 기존의 형식 검증대로 원본은 HTTP 400이었다. 입력 문자와 XML 선언은 유지하고 파일 인코딩과 BOM을 UTF-16 LE로 맞추었다. 재현할 때 고정 커밋의 원본을 다운로드한 뒤 아래처럼 사본을 만든다. 다른 7개는 원본 바이트로 HTTP 200을 확인했다.

~~~powershell
$source = '<공개 원본 .sqlplan 경로>'
$copy = '<로컬 검증용 .sqlplan 경로>'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$xml = $utf8.GetString([IO.File]::ReadAllBytes($source)).TrimStart([char]0xFEFF)
[IO.File]::WriteAllText($copy, $xml, [Text.Encoding]::Unicode)
~~~

기존 합성 파일은 저장소의 Showplan Fixture 8개와 성능 측정용 10·100·500노드 전후 6개를 재사용했다. 인코딩·공백 및 구문 예외는 별도로 인라인 합성 XML로 재현했다. 기존 Microsoft 블로그의 작업자 카운터 발췌를 합성 XML에 담은 자료도 Chrome 회귀에서 사용했다. 이 발췌는 완전한 실제 계획 10개에 포함하지 않았다. [Microsoft 작업자 카운터 발췌](https://techcommunity.microsoft.com/blog/sqlserver/added-per-operator-level-performance-stats-for-query-processing/384689/)

## 파서와 런타임 검증

.NET XmlDocument의 네임스페이스 지정 XPath를 기준으로 삼았다. 예를 들어 배치는 /s:ShowPlanXML/s:BatchSequence/s:Batch, 작업자 카운터는 s:RunTimeInformation/s:RunTimeCountersPerThread로 조회했다. 각 RelOp의 소속 QueryPlan과 부모는 가장 가까운 조상 요소로 확인했다. XML에 있는 작업자 항목을 문서 순서로 비교하고, 개별 합계는 모든 작업자에 값이 기록된 경우에만 정수로 합산했다. API의 키, 값이나 분류를 기대값에서 사용하지 않았다.

README의 실행 방법으로 로컬 API를 시작하고 같은 파일을 XML과 API 양쪽에서 조회할 수 있다. 아래 예시는 SQL과 파라미터를 출력하지 않고 연산자 번호·유형·개수를 대조한다.

~~~powershell
$planFile = '<원본 또는 인코딩을 맞춘 공개 파일 경로>'
$dom = [Xml.XmlDocument]::new()
$dom.XmlResolver = $null
$readerSettings = [Xml.XmlReaderSettings]::new()
$readerSettings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
$readerSettings.XmlResolver = $null
$reader = [Xml.XmlReader]::Create($planFile, $readerSettings)
try { $dom.Load($reader) } finally { $reader.Dispose() }
$ns = [Xml.XmlNamespaceManager]::new($dom.NameTable)
$ns.AddNamespace('s', 'http://schemas.microsoft.com/sqlserver/2004/07/showplan')
$expected = $dom.SelectNodes('//s:QueryPlan//s:RelOp[not(ancestor::s:InternalInfo)]', $ns)
$result = Invoke-RestMethod -Uri 'http://127.0.0.1:5090/api/execution-plan/analyze' -Method Post -ContentType application/xml -InFile $planFile
$operators = @($result.statements | ForEach-Object operators)
$expected.Count -eq $operators.Count
Compare-Object @($expected | ForEach-Object { "$($_.NodeId)|$($_.PhysicalOp)|$($_.LogicalOp)" }) `
    @($operators | ForEach-Object { "$($_.nodeId)|$($_.physicalOp)|$($_.logicalOp)" })
~~~

10개 입력에서 Batch 10개, Statement 15개, QueryPlan과 루트 13개, RelOp 108개의 NodeId·물리/논리 유형·부모/자식, 작업자 카운터 133개, 경고 29개 및 Missing Index 3개가 독립 조회와 일치했다. 누락을 포함해 예상 행 수와 행 목표 미적용 예상 행 수, 실행 카운터 및 QueryTimeStats를 대조했다. 공개 표본 모두 공식 SQL Server 2022 XSD로 오프라인 검증을 통과했다. 이는 해당 XSD에서 표본 구조가 검증됐다는 뜻이다. XSD의 RelOpType 선택지 65개와 파서의 본문 목록도 일치했다. [SQL Server 2022 Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/sql2022/showplanxml.xsd) · [물리·논리 연산자 참조](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference)

| 확인 항목 | 독립 대조 사례 |
| --- | --- |
| 직렬 단일 실행 | Microsoft 두 계획의 루트 NodeId 0에서 각각 실제 290행·1회. Merge Join과 Hash Match의 실측 차이 계산은 유형 차이로 보류했다. |
| 반복 실행 | Lookup 표본의 NodeId 4는 실제 1행, 읽은 117행, 실행 117회, 스캔 종료 116회다. Nested Loops 내부 입력은 비교를 보류했다. |
| 병렬 작업자 | parallel-skew NodeId 5는 실제 52,928,720행, 작업자 실행 합계 4회 및 스캔 종료 합계 4회다. 일부 작업자의 ActualRowsRead 누락으로 읽은 행 합계는 미기록이며 실행당 행 수 비교는 보류했다. |
| 0 및 미기록 | excellent-parallel-spill 루트는 0행을 기록했다. 전체 공개 표본의 작업자 133개 중 ActualRows의 0은 33개, ActualExecutions의 0은 16개였다. ActualRowsRead가 없는 82개 항목은 0으로 채우지 않았다. |
| 행 목표와 쿼리 수준 통계 | row_goal_plan NodeId 1은 EstimateRows 1, EstimateRowsWithoutRowGoal 2,500,000이고 런타임 카운터가 없다. QueryTimeStats는 6개 계획에 있었으며 Lookup의 CPU·경과 시간 0도 그대로 표시했다. |
| 범위와 번호 | exec_stored_procedure_plan은 문장 6개 및 QueryPlan 4개를 가진다. 네 루트의 NodeId가 모두 0이어도 문장·계획 키를 사용해 분리했다. |

공개 자료에서 커서 Operation 안의 여러 QueryPlan, 독립적인 스칼라 서브쿼리 RelOp 래퍼, 다중 Batch를 확인할 수 있는 표본은 확보하지 못했다. 해당 항목은 기존 합성 계층·스칼라·커서 Fixture 및 테스트가 담당한다. 인식할 수 없는 새 XSD 구조와 InternalInfo 등의 내부 페이로드는 알려진 범위 밖이다.

## 연산자 대응 정답과 결과

Microsoft가 제공한 Slow/Fast 쌍을 사용했다. 각 계획의 StatementText와 QueryHash가 달라 앱에서 후 문장을 직접 선택했다. 수동 정답은 계획의 접근·계산 역할을 검토한 결과이며 전체 쿼리 의미 동등성에 대한 판정은 별도 검증이 필요하다.

| 라벨 | Microsoft 쌍의 전→후 NodeId |
| --- | --- |
| Confirmed Match, 접근 역할 8쌍 | 3→2, 12→15, 19→58, 26→37, 35→42, 43→50, 52→27, 61→21 |
| Confirmed Match, 계산 역할 8쌍 | 2→1, 11→14, 18→57, 25→36, 34→41, 42→49, 51→26, 60→20 |
| Confirmed Non-Match, 서로 다른 개체 8쌍 | 3→15, 12→58, 19→37, 26→42, 35→50, 43→27, 52→21, 61→2 |
| Ambiguous, 역할 또는 경계 이동 10쌍 | 0→0, 7→6, 8→12, 9→13, 16→19, 23→34, 30→25, 31→25, 32→33, 72→8 |
| Unreviewed | 가능한 34×27 조합 중 나머지 884쌍 |

접근 정답은 동일한 개체·별칭·인덱스, 같은 순서의 출력 컬럼, 단일 접근 역할을 XML에서 대조했다. 계산 정답은 이에 대응하는 접근 노드의 바로 위에 있는 계산으로, 동일한 출력과 DefinedValues가 기록된 경우다. 루트의 JOIN 변경, Spool 이동, 조건 위치가 바뀐 전 72→후 8 등은 근거가 부족해 Ambiguous로 뒀다.

| 지표 | 실제 공개 비교 쌍 | 합성 matching-before/after 쌍 |
| --- | ---: | ---: |
| Confirmed Match / Confirmed Non-Match | 16 / 8 | 2 / 2 |
| TP / FP / FN | 8 / 0 / 8 | 1 / 0 / 1 |
| Precision, TP ÷ (TP+FP) | 8/8 (100%) | 1/1 (100%) |
| Recall, TP ÷ (TP+FN) | 8/16 (50%) | 1/2 (50%) |
| False Positive Rate, FP ÷ 확인한 비대응 쌍 | 0/8 (0%) | 0/2 (0%) |
| 대응 불확실 노드 / 전후 노드 합계 | 18/61 (29.5%) | 4/6 (66.7%) |
| 전용 / 신규 노드 | 17 / 10 | 0 / 0 |
| Ambiguous / Unreviewed 쌍 | 10 / 884 | 1 / 4 |

TP와 FP는 자동 후보 중 각각 Confirmed Match, Confirmed Non-Match에 속한 쌍이다. FN은 자동 후보에서 누락된 Confirmed Match다. Precision, Recall과 False Positive Rate의 분모에서 Ambiguous와 Unreviewed를 제외했다. 두 표본에서 이 두 라벨에 속한 자동 후보는 없었다. 대응 불확실 비율은 쌍 정확도 대신 UI의 노드 상태를 측정한다. 실제 쌍의 불확실·전용·신규 노드 45개는 수동 검토 대상이다. 합성 쌍의 정답은 People 스캔 3→7 및 Orders 접근 역할 7→3이고, 비대응은 3→3과 7→7이다. JOIN 10→10은 보류한 사례다.

실제 Microsoft 파일의 자기 비교는 34/34와 27/27 후보가 각각 원본에서 같은 XML 위치를 가리켰다. 반복 접근이 있는 공개 self-join 표본의 자기 비교에서는 반복 스캔 네 항목(양쪽 두 개씩)을 보류했다. 자기 비교는 동일 파일 대조 검증으로, 변경된 두 계획의 정확도 점수에 포함하지 않았다.

NodeId 변경, 같은 개체·인덱스 반복, Scan→Seek, JOIN 유형 및 입력 순서 변경, 부모·자식 변경, 일대다·다대일, 조건 또는 출력의 차이, 개체와 조건 누락, 같은 근거 반복은 합성 회귀에서도 확인했다. 실제 쌍에서 누락된 계산 8쌍의 경우 조건이 기록되지 않았고, 이전 문맥과 달라져 후보로 올리지 않는 기존 정책을 유지했다. 소수의 출처와 수동 표본에 한정된 측정이므로 수치를 일반적인 운영 계획에 적용할 수 없다.

## 결함 및 수정

- **Operator Matching Bug**. 공개 Slow 3번과 Fast 2번 연산자는 출력 컬럼이 같았다. 그러나 비교 경로가 보존한 들여쓰기에서 OutputList의 직렬화 길이가 435자와 423자로 달라, 이전 구현은 둘을 서로 다른 출력으로 분류했다. 기존 기준점에서 실제 쌍의 후보는 0개였고, 확인된 16쌍이 모두 누락됐다. 신규 xUnit 테스트에서 동일한 출력과 조건을 다른 깊이의 들여쓰기로 작성해 이 실패를 재현했다. 비교용 XML 트리를 읽을 때 무의미한 공백 노드를 제외하여, 수정 후 확인된 접근 8쌍을 후보로 제시했다. 요소 순서·속성·리터럴·유의미한 텍스트는 유지한다. 출력과 Predicate가 실제로 달라지면 보류하는 Vitest 회귀 2개도 추가했다.
- **Known Limitation**. UTF-8 바이트와 UTF-16 선언이 충돌한 공개 원본 3개는 암묵적으로 복구하지 않고 형식 오류를 반환한다. 이 파일은 명시적으로 인코딩을 맞춘 로컬 사본으로 검증했다. 두 계획의 스레드와 실제 행 수가 같아도 수집 조건이나 단일 논리 작업이 증명되지는 않는다.
- **Known Limitation**. 현재 후보 정책은 계산식·JOIN·입력 역할의 의미 정규화를 수행하지 않는다. 보류 원인을 해소하려면 조건과 문맥이 독립적으로 확인된 전후 계획이 추가로 필요하다. 검증 범위에서 별도 파싱, 카운터 집계 및 UI 표시 결함은 발견되지 않았다.

## 빌드, 회귀 및 성능

Phase 6-B의 xUnit 262개와 Vitest 66개를 유지했다. xUnit 1개와 Vitest 2개를 추가해 **xUnit 263개, Vitest 68개, 총 331개**가 통과했다. 루트에서 솔루션의 dotnet build 및 dotnet test, frontend에서 npm run build 및 npm run test를 실행했다. 기존 Vite 번들 크기 경고가 있었고 빌드는 통과했다.

Chrome 157에서 공개 병렬 계획 업로드와 6노드 그래프, 공개 프로시저 계획의 6개 문장 탐색, Microsoft 쌍의 수동 문장 대응, 34/27노드 그래프, Scan 후보 강조와 JOIN 실측 비교 보류를 확인했다. 이전 SQL 진단, SQL-계획 연결, 파일 오류, 그래프 조작 및 비교 상태의 브라우저 회귀도 통과했다.

| 자료 | 계획당 또는 전/후 노드 | 후보 / 불확실 노드 | 후보 계산 | 비교 영역 표시 | 양쪽 그래프 선택 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 합성 | 10 | 5 / 10 | 0.023 ms | 26.4 ms | 25.3 ms |
| 합성 | 100 | 92 / 16 | 0.290 ms | 19.6 ms | 18.1 ms |
| 합성 | 500 | 490 / 20 | 0.875 ms | 39.5 ms | 36.8 ms |
| Microsoft 공개 쌍 | 34 / 27 | 8 / 18 | 0.058 ms | 28.1 ms | 16.4 ms |

Windows, Ryzen 5 5600, Chrome 157.0.8103.79 헤드리스, 1440×900에서 1회 예열 후 3회 측정한 중앙값이다. 후보 계산은 매 회 순수 매칭 함수 100번의 평균이다. 비교 영역 표시는 합성 계획에서 API 응답 완료부터, 수동 선택이 필요한 공개 쌍에서는 후 문장 선택부터, 요약이 반영된 뒤 두 번째 프레임까지 측정했다. 선택 반응은 후보 버튼 실행부터 양쪽 그래프 강조가 반영된 뒤 두 번째 프레임까지다. 이 값은 브라우저 처리 시간이다.

## SSMS 대조, 실무 체크리스트 및 후속 범위

SSMS가 설치되어 있음을 확인했다. 별도 창에서 공개 파일을 열려는 중 컴퓨터 사용이 중단되어, SSMS 화면에서 계획이나 수치를 직접 대조하지 못했다. 검증은 독립 XPath, 공식 XSD와 로컬 API·Chrome으로 수행했다.

1. 보관된 비식별 전후 파일과 수집 조건을 준비한다. 쿼리 역할, 데이터 규모, 파라미터, SQL Server Build, 호환성 수준, 세션 설정과 반복 실행 횟수를 비교한다.
2. SSMS에서 파일을 로컬로 열고 계획의 빈 영역에서 **Compare Showplan**을 선택한다. 두 계획의 Statement, QueryPlan, 연산자 유형·NodeId와 부모·자식 순서를 앱 화면과 비교한다.
3. 같은 개체를 여러 번 읽는 노드는 별칭, 인덱스, Predicate, Output List, 조인 입력 역할까지 확인한다. SSMS 강조와 후보가 다르면 양쪽에서 사용 가능한 XML 근거를 비교한다.
4. Actual Rows, Actual Executions, 작업자별 집계, Warning 및 Missing Index를 대조한다. CPU와 경과 시간은 수집 조건이 확인된 별도 검증에서만 해석한다.
5. 후속 단계에는 동일 수집 조건의 전후 쌍, 커서 및 다중 QueryPlan, 스칼라 서브쿼리, 실제 분할·통합 계획을 추가한다. 확인 가능한 역할을 먼저 라벨링한 뒤 현재 8개의 계산 역할 누락과 반복 접근 보류를 같은 방법으로 재평가한다. [Microsoft SSMS 비교 절차](https://learn.microsoft.com/en-us/sql/relational-databases/performance/compare-execution-plans)
