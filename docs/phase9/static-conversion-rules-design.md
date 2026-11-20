# Phase 9-C 명시적 컬럼 형변환 진단

SQL007은 JOIN 비교의 명시적 컬럼 형변환을 표시한다. SQL008은 같은 SELECT 쿼리 블록의 조건식에서 구조가 같은 컬럼 형변환을 묶어 출현 횟수를 보여 준다. 두 진단의 성능 상태는 미측정이다.

## SQL007 JOIN 비교의 컬럼 형변환

`QualifiedJoin.SearchCondition` 아래의 `BooleanComparisonExpression`에서 좌우 피연산자를 각각 검토한다. `CAST`, `CONVERT`, `TRY_CAST`, `TRY_CONVERT`가 일반 `ColumnReferenceExpression`을 직접 받으면 변환 호출 위치에 진단을 만든다. 의미 속성이 없는 괄호는 허용한다. INNER·LEFT·RIGHT·FULL JOIN, 중첩 JOIN의 개별 ON, AND와 OR 아래의 비교식도 방문한다. 저장 프로시저 본문의 JOIN에도 같은 기준을 적용한다. [ScriptDom QualifiedJoin](https://learn.microsoft.com/en-us/dotnet/api/microsoft.sqlserver.transactsql.scriptdom.qualifiedjoin) · [SQL Server JOIN](https://learn.microsoft.com/en-us/sql/relational-databases/performance/joins)

리터럴·변수 변환, SELECT 목록, 암시적 변환, `CAST(A.Code + 1 AS int)` 같은 복합 입력, 산술식 또는 함수로 감싼 비교 피연산자, `CAST(A.Code AS int) IS NULL`과 같은 다른 조건 종류, MERGE의 ON은 SQL007 범위에서 제외한다. 하위 SELECT에 들어가면 기존 ON 문맥을 종료하고 그 SELECT의 JOIN을 독립적으로 검사한다.

## SQL008 조건식의 반복 컬럼 형변환

`QuerySpecification`을 SELECT 쿼리 블록으로 사용한다. WHERE와 개별 JOIN ON에서 방문한 직접 컬럼 변환을 그룹으로 모아 두 번 이상 등장한 그룹당 한 건을 보고한다. 블록 번호는 한 번의 분석에서 방문한 순서다. 바깥 SELECT, 서브쿼리, CTE, UNION의 각 갈래, 별도 문장과 GO 배치의 그룹은 분리된다. SELECT 목록, HAVING, ORDER BY, SELECT 블록에 속하지 않은 UPDATE·DELETE WHERE와 동적 SQL 문자열은 집계 범위 밖이다. [ScriptDom TSqlFragmentVisitor](https://learn.microsoft.com/en-us/dotnet/api/microsoft.sqlserver.transactsql.scriptdom.tsqlfragmentvisitor)

그룹의 기준은 다음과 같다.

| 속성 | 비교 기준 |
| --- | --- |
| 변환 함수 | AST 함수 종류별 비교. CAST와 TRY_CAST는 각각 다른 그룹 |
| 컬럼 | 각 식별자 구성 요소의 값과 대소문자를 그대로 비교. 인용 구분자 차이는 파싱된 값에 따름 |
| 형식 | 내장 자료형 AST enum, 길이·정밀도·스케일에 해당하는 정수 리터럴 값과 MAX |
| style | 생략, 정수, 문자열, 명시적 NULL을 구분. 문자열의 값과 Unicode·LOB 속성 유지. 변수 또는 복합 style은 제외 |
| Collation | 호출에 붙은 Collation 식별자 비교. 소스 컬럼 또는 중간 괄호에 Collation이 붙으면 보수적으로 제외 |
| 이름 범위 | 한정자가 같은 컬럼은 같은 블록의 ON과 WHERE를 함께 검토. 한정자 없는 컬럼은 동일 WHERE 또는 동일 ON 안에서만 그룹화 |

공백·주석·의미 속성 없는 괄호 차이는 그룹에 영향을 주지 않는다. 숫자의 다른 표기, 다른 별칭, 이름 대소문자, 생략값과 명시값, 사용자 정의 자료형의 동등성은 추정하지 않는다. `CAST(CAST(A.Code AS int) AS bigint)`에서는 직접 컬럼을 받는 내부 호출만 해당 조건의 그룹에 참여한다. 딕셔너리로 블록별 그룹을 관리하며 식별자 바인딩이나 텍스트 검색을 수행하지 않는다.

## 위치, 기존 진단과 저장

`TSql160Parser`와 설치된 ScriptDom 170.128.0을 사용한다. SQL007과 SQL008은 한 번의 공통 AST 방문에서 계산한다. AST 첫 토큰과 마지막 토큰으로 전체 변환 호출의 범위를 정한다. SQL008의 대표 위치는 그룹에서 원문 시작 오프셋이 가장 작은 호출이다. API와 Monaco의 좌표는 1부터 시작하는 행·UTF-16 열과 끝 제외 범위를 쓴다.

SQL002는 기존 정책대로 WHERE의 YEAR·MONTH·CAST·CONVERT를 진단한다. SQL002와 SQL008, 또는 SQL007과 SQL008이 같은 위치에 표시될 수 있다. 각 규칙은 조건식의 컬럼 함수, JOIN 비교에서의 변환, 구문상 반복이라는 개별 근거를 기록한다. `/api/analyze`의 기존 Finding 계약과 조건부 YEAR·OR 후보는 유지한다.

기존 카드에서 변환 함수, 대표 위치, 반복 횟수와 검증 가이드를 확인한다. `suggestionType`은 `guidance`, `candidateSql`은 null, `isPerformanceMeasured`는 false다. 대상 문장이 실행계획과 연결됐으면 카드에서 그 문장으로 이동한다. Markdown·HTML은 규칙별 건수와 미측정 상태, 검증 가이드를 제공한다. V1·V2 JSON의 선택적 스냅샷에는 규칙 ID와 건수만 저장하며 이전 이력과 현재 분석을 구분한다.

## 정확성 반례와 의미 변화

다른 컬럼·별칭·자료형·정밀도·style·Collation, 변환 함수가 다른 표현식, 독립 쿼리 블록을 분리한다. 합성 테스트는 한글 주석, 서로게이트 쌍, LF/CRLF, 반복과 같은 위치 진단, 긴 입력, 지연 응답 무효화를 포함한다.

스키마 없이는 컬럼 바인딩, 실제 자료형, 비교에 쓰이는 형식 우선순위와 Collation을 확인할 수 없다. 변환 제거는 잘림·반올림·범위 초과·날짜 및 문자열 해석과 JOIN의 NULL 행 보존을 바꿀 수 있다. CAST와 CONVERT의 변환 오류, TRY_CAST와 TRY_CONVERT의 일반 실패 시 NULL, 명시적으로 허용되지 않는 변환의 오류를 각각 확인한다. SQL Server가 실제로 변환을 몇 번 평가하는지, 인덱스를 어떻게 사용하는지, 성능이 달라지는지는 실제 계획과 입력에 따라 달라진다. [CAST와 CONVERT](https://learn.microsoft.com/en-us/sql/t-sql/functions/cast-and-convert-transact-sql) · [자료형 변환](https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-type-conversion-database-engine) · [TRY_CAST](https://learn.microsoft.com/en-us/sql/t-sql/functions/try-cast-transact-sql) · [TRY_CONVERT](https://learn.microsoft.com/en-us/sql/t-sql/functions/try-convert-transact-sql)

## 실행계획과 SSMS 실측 검토

1. 권한이 있는 검증 환경에서 양쪽 JOIN 컬럼의 자료형과 길이, 정밀도, Collation, 인덱스 키 및 포함 컬럼을 확인한다. NULL, 불일치 행, 중복, 잘못된 값, 날짜·숫자 경계에서 결과와 오류 동작을 먼저 대조한다.
2. SSMS에서 확보한 실제 실행계획 파일을 SQL Tuning Lab에 열고 관련 문장을 연결한다. 각 연산자의 Predicate·Seek Predicate, 변환의 위치와 경고를 검토한다. 문장 연결은 사용자가 확인할 범위를 제공하며 원인 연산자는 직접 검토한다.
3. 같은 데이터·파라미터·실행 조건에서 SSMS의 `STATISTICS IO/TIME` 메시지를 여러 회차 수집한다. 정확한 문장의 실행 CPU·경과시간과 논리적 읽기를 선택하고 전후 중앙값, 범위, 표본 수를 확인한다. 이 검증은 사용자가 SSMS에서 수행한다. [SSMS 메시지 사용법](ssms-statistics-analysis-design.md)

## 검증

백엔드 xUnit은 신규 패턴 및 제외 사례, API 응답과 UTF-16 위치를 검증한다. Vitest는 V1·V2 스냅샷과 보고서의 규칙별 집계 및 원문 제외를 확인한다. Chrome은 카드에서 원문 선택·복사, 문장 연결, Markdown·HTML, 프로젝트 복원, 360px, 대량 진단, 지연 응답 무효화와 서버 로그의 원문 제외를 확인한다. 신규 시나리오의 데이터와 Showplan은 합성 입력이다.

Phase 9-B 기준선은 xUnit 263개, Vitest 167개, Chrome E2E 17개, Windows 호스트 4개였다. Phase 9-C는 xUnit 56개, Vitest 2개, Chrome E2E 2개를 추가했다. Chrome 전체 회귀에는 Microsoft 공개 Showplan 사례도 포함됐다. 실제 서버에서 두 신규 진단의 실행계획 영향과 실행 시간을 확인하는 실험은 남아 있다.

최종 결과는 xUnit 319개, Vitest 169개, Chrome E2E 19개, Windows 호스트 4개로 고유 테스트 511개 통과다. 신규 Chrome 두 시나리오는 별도 생성한 Windows x64 로컬 실행 파일에서도 통과했다. 중복 실행은 합계에서 제외했다.

## 분석기와 UI 시간

Windows 11 빌드 26200, Ryzen 5 5600, .NET 10 및 Chrome에서 합성 SQL로 측정했다. 각 JOIN과 WHERE에 같은 컬럼의 `CAST`를 한 번씩 사용했다. 백엔드는 Phase 9-B와 Phase 9-C Debug 어셈블리를 같은 프로세스에서 비교했다. 작업별 30회 워밍업 후 40회 평균을 9번 측정해 중앙값을 사용했다. SQL007·SQL008과 공통 방문은 미리 파싱한 같은 AST에 각각 수행했으며 SQL008은 딕셔너리 집계와 진단 생성을 포함한다. Chrome은 첫 실행 후 세 번의 중앙값이며 버튼 클릭, 로컬 API, 표시가 끝난 뒤의 애니메이션 프레임 두 개를 포함한다.

| JOIN 수 | SQL 글자 수 | 파싱 ms | SQL007 ms | SQL008 ms | 공통 방문 ms | Phase 9-B 전체 ms | Phase 9-C 전체 ms | Chrome 표시 ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 163 | 0.1731 | 0.0043 | 0.0064 | 0.0073 | 0.2232 | 0.2336 | 83.3 |
| 30 | 1,633 | 0.3545 | 0.0154 | 0.0202 | 0.0321 | 0.4158 | 0.4563 | 100.0 |
| 120 | 6,445 | 1.2225 | 0.0582 | 0.0723 | 0.1139 | 1.3339 | 1.4886 | 165.9 |

120 JOIN에서 SQL007 120건과 SQL008 1그룹(121회)을 확인했다. 전체 분석은 기준선 대비 0.1547ms(11.6%) 늘었다. 360px에서 마지막 SQL007 카드의 키보드 선택부터 강조까지 75.5ms, 보고서 버튼에서 미리보기까지 49.3ms였다. 선택과 미리보기 시간은 각 E2E 관측 1회 값이다. 모든 시간은 로컬 도구 응답 시간이다.

## Phase 9-D 인계

PLAN001은 Showplan에 실제 기록된 암시적 변환과 영향 범위를, PLAN002는 SQL Server 버전별 Spill 관련 경고와 원시 측정 속성을 검토한다. PLAN003은 호환되는 행 수 단위, 실제 실행 횟수, 병렬 스레드 및 누락 카운터를 먼저 확인한다. 공식 Showplan XSD와 민감정보를 제거한 실제 계획으로 구조·누락·0값·비교 보류를 우선 검증한다. SQL007·SQL008에서 얻은 명시적 변환 위치는 문장 검토에 활용한다.
