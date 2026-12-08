# Phase 13-B-2 정적 SQL 진단 검증

Phase 13-B-1 문서 기준점 `35b7572`에서 SQL001~011의 지원 범위와 독립 기대값을 대조했다. 기존 Golden 입력 69개와 테스트를 유지하고 신규 합성 입력 36개를 추가했다. 새 기대값은 기존 규칙 문서와 SQL 구문을 기준으로 제품 실행 전에 작성했다. [SQL001~006 정책](../analysis-rules.md) · [SQL007~008 정책](../phase9/static-conversion-rules-design.md) · [SQL009~011 정책](../phase10/search-predicate-rules-design.md) · [신규 Golden Fixture](../../backend/SqlTuningLab.Tests/Fixtures/Golden/static-sql-boundaries.json)

EXISTS 직접 투영과 내부 파생 SELECT, LIKE의 와일드카드와 고정 접두사, AND·OR·NOT 및 IN의 AST 범위를 구분했다. 공식 문서는 구문 의미를 확인하는 데 사용했고 탐지 범위는 프로젝트 정책에서 가져왔다. [EXISTS](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/exists-transact-sql) · [LIKE](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/like-transact-sql) · [검색 조건](https://learn.microsoft.com/en-us/sql/t-sql/queries/search-condition-transact-sql) · [ScriptDom](https://learn.microsoft.com/en-us/dotnet/api/microsoft.sqlserver.transactsql.scriptdom)

## 독립 표본 집계

신규 입력은 규칙별 단독 평가 33개, 전 규칙을 대조한 혼합 입력 2개, 구문 오류 분리 1개다. 단독 사례는 지정한 ID만 평가한다. 혼합 입력의 22개 입력·규칙 쌍을 더하면 표본은 55쌍이다. 이 중 지원 범위 밖 전용 5쌍은 진단이 없음을 확인한 뒤 TP·FP·FN·TN 분모에서 제외했다. 양성·음성 입력에 함께 넣은 제외 표현식은 기대 진단 전체의 일치 여부로 확인했다. 구문 오류 사례는 별도로 집계했다.

TP·FP·FN·TN은 입력·규칙 쌍에서 진단이 존재하는지를 나타낸다. 위치·건수는 별도 판정으로 Rule ID와 정확한 범위의 다중집합을 비교했다. 표는 신규 표본의 수정 후 결과다. 기존 69개는 보존 회귀로 실행했고 합계에 중복 산입하지 않았다.

| 규칙 | 입력·규칙 쌍 | TP | FP | FN | TN | 미지원·제외 | 정확히 일치한 개별 위치 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SQL001 | 5 | 4 | 0 | 0 | 1 | 0 | 5 |
| SQL002 | 5 | 3 | 0 | 0 | 1 | 1 | 6 |
| SQL003 | 5 | 4 | 0 | 0 | 1 | 0 | 6 |
| SQL004 | 5 | 2 | 0 | 0 | 2 | 1 | 3 |
| SQL005 | 5 | 2 | 0 | 0 | 3 | 0 | 3 |
| SQL006 | 5 | 4 | 0 | 0 | 1 | 0 | 5 |
| SQL007 | 5 | 2 | 0 | 0 | 2 | 1 | 6 |
| SQL008 | 5 | 1 | 0 | 0 | 4 | 0 | 1 |
| SQL009 | 5 | 2 | 0 | 0 | 2 | 1 | 4 |
| SQL010 | 5 | 3 | 0 | 0 | 1 | 1 | 9 |
| SQL011 | 5 | 3 | 0 | 0 | 2 | 0 | 7 |
| 합계 | 55 | 30 | 0 | 0 | 20 | 5 | 55 |

수정 전 SQL008은 TP 1, FP 1, FN 0, TN 3이었다. 위치 집계에서 기대한 55건이 모두 있었고 SQL008에서 기대에 없는 진단 1건이 추가됐다. 수정 후 SQL008의 FP는 0, TN은 4였고 나머지 규칙의 결과는 같았다. 이 수치는 본 합성 표본에 한정된다.

## 규칙별 검증 경계

| 규칙 | 이번에 확인한 지원 범위 및 경계 |
| --- | --- |
| SQL001 | 한정 별표·SELECT INTO를 표시한다. COUNT와 직접 EXISTS 투영은 제외하고 그 안의 별도 파생 SELECT 및 CTE·UNION은 각각 방문한다. |
| SQL002 | WHERE의 YEAR·MONTH·CAST·CONVERT 호출을 중첩마다 한 번씩 검사했다. 투영·JOIN ON, 변수·상수와 서브쿼리 투영에만 있는 컬럼은 제외했다. |
| SQL003 | LIKE 및 NOT LIKE의 선행 `%`·`_`·다중 문자 집합을 확인했다. 고정 접두사, 단일 집합, 이스케이프된 선행 문자, 변수와 빈 문자열을 분리했다. |
| SQL004 | 중첩·상관 NOT IN 서브쿼리를 구문상 진단했다. 내부 NULL 필터가 있어도 구조 진단을 유지하고 값 목록·일반 IN·별도 NOT 괄호는 제외했다. |
| SQL005 | 연속 OR 세 항, AND로 분리된 두 항, JOIN ON 제외, 하위 WHERE의 독립 방문을 확인했다. 복합 OR 진단과 IN 후보 제공을 별도로 검사했다. |
| SQL006 | CTE·파생 테이블·UNION 각 SELECT에서 DISTINCT를 검증했다. COUNT(DISTINCT), UNION 자체 및 주석·문자열의 같은 단어는 제외했다. |
| SQL007 | JOIN 비교 양쪽의 CAST·CONVERT·TRY_CAST·TRY_CONVERT를 확인했다. 하위 JOIN은 별도로 검사하고 투영·WHERE·함수 내부·변수·리터럴과 복합 인자를 분리했다. |
| SQL008 | 같은 Query Block의 동일 한정 컬럼 변환을 원문 첫 호출에 표시하며 횟수를 검사했다. 자료형 길이, precision·scale, style, 별칭, Collation, CTE·UNION의 차이를 구분했다. |
| SQL009 | WHERE·JOIN ON 직접 비교, 산술 속 ISNULL과 COALESCE의 단순 대체값을 검사했다. 첫 변수 인수, 한정·인용 함수, 복합 COALESCE와 투영은 제외했다. |
| SQL010 | `+`·`-`·`*`·`/`·`%` 및 중첩 식의 최외곽 대표를 검증했다. 변수·상수만의 연산, 투영, 임의 함수·CAST 내부는 제외했다. `+`의 자료형 의미는 미확인이다. |
| SQL011 | NULL 양쪽 순서, 0·Unicode 빈 문자열 센티널, 괄호로 구분한 두 항과 하위 WHERE를 확인했다. 다른 변수·JOIN ON·NOT 아래·연속 세 항 OR는 제외했다. |

## 원문과 Query Block

GO로 구분된 두 배치, 같은 배치의 여러 Statement, 중첩 EXISTS·CTE·UNION의 위치를 검증했다. 한글 식별자와 보충 Unicode, 여러 줄 주석, 문자열의 SQL 키워드, LF·CRLF 및 CRLF를 포함한 여러 줄 LIKE 리터럴을 사용했다. 수기로 정한 토큰의 출현 순서에서 0 기반 UTF-16 시작 오프셋과 길이를 구한 뒤 실제 1 기반 행·열을 역변환해 양쪽 좌표와 원문을 비교했다. 종료는 범위에서 제외된다.

Statement 키·오프셋·원문을 대조했다. 수기로 소유 Query Block 범위를 지정한 진단 17개는 별도 ScriptDom 방문에서 찾은 가장 안쪽 `QuerySpecification`의 시작점·길이와 비교했다. Statement 키는 실행 문장 범위이고 Query Block은 그 안의 AST 소유 범위다. 새 API 필드는 추가하지 않았다. 앞에 정상 SELECT가 있는 파싱 실패에서는 부분 진단과 Statement를 반환하지 않는 계약을 확인했다. [테스트](../../backend/SqlTuningLab.Tests/StaticSqlGoldenTests.cs)

## B2-01 SQL008 괄호에 붙은 Collation

```sql
SELECT A.Id
FROM dbo.A A
WHERE (CAST(A.Code AS varchar(10))) COLLATE Latin1_General_BIN = 'a'
  AND ((CAST(A.Code AS varchar(10))) COLLATE Latin1_General_BIN2) = 'b';
```

기대값은 SQL008 0건이다. 수정 전에는 첫 CAST에서 1건을 반환했다. ScriptDom은 두 Collation을 서로 다른 `ParenthesisExpression`에 두고 내부 `CastCall.Collation`을 비워 뒀다. 반복 그룹이 내부 변환의 Collation만 읽어 두 호출을 같은 그룹에 넣었다.

SQL008 방문에서 Collation이 붙은 괄호가 직접 감싼 변환을 반복 집계에서 제외했다. 괄호 방문을 끝낼 때 이전 범위를 복원하므로 다음 비교의 집계는 이어진다. 호출 자체에 붙은 Collation은 기존 키로 비교한다. 수정 후 해당 사례는 0건이며, 다른 SQL008 양성의 첫 위치와 3회 출현 기록도 일치했다. [수정 파일](../../backend/SqlTuningLab.Core/Rules/ConditionConversionRule.cs) · [백로그](final-quality-backlog.md)

## 집중 회귀

- 수정 전 Golden 실행은 104개 통과, SQL008 오탐 1개 실패였다.
- 수정 후 백엔드 솔루션 빌드는 오류와 경고가 각각 0건이었다. 집중 xUnit 540개가 통과했다. 신규 고유 테스트 36개와 기존 테스트 504개가 포함됐다.
- 집중 범위는 Golden 105개, 정적 진단, 변환 조건, 가이드, 문장 연결·프로시저 범위, 기존 개선 후보·스키마 서버 회귀다. 최종 실패·취소·시간 초과·건너뜀은 0건이다.
- 전체 xUnit, Vitest, Chrome E2E, Windows 패키징, 실제 DB 결과 및 성능 검증은 미실행이다.

워크트리 루트에서 로컬 .NET SDK 10.0.404와 기존 복원 캐시를 사용했다. 아래 필터는 클래스 이름을 포함하는 테스트를 선택한다. `AnalysisTests.`에는 `SchemaAnalysisTests`도 포함된다.

```powershell
dotnet build backend/SqlTuningLab.sln --no-restore --nologo
$classes = @(
  'StaticSqlGoldenTests', 'AnalysisTests', 'RuleTests', 'AdditionalRuleTests',
  'ComplexSqlAccuracyTests', 'ConditionConversionTests', 'SuggestionTests', 'SuggestionApiTests',
  'SqlPlanLinkTests', 'SqlPlanLinkApiTests', 'ProcedureStructureTests', 'RewriteCandidateTests', 'RewriteApiTests'
)
$filter = ($classes | ForEach-Object { "FullyQualifiedName~$($_)." }) -join '|'
dotnet test backend/SqlTuningLab.Tests/SqlTuningLab.Tests.csproj --no-build --no-restore --nologo --filter $filter
```

## Phase 13-B-3 인계

- **날짜 경계** · date·datetime·datetime2·smalldatetime 최솟값·최댓값과 다음 구간을 만들 수 없는 연·월, 시간 정밀도, 문자열 날짜 해석을 대조한다.
- **NOT IN** · 외부 NULL, 내부 NULL·빈 집합·중복·상관 서브쿼리에서 TRUE/FALSE/UNKNOWN과 반환 행 보존을 별도로 검증한다.
- **OR → IN** · 리터럴 유형·우선순위·Collation, NULL·괄호 및 혼합 컬럼에서 진단과 생성 조건을 구분한다.
- **ISNULL·COALESCE** · 대체값 잘림, 형식 우선순위, NULL·오류 및 반복 평가 가능성을 검증한다.
- **선택적 파라미터** · NULL·비NULL 분기의 SELECT·TOP·ORDER BY 보존과 센티널, 문장 문맥, 중첩·다중 선택 조건의 보류를 확인한다.
- **스키마 차단** · 자료형 불충족, 이름·정의 충돌, OUTER JOIN NULL 확장, 스키마 교체·제거 후 이전 후보 무효화와 응답 차단을 확인한다.

ScriptDom 구문·AST 검증, 스키마 전제조건, 실제 결과 동등성과 실측 성능은 각각 증거를 요구한다. Phase 13-B-3 독립 검증은 아직 시작하지 않았다.
