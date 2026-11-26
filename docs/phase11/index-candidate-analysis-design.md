# Phase 11-A 인덱스 설계 후보 분석

Phase 10-C 기준 커밋 `3fad8e4d7e75ca5ba5a79b616cadc96ba2ace101`에서 빌드와 고유 테스트 734개를 다시 확인했다. Phase 11-A는 검토용 인덱스 설계와 구문 검증을 로컬 파일 분석에 추가한다. 인덱스 적합성과 성능 효과는 스키마·워크로드와 실제 전후 측정을 바탕으로 확인한다.

## XML 구성과 영향도

기존 `ShowplanParser`가 같은 XML 트리에서 각 `QueryPlan/MissingIndexes/MissingIndexGroup/MissingIndex/ColumnGroup/Column`을 순서대로 읽는다. QueryPlan, 그룹, 제안 식별자는 파일 세션 안의 경로 번호다. 기존 Statement별 제안 목록과 Equality·Inequality·Include 배열을 유지하고, 원본 그룹과 제안 개수, 역할 순서, Column.Name과 ColumnId 기록을 추가했다. SQL Server 2012 및 2022 XSD에서 `Impact`는 그룹 속성이고, `ColumnId`는 int다. 사용법이 미지원이면 컬럼 기록을 유지한 채 역할 해석과 DDL을 보류한다. 불완전한 XML의 누락값과 빈 그룹도 다른 원본 제안에서 분리한다. [Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/)

`Impact`는 유효한 0–100 범위만 숫자로 표시하고 미기록·비정상 값을 구분한다. 동일 그룹의 여러 제안에는 같은 그룹 추정치가 보인다. 화면과 보고서는 그룹별 값 또는 유효 그룹의 범위를 표시한다. 이 값은 옵티마이저의 컴파일 시 추정이며 실제 시간·CPU·워크로드 절감을 계산할 수 있는 값은 아니다. [Missing Index 제한](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/tune-nonclustered-missing-index-suggestions)

## 개체 식별과 구성 비교

같은 파일에서 확인된 Database·Schema·Table 세 부분을 함께 비교한다. 각 부분을 독립 식별자로 읽으며 괄호, 이중 닫는 괄호, 예약어, 공백·Unicode와 식별자 내부의 점을 처리한다. 문자열 비교는 대소문자와 Unicode를 보존한다. Collation과 실제 데이터베이스를 알 수 없으므로 이름 대소문자나 정규화 형태를 통합하지 않는다. 식별자 일부가 없거나 잘못된 인용이 있으면 그룹화와 초안을 보류한다.

동일 구성은 대상과 Equality·Inequality·Include의 역할별 컬럼 집합을 사용한다. 원본 제안 수와 그룹, Impact, 컬럼 순서는 그대로 남긴다. 서로 다른 Key 순서의 검토용 구성은 별도 비교 변형이다. INCLUDE 순서만 바뀐 동일 구성은 같은 비교 변형으로 묶는다.

| 관측한 관계 | 검토 기준 |
| --- | --- |
| INCLUDE 포함 | 같은 순서·역할의 Key와 엄격한 INCLUDE 부분집합 |
| Key 순서 다름 | 같은 Key 컬럼 집합·역할, 다른 검토용 순서 |
| Key 접두부 | 역할이 충돌하지 않고 검토용 Key 순서의 앞부분이 일치 |
| Key 일부 겹침 | 일부 Key가 일치하고 두 구성이 다름 |
| 역할 차이 | 동일 컬럼이 각 제안에서 서로 다른 역할 |

한 쌍의 가장 직접적인 관계를 분류한다. 제안 간 구조적 유사성으로 실제 DB의 중복·대체 여부를 판단할 수 없다. Key나 INCLUDE를 자동 합집합으로 합치지 않는다. 같은 대상의 고유 구성 변형끼리만 대조하며 대상별 5,000쌍, 전체 20,000쌍으로 비교량을 제한한다. 원본과 집계는 유지하고 미검토 쌍을 표시한다. 관계 상세는 처음 500개 범위에서 페이지로 보여 준다.

## 접근 근거와 병목 후보

기존 Lookup·Scan·Seek 분류를 재사용한다. 같은 QueryPlan에서 직접 `IndexScan` 또는 `TableScan` 본문의 Object가 하나이며 세 대상 식별자가 정확히 일치하면 제안과 연결한다. 다른 서버 표식, 일부 누락, 이름 대소문자 또는 복수 Object가 있으면 직접 연결을 보류한다. NodeId가 같거나 같은 테이블을 여러 번 읽더라도 RelOp는 개별 항목이다. 동일 개체 접근은 해결책이나 인과 관계를 확정하는 근거가 아니다.

직접 OutputList, 접근 본문의 잔여 Predicate, SeekPredicates의 RangeColumns와 IsNotNull을 각각 처리한다. ColumnReference의 완전한 개체·별칭을 확인해 같은 개체, 다른 개체·별칭, 바인딩 미확인, 계산·변환으로 집계한다. 대응 제안에 같은 ColumnId가 있는 경우에만 연결 ID를 보여 준다. Subquery·다른 RelOp, 내부 Expr·파라미터, 함수, 변환, 복합 논리는 Key 추론에서 제외하거나 구조적 참고로 표시한다. Seek의 RangeExpressions, XML ScalarString, 파라미터와 Predicate 원문은 새 모델로 전달하지 않는다. 사용 인덱스와 별칭은 기록 존재 여부를 보여 준다. 실제 이름과 인덱스 전체 정의는 새 접근 응답에 포함하지 않는다.

실행 횟수·읽기·행 차이와 비교 순위는 Phase 10-C를 재사용한다. UINT64 원본 문자열과 0을 유지하고 병렬·누락은 기존 기준으로 보류한다. PLAN005와 Nested Loops 하위 입력, PLAN001·003·006 등 같은 연산자에 실제 기록된 근거를 함께 확인할 수 있다. 병목 후보에서 접근 상세로 이동하고, 접근 상세에서 기존 그래프 또는 500노드 초과 목록으로 이동한다. 동일 Statement로 연결된 SQL002·007·009·010은 독립적인 정적 검토 근거다. OutputList는 검토 자료로 사용하며 인덱스 INCLUDE로 자동 채우지 않는다.

## 검토용 CREATE NONCLUSTERED INDEX

`POST /api/execution-plan/index-draft`는 사용자가 버튼을 눌렀을 때만 같은 출처의 로컬 API로 제안 한 건을 전달한다. 최대 1 MiB와 JSON 깊이 10으로 제한한다. 준비 검증과 초안 생성에는 같은 C# 입력 검사 규칙을 적용한다. 임시 테이블이나 테이블 변수의 DDL은 보류한다.

1. 대상 세 부분과 지원되는 역할을 확인한다. Key가 한 개 이상 있어야 한다.
2. Equality를 먼저, Inequality를 다음에 두고 각 역할 안의 XML 순서를 보존한다. INCLUDE를 별도로 표시한다. 그룹 안의 정확한 중복은 횟수와 원본을 유지하고 초안에서만 한 번 쓴다. 역할·대소문자·ColumnId 충돌은 보류한다.
3. 제어 문자와 Unicode 형식 제어, 여러 문장 구분자, 주석 구분자, 불명확한 인용을 검사한다. 각 식별자를 괄호로 인용하며 내부 닫는 괄호는 이중 처리한다.
4. 인덱스명은 대상과 정규화한 구성에서 파생한 검토용 이름이다. 대상은 2부분 `[schema].[table]`로 표시한다. 데이터베이스는 별도 화면에서 확인하고 USE는 포함하지 않는다.
5. SQL Server 2016–2025로 해석한 13–17.x Build는 최대 Key 32개, 이전·미확인 버전은 보수적으로 16개를 사용한다. INCLUDE에는 분석기의 보수적 상한 1,023개를 적용한다. 900/1,700바이트 한도와 허용 자료형·계산 열·FK·PK·UNIQUE·저장 방식·권한 조건은 실제 스키마를 확인해야 한다.
6. 기존 T-SQL 160 ScriptDom으로 다시 파싱한다. 하나의 Batch와 단일 `CreateIndexStatement`, 비클러스터형·비고유, 대상·Key·INCLUDE가 의도한 식별자와 일치하며 옵션·필터·파일그룹이 없는 경우에만 SQL을 반환한다.

초안은 구문 검증까지만 수행한다. UI에서 대상 DB와 자료형, 기존 인덱스, 이름 충돌 및 권한 미확인을 표시한다. 사용자 복사는 로컬 클립보드로 전달하며 Monaco 원본 SQL은 편집 가능한 현재 상태를 유지한다. 검토 가이드는 데이터와 선택도, 기존 인덱스의 Key 순서·INCLUDE·필터, 쓰기·잠금·저장 공간, 전후 결과 동등성 및 반복 측정을 포함한다. [CREATE INDEX](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-index-transact-sql) · [INCLUDE 컬럼](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-indexes-with-included-columns) · [인덱스 설계](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-index-design-guide) · [Missing Index 컬럼 분류](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-missing-index-columns-transact-sql)

## 화면·전후 비교·저장

**인덱스 설계 분석**은 필요할 때 실행한다. 원본 제안, 유사 관계, 접근 목록은 한 번에 20개를 그리고 열린 항목만 상세를 렌더링한다. 대상, 제안 유형, 동일 구성, Lookup, Impact 정렬을 선택할 수 있다. 기존 원본 참고 항목도 20개씩 표시한다. 사용자가 파일이나 프로젝트를 교체하면 화면과 진행 중인 초안 요청이 무효화된다. 비교 가능한 RelOp의 읽기량 변화는 기존 사용자 확인 대응과 병목 비교 조건을 따른다.

**전후 인덱스 설계 분석**은 선택 QueryPlan별 제안·동일 구성·접근 건수와 새로 기록되거나 이후 미기록된 구성, 양쪽의 유사 구성 건수를 보여 준다. 파일이 다르면 실제 DB 환경의 동일성은 미확인이다. Missing Index 제안이나 Lookup 기록이 없어졌을 때는 후속 계획의 기록 상태로 해석한다. **SSMS 통합 분석**은 사용자 확인 관계와 별도 IO/TIME 중앙값·표본을 유지하며 선택 QueryPlan의 제안과 Lookup, 사용 인덱스 속성 존재 여부 및 실행 횟수를 함께 보여 준다. 계획 및 SSMS 범위의 읽기량은 각각 표시한다.

Markdown·HTML과 프로젝트는 필터·페이지와 무관한 전체 건수, 관계 및 보류 코드를 담는다. 보고서에 원본 개체·컬럼·Predicate·파라미터·파일 경로·생성 SQL을 자동 포함하지 않는다. 기존 Missing Index의 원본 이름은 로컬 파일 분석 UI에서만 사용한다. 초안 응답은 명시적 생성에만 반환되며 영구 저장하거나 로그에 기록하지 않는다. 기존 V1/V2와 128 KiB 한도를 유지하고, 추가 요약은 복원 시 이전 스냅샷으로 표시한다. 일부 구버전 앱은 새 선택 필드가 포함된 파일을 열 수 없다. DTD·외부 엔터티·XML 크기와 깊이 제한은 기존 값이다. 로컬 분석에는 SQL 실행, DB 연결 및 인덱스 적용 경로가 없다.

## 독립 검증 및 재현

공개 Showplan 10개와 합성 파일 6개를 기존 SQL Server 2012/2022 XSD 검증기에 넣었다. namespace-aware XPath로 모든 QueryPlan의 그룹·제안·Impact, Database·Schema·Table, 역할과 ColumnId·컬럼 순서를 각각 대조했다. 공개 원본에서 그룹 3개와 제안 3개, 신규 합성 파일에서 그룹 5개와 제안 9개를 확인했다. 합성 정답으로 동일 구성, INCLUDE 포함, Key 순서와 접두부, 역할 충돌, 같은 대상·다른 별칭·서로 다른 계획, UInt64와 보류를 검증한다. ScriptDom AST 기대값은 생성기와 별도의 테스트에서 확인한다.

Windows 로컬 Release 패키지와 실제 Chrome에서 파일 업로드, 360px, 키보드, 필터·페이지, DDL 복사, SQL 원본 유지, 501노드 목록, SSMS, 보고서와 복원, 지연 응답, 외부 요청 제한을 검사한다. `frontend`에서 `SQL_TUNING_E2E_WINDOWS_EXE`를 로컬 Release 패키지로 설정하고 반복 측정을 실행한다. 산출물은 Git에서 제외된 경로에 둔다.

```powershell
npm run test:e2e
npm run test:windows-package
node e2e/measure-index-performance.mjs $output
node e2e/measure-finding-performance.mjs $regression $baseline
```

## 결과와 성능

Windows에서 .NET 빌드, 프런트엔드 타입 검사·프로덕션 빌드, xUnit 503개, Vitest 233개, Chrome 43개와 Windows 호스트 4개를 확인했다. 기존 734개와 신규 49개로 고유 783개다. 최종 실행의 실패·취소·건너뜀은 0개다. Vite는 기존 번들 크기 경고를 표시했다.

Chrome 158.0.8127.88 headless와 Node 24.22.3에서 측정했다. Chrome 최초 화면은 360×850에서 업로드가 끝난 후 키보드로 분석을 열어 DOM과 두 프레임이 준비될 때까지다. 브라우저 수치는 1회 워밍업 후 3회 중앙값 및 범위다. 코어와 API 수치는 3회 워밍업 후 15회 중앙값 및 범위다. API에는 루프백 송수신과 JSON 디코딩이 포함된다.

| 제안 / 노드 / 문장 | XML 크기 | 최초 화면 중앙값 [최소–최대] | 그룹화·관계·연결 중앙값 [최소–최대] |
| --- | ---: | ---: | ---: |
| 10 / 10 / 1 | 12,538 B | 85.1 [65.2–100.7] ms | 0.114 [0.083–0.168] ms |
| 50 / 100 / 5 | 93,961 B | 83.2 [81.8–83.7] ms | 1.430 [0.691–6.264] ms |
| 100 / 100 / 5, 대상 분산 | 104,406 B | 83.2 [83.1–83.4] ms | 0.416 [0.400–0.525] ms |
| 500 / 500 / 5, 단일 대상 | 442,788 B | 99.6 [79.7–100.3] ms | 5.468 [3.396–17.166] ms |
| 500 / 501 / 1, 대상 분산 | 429,479 B | 99.8 [99.7–133.6] ms | 3.202 [2.258–15.777] ms |

단일 대상 500개는 원본 500개와 고유 구성 500개를 보존했다. 5,000쌍의 관계를 집계하고 119,750쌍을 비교 범위 밖으로 표시했다. 분산 500개는 대상 간 비교가 0개였다. 단일 대상의 400회 CPU 표본 평균은 원본·대상 식별 1.642ms, Key 구성 변형 0.238ms, 관계 판정 1.738ms다. 나머지 시간에는 범위 인덱싱·연산자 연결 등이 포함된다. 500개 집중 입력의 API 왕복 중앙값은 52.472ms, 검토용 SQL 생성·ScriptDom API 왕복 중앙값은 0.820ms였다. 후자의 15회 범위는 0.609–4.572ms다.

501노드 Chrome 흐름의 단회 측정은 필터 49.9ms, 페이지 67.0ms, 상세 열기 66.9ms, SQL 생성 표시 66.9ms, 목록을 통한 연산자 이동 90.5ms, 보고서 미리보기 94.4ms였다. 이번 측정에서 신규 인덱스 화면과 주요 상호작용은 목표를 충족했다.

### 기존 경로와 파서 대조

같은 Release 설정과 합성 파일로 PowerShell에서 순수 파싱을 10회 워밍업 후 41회 측정했다. 500개 제안·500노드의 중앙값은 10-C 22.685ms [17.671–30.187], 11-A 23.737ms [19.749–31.848]였다. 별도 동일 입력에서 11-A의 그룹·제안 추출 중앙값은 2.205ms [2.045–3.975], 구조 확인·접근 연결은 1.553ms [1.403–2.438]였다. 두 값은 이미 파싱한 XML에 리플렉션 호출을 포함해 측정한 값이다.

기존 진단 성능은 360×850의 같은 Chrome에서 2회 워밍업 후 5회 중앙값을 비교했다. SQL 196,000자·1,088개를 포함한 각 SQL 입력의 API 응답 해시와 진단 건수가 일치했다. 2,000개 PLAN은 두 버전 모두 30장씩 표시했다. Chrome의 업로드 및 프레임 비용을 포함한 수치다.

| 경로 | Phase 10-C | Phase 11-A |
| --- | ---: | ---: |
| SQL 1,088개 최초 표시 | 155.41ms | 152.97ms |
| Monaco 위치 강조 | 44.84ms | 45.27ms |
| 대형 SQL 보고서 미리보기 | 63.63ms | 63.76ms |
| PLAN 2,000개 최초 표시 | 295.39ms | 236.50ms |
| PLAN 520개 최초 표시 · 별도 E2E | 167.3ms | 182.6ms |
| PLAN 520개 보고서 미리보기 · E2E 단회 | 166.6ms | 166.5ms |
| 500노드 기존 병목 그래프 최초 이동 · E2E 단회 | 218.1ms | 219.5ms |

별도 E2E의 520건 최초 표시는 이번 측정에서 15.3ms 늘었다. 해당 보고서와 그래프 최초 이동은 비슷했다. 2,000건 최초 표시의 분포는 10-C 237.5–533.7ms와 11-A 204.5–444.2ms로 겹친다. 기존 그래프 최초 이동은 여전히 100ms를 넘었다.

## 변경 파일

- 파서·로컬 API · `backend/SqlTuningLab.Core/ExecutionPlans/{PlanAnalysis,ShowplanParser,IndexQueryEvidence,IndexDraftService}.cs`, `backend/SqlTuningLab.Api/{Program,IndexDraftEndpoint}.cs`
- 분석·화면 · `frontend/src/{indexAnalysis,indexComparison}.ts`, `frontend/src/api/executionPlanApi.ts`, `frontend/src/components/{IndexReviewPanel,MissingIndexRecords,ExecutionPlanPanel,BottleneckPanel,PlanComparisonPanel,TuningReportPanel}.tsx`, `frontend/src/styles.css`
- 보고·프로젝트·SSMS · `frontend/src/report/{indexReport,reportSources,planStatisticsReport,snapshotReport}.ts`, `frontend/src/project/{analysisSnapshot,localProject}.ts`, `frontend/src/statistics/planStatistics.ts`
- 검증과 문서 · `backend/SqlTuningLab.Tests/IndexCandidateTests.cs`, `backend/SqlTuningLab.Tests/Fixtures/Showplan/index-candidates-2022.sqlplan`, `frontend/src/indexAnalysis.test.ts`, `frontend/e2e/{workflow,index-workflow,measure-index-performance}.mjs`, `scripts/verify-advanced-plan-golden.ps1`, `.gitignore`, `README.md`, 이 문서.

## Phase 11-B 및 스키마 기반 분석 인계

Phase 11-B는 ScriptDom의 저장 프로시저·Statement AST를 출발점으로 테이블 참조와 임시 테이블·테이블 변수를 범위별로 식별해야 한다. WHILE·CURSOR 및 반복 조회는 서로 다른 실행 경로에 적용될 수 있다. 동적 SQL은 텍스트와 정적 AST의 확인 범위를 표시하고, 분석 가능한 경우와 바인딩 불명확한 경우를 나눈다. 트랜잭션, 분기, 데이터 흐름과 SQL 원문 보호의 경계를 먼저 정한다.

스키마 기반 인덱스 분석에는 실제 테이블 컬럼·자료형·Key 바이트, PK·UNIQUE, 기존 인덱스 방향 및 INCLUDE·필터가 필요하다. XML의 원본 제안과 접근 근거를 입력으로 이용하고 스키마가 확인된 경우에만 중복·접두부·커버링 여부를 평가한다. 기존 인덱스 수정 및 채택은 쓰기 비용과 전체 워크로드의 독립 검증을 거친다.
