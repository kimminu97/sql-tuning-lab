# Phase 10-A 검색 조건 정적 진단

SQL009~011은 검색 조건에서 NULL 처리, 컬럼 연산, 선택적 필터를 찾아 검토 위치와 확인 절차를 제공한다. 세 규칙의 심각도는 `info`이고, 진단과 보고서에는 **미측정**을 표시한다. CPU·경과시간·논리적 읽기는 사용자가 수집한 실측 자료로 별도 대조한다. [SQL Server CPU 문제 조사 절차](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-high-cpu-usage-issues)

## 규칙별 탐지 정책

| 규칙 | 지원 형태 | 제외 범위 |
| --- | --- | --- |
| SQL009 | SELECT WHERE와 qualified JOIN ON의 비교 양쪽에서 첫 인수가 직접 컬럼인 `ISNULL` 또는 `COALESCE`. 괄호로 감싼 컬럼, 지원 연산에 포함된 함수, 리터럴·변수·부호 있는 숫자로 된 COALESCE 대체 인수 여러 개 지원 | 단순 IS NULL, 변수·리터럴이 첫 인수인 호출, 스키마 한정 또는 인용된 함수명, COALESCE의 추가 컬럼·복합식, 임의 함수·CAST·CASE 내부, SELECT 목록 |
| SQL010 | 같은 비교 범위에서 컬럼 또는 지원 NULL 처리식이 포함된 `+`, `-`, `*`, `/`, `%`. 직접 컬럼과 상수·변수·컬럼의 연산, 괄호·부호·중첩 연산 지원 | 상수·변수만 연산, 컬럼만 직접 비교, 비트 연산, CASE·CAST·임의 함수 내부, 스칼라 서브쿼리의 투영, SELECT 목록 |
| SQL011 | SELECT WHERE에서 두 분기 OR. 한쪽은 변수 IS NULL 또는 변수와 리터럴 `0`·`''`·`N''`의 등호 비교, 다른 쪽은 같은 변수와 직접 컬럼의 등호 비교. 분기 순서·등호 양쪽·괄호 허용 | JOIN ON, NOT 아래, 다른 변수, 대소문자 표기가 다른 변수, 컬럼 IS NULL, 부등호·LIKE, 3분기 이상인 같은 OR 그룹, 분기 내 AND, 다른 센티널, 복합식 |

`ISNULL`은 ScriptDom의 스키마 한정 없는 `FunctionCall`, `COALESCE`는 `CoalesceExpression`을 확인한다. 두 식의 반환 자료형과 NULL 허용 여부는 다를 수 있다. ISNULL은 첫 인수의 형식으로 대체값을 변환하면서 잘릴 수 있으며, COALESCE는 형식 우선순위와 다시 평가될 수 있는 인수도 고려해야 한다. 실제 NULL 빈도와 대체값 의미를 확인하고 계산 열·인덱스, 실제 Predicate 및 Seek Predicate와 함께 검토한다. [ISNULL](https://learn.microsoft.com/en-us/sql/t-sql/functions/isnull-transact-sql) · [COALESCE](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/coalesce-transact-sql) · [데이터 형식 우선순위](https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-type-precedence-transact-sql)

SQL010은 ScriptDom `BinaryExpression`의 Add·Subtract·Multiply·Divide·Modulo를 검사하고 비교 피연산자별 가장 바깥 연산 하나를 표시한다. `+`는 자료형에 따라 문자열 연결일 수 있다. 결과 형식, 암시적 변환, 정밀도·스케일, 정수 나눗셈·반올림, NULL, 오버플로 및 0으로 나누기를 검토한다. 예를 들어 컬럼의 더하기를 반대쪽 빼기로 옮기면 계산 경계와 형변환 순서가 달라질 수 있다. [연산자 우선순위](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/operator-precedence-transact-sql)

SQL011의 `Finding.patternKind`는 `nullOptionalPredicate` 또는 `sentinelOptionalPredicate`다. 기존 규칙에는 필드를 생략한다. 변수 이름은 `VariableReference.Name`의 정확한 서수 일치로 비교한다. 데이터베이스 콜레이션 및 변수 바인딩은 추정하지 않는다. 별도 괄호가 있는 두 분기는 더 긴 OR 안에서도 독립적으로 검사한다. 변수 상태별 결과 범위·선택도와 실제 계획을 확인한다. IF 분기·매개변수화된 동적 SQL·재컴파일을 검토할 때 반환 결과, 안전한 파라미터 바인딩 및 컴파일 비용을 각각 검증한다.

## SQL Server 2025 OPPO

Optional Parameter Plan Optimization은 SQL Server 2025와 호환성 수준 170, 켜진 `OPTIONAL_PARAMETER_OPTIMIZATION` 설정이 관련된다. 적격 쿼리에서는 Dispatcher Plan이 파라미터의 NULL 상태 등에 따라 Query Variant를 선택할 수 있다. 로컬 변수, 자동 매개변수화, `OPTION(RECOMPILE)`, `ANSI_NULLS OFF` 등에는 적용 제한이 있다. 센티널형은 별도로 검토한다. SQL011로 서버 버전이나 설정, OPPO 실제 적용, PSP 적용 또는 파라미터 스니핑을 판정할 수 없다. [OPPO 요건·제외 조건 및 Showplan 예](https://learn.microsoft.com/en-us/sql/relational-databases/performance/optional-parameter-optimization) · [Parameter Sensitive Plan Optimization](https://learn.microsoft.com/en-us/sql/relational-databases/performance/parameter-sensitive-plan-optimization)

## AST, 위치, 중복 정책

ScriptDom 170.128.0의 `TSql160Parser`와 한 신규 방문자를 사용한다. `QuerySpecification`이 소유하는 `WhereClause`와 `QualifiedJoin.SearchCondition`에서 논리 트리와 직접 비교를 검사한다. SELECT WHERE의 소유권은 서브쿼리·CTE·UNION·프로시저·GO의 개별 SELECT마다 확인한다. DML WHERE 및 MERGE의 직접 ON, HAVING, BETWEEN, IN, LIKE, 문자열 안의 동적 SQL은 세 규칙의 비교 범위 밖이다. ANSI 설정·스키마·인덱스는 입력 AST로 판단할 수 없다. [ScriptDom](https://learn.microsoft.com/en-us/dotnet/api/microsoft.sqlserver.transactsql.scriptdom)

SQL009는 함수 호출, SQL010은 대표 이항 연산, SQL011은 OR 식의 내부 범위를 선택한다. 정적 규칙의 기존 좌표 계약대로 1부터 시작하는 행·UTF-16 열을 사용하고 끝 좌표는 제외한다. 같은 함수가 SQL010 대표식 안에 있으면 SQL009와 SQL010을 각각 표시할 수 있다. SQL002의 WHERE 함수·형변환과 SQL007·008의 명시적 형변환, SQL005의 다수 OR는 각각 기존 기준을 유지한다. 예를 들어 하나의 SELECT에서 YEAR의 SQL002, 다수 OR의 SQL005와 별도 선택적 OR의 SQL011이 함께 표시된다.

세 규칙은 기존 개선 가이드 모델을 사용한다. 자료형, 평가 순서, NULL과 대체값의 의미, 조회 범위와 버전별 최적화가 입력에 없으므로 후보 SQL을 생성하지 않는다. 카드에서 **관련 실행계획 열기**를 선택하면 연결된 문장으로 이동한다. 실제 계획의 Scan·Seek, 조건, 행 수, 실행 횟수와 PLAN001~003은 독립 근거로 검토한다. 정적 구문 위치만으로 특정 연산의 원인이나 성능 개선 여부를 판정할 수 없다.

## 보고서와 프로젝트 복원

Markdown·HTML은 규칙 ID, 건수, 검토 가이드, 미측정 상태와 자동·사용자 지정·미연결 건수를 내보낸다. 연결 정보는 문장 단위 집계다. 원본 SQL, 파라미터명·값, 센티널 표기, 내부 문장 키는 내보내지 않는다. JSON V1/V2는 규칙 ID와 건수를 저장하고 복원된 결과를 **이전 분석 스냅샷**으로 표시한다. 이전 버전의 앱에서 SQL009~011이 포함된 스냅샷을 열면 기존 allowlist에 의해 거부될 수 있다. SQL 원문과 Showplan은 로컬 분석 요청에 쓰며 로그와 다운로드에는 포함하지 않는다.

## 독립 Golden 정답

T01~T38의 단독 판정 사례와 T39의 혼합 사례로 함수·연산·OR 그룹의 위치와 기준을 고정했다. 기대 탐지는 규칙 ID와 입력 토큰의 UTF-16 범위별로 대조한다. TP·FP·FN의 단위는 개별 진단이다. TN은 진단이 없어야 하는 지원 범위의 사례·규칙 쌍이다. 미지원으로 분류한 사례는 미탐지 계약을 별도로 확인하며 정확도 분모에서 제외한다. [Golden 정답표](../../backend/SqlTuningLab.Tests/Fixtures/Golden/search-predicates.json)

| 규칙 | TP | FP | FN | TN | 미지원 사례 | Precision | Recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SQL009 | 13 | 0 | 0 | 4 | 2 | 100% | 100% |
| SQL010 | 16 | 0 | 0 | 3 | 1 | 100% | 100% |
| SQL011 | 13 | 0 | 0 | 5 | 2 | 100% | 100% |

Precision은 TP ÷ (TP + FP), Recall은 TP ÷ (TP + FN)으로 계산했다. 이 값은 독립 합성 표본에 한정된다. 구문을 좁게 유지한 결과 스키마 한정 호출, 투영, 서로 다른 변수, 그룹 경계나 타입 의미가 불명확한 형태에서 미탐지를 의도한다.

## 빌드와 회귀 검증

Phase 9-E 기준선 597개와 Phase 10-A 고유 테스트 640개가 통과했다. 최종 실행에 실패·취소·건너뜀은 없었다.

| 검증 | 기준선 | Phase 10-A |
| --- | ---: | ---: |
| xUnit 전체 | 385 | 424 |
| Vitest 전체 | 184 | 186 |
| Chrome E2E 전체 | 24 | 26 |
| Windows 로컬 호스트 | 4 | 4 |

`dotnet build`와 `npm run build`가 통과했다. 프런트엔드 빌드에는 Vite의 500kB 청크 크기 경고가 출력됐다. Chrome E2E는 실제 로컬 ASP.NET Core에서 공개 Showplan 선택 시나리오 2개를 포함해 실행했다. 신규 시나리오는 Monaco UTF-16 위치, 한글·이모지와 줄바꿈, OPPO 가이드, 기존 SQL002·005 동시 표시, 후보 정책과 원본 유지, 합성 Showplan 자동 연결, Markdown·HTML, JSON V1 새 세션 복원, 360px, 긴 프로시저, 지연된 응답과 편집 무효화를 확인했다. Vitest에서 V1/V2 신규 ID 왕복과 보고서 연결 집계 및 민감정보 제외를 확인했다. Windows EXE에서 25번 Chrome 시나리오를 한 번 더 실행했으며 고유 건수에 중복 합산하지 않았다.

## 변경 파일

| 영역 | 파일 |
| --- | --- |
| Core | [SearchPredicateRule.cs](../../backend/SqlTuningLab.Core/Rules/SearchPredicateRule.cs), [AnalysisRule.cs](../../backend/SqlTuningLab.Core/Rules/AnalysisRule.cs), [SqlAnalyzer.cs](../../backend/SqlTuningLab.Core/SqlAnalyzer.cs), [ImprovementGuidance.cs](../../backend/SqlTuningLab.Core/Suggestions/ImprovementGuidance.cs) |
| xUnit | [StaticSqlGoldenTests.cs](../../backend/SqlTuningLab.Tests/StaticSqlGoldenTests.cs), [search-predicates.json](../../backend/SqlTuningLab.Tests/Fixtures/Golden/search-predicates.json), [SqlTuningLab.Tests.csproj](../../backend/SqlTuningLab.Tests/SqlTuningLab.Tests.csproj) |
| 웹 앱 | [App.tsx](../../frontend/src/App.tsx), [TuningReportPanel.tsx](../../frontend/src/components/TuningReportPanel.tsx), [analysis.ts](../../frontend/src/types/analysis.ts), [analysisSnapshot.ts](../../frontend/src/project/analysisSnapshot.ts), [reportDocument.ts](../../frontend/src/report/reportDocument.ts), [reportSources.ts](../../frontend/src/report/reportSources.ts) |
| Vitest 및 Chrome | [localProject.test.ts](../../frontend/src/project/localProject.test.ts), [search-predicate-workflow.mjs](../../frontend/e2e/search-predicate-workflow.mjs), [conversion-workflow.mjs](../../frontend/e2e/conversion-workflow.mjs), [workflow.mjs](../../frontend/e2e/workflow.mjs) |
| 문서 | [README.md](../../README.md), 이 설계 문서 |

## 성능 검증

동일 Windows 11 빌드 26200 및 AMD Ryzen 5 5600 환경의 .NET 10 Debug Core에서 Phase 9-E `db50927`와 Phase 10-A를 비교했다. 입력별로 30회 워밍업 후 소형·중형은 배치당 60회, 대형은 12회 호출을 9배치씩 측정했다. 아래 값은 배치별 호출 평균의 중앙값(ms)이다. 파싱은 ScriptDom만, 규칙별 열은 이미 파싱한 AST의 방문과 진단 생성을 포함한다. 대형은 프로시저·32개 CTE 문장·중첩 JOIN·GO를 포함하며 주석으로 196,000자까지 확장했다. [측정 입력 생성기](../../frontend/e2e/search-predicate-workflow.mjs)

| 입력 | UTF-16 길이 | SQL009/010/011 건수 | 파싱 | SQL009 | SQL010 | SQL011 | 신규 공유 방문 | 9-E 전체 | 10-A 전체 |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 소형 | 86 | 1/1/1 | 0.1342 | 0.0032 | 0.0031 | 0.0036 | 0.0056 | 0.1703 | 0.1834 |
| 중형 | 1,173 | 16/16/8 | 0.4728 | 0.0217 | 0.0217 | 0.0145 | 0.0322 | 0.5700 | 0.5975 |
| 대형 | 196,000 | 448/448/192 | 23.6775 | 0.6571 | 0.5596 | 0.2345 | 0.7897 | 27.0903 | 28.1882 |

Chrome 157의 360px 화면과 각 단계의 Windows Release 로컬 호스트에서 같은 SQL을 사용했다. 입력을 편집기에 넣은 뒤 분석 클릭부터 결과 건수가 나타난 후 두 프레임까지, 보고서는 미리보기 클릭부터 내용 표시 후 두 프레임까지 측정했다. 각각 1회 워밍업 뒤 3회 중앙값(ms)이다. 이 입력에서 9-E는 검토 항목 0개를, 10-A 대형 입력은 1,088개 카드를 표시했다.

| 브라우저 작업 | Phase 9-E | Phase 10-A |
| --- | ---: | ---: |
| 소형 첫 결과 표시 | 83.4 | 83.3 |
| 중형 첫 결과 표시 | 82.9 | 99.9 |
| 대형 첫 결과 표시 | 116.5 | 1,766.0 |
| 대형 보고서 미리보기 | 61.8 | 150.7 |

개발용 로컬 Chrome 전체 검증에서 혼합 예제의 키보드 선택→Monaco 강조 중앙값은 9.0ms, 대형 결과에서 한 건을 선택한 관측값은 602.3ms였다. 이 값은 브라우저 상호작용 관측이다.

## 알려진 제한과 Phase 10-B 인계

실제 SQL Server의 결과 동등성, 실행계획 변화, OPPO 실행 여부와 성능 영향은 검증 자료가 필요하다. 실제 데이터의 선택도, 인덱스·계산 열과 컬럼 및 변수 자료형은 입력에서 얻지 않는다. SQL Server 최신 구문 지원은 현재 ScriptDom 파서 버전에 따른다.

10-B에서는 먼저 Memory Grant의 요청·부여·사용 기록과 누락값을 구분하고 PLAN002의 spill 증거와 대조한다. 이어 Key Lookup의 실제 실행 횟수와 읽기량을 검토하며 병렬·반복 실행의 집계 한계를 기록한다. 마지막으로 Showplan 스키마에서 통계 관련 경고와 메타데이터를 확인한 뒤 PLAN003의 행 수 비교 보류 정책과 연결한다. PLAN001의 형변환 경고, PLAN002의 spill, PLAN003의 행 수 차이는 기존 근거 범위를 유지한다.
