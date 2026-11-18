# Phase 4-A 분석 정확성 검증

## 범위와 방법

Windows PowerShell, .NET SDK 10.0.404, ScriptDom 170.128.0의 `TSql160Parser`에서 검증했습니다. 재현 데이터는 가상의 테이블과 값으로 구성한 합성 SQL입니다. ScriptDom AST와 T-SQL 문법을 근거로 예상 진단 ID, 소스 순서, 진단 범위를 정의한 뒤 현재 엔진과 비교했습니다. 테스트는 지정한 원문 구간에서 UTF-16 위치를 독립적으로 계산하며, 불필요하거나 누락된 진단도 검출합니다. [합성 SQL과 위치 기대값](../../backend/SqlTuningLab.Tests/ComplexSqlAccuracyTests.cs)

## 시나리오 및 결과

유효 SQL 26건과 구문 오류 1건을 추가했습니다. 아래의 실제 값은 수정 후 결과입니다. 유효 SQL에서 진단 48개의 규칙 ID, 순서 및 시작·끝 위치가 일치했습니다.

| ID | T-SQL 문맥과 판정 근거 | 진단 예상 / 실제 | 규칙 순서 |
| --- | --- | ---: | --- |
| A01 | INNER·LEFT JOIN과 함수 위치 | 3 / 3 | SQL001, SQL002, SQL003 |
| A02 | JOIN ON의 OR 및 ORDER BY 함수 제외 | 0 / 0 | — |
| B01 | CTE 안팎의 별칭 와일드카드 | 2 / 2 | SQL001, SQL001 |
| B02 | 여러 CTE의 DISTINCT·NOT IN·CAST | 3 / 3 | SQL006, SQL004, SQL002 |
| C01 | 스칼라 및 파생 SELECT, TOP과 중첩 WHERE | 3 / 3 | SQL002, SQL003, SQL001 |
| C02 | EXISTS 직접 투영 예외, 파생 테이블과 NOT IN | 2 / 2 | SQL004, SQL001 |
| C03 | COUNT(*) 및 서브쿼리 인자 범위 | 1 / 1 | SQL002 |
| D01 | UNION·UNION ALL·EXCEPT·INTERSECT의 DISTINCT | 5 / 5 | SQL006, SQL006, SQL006, SQL006, SQL006 |
| D02 | EXISTS의 UNION·UNION ALL 예외 | 0 / 0 | — |
| D03 | EXISTS의 EXCEPT 두 투영 | 2 / 2 | SQL001, SQL001 |
| D04 | UNION 내부 INTERSECT 투영 | 2 / 2 | SQL001, SQL001 |
| D05 | EXCEPT 내부 UNION 투영과 NOT EXISTS | 3 / 3 | SQL001, SQL001, SQL001 |
| E01 | CREATE PROCEDURE, IF/ELSE, WHILE, #Temp, 테이블 변수, GO | 5 / 5 | SQL001, SQL002, SQL006, SQL005, SQL001 |
| F01 | 문자열 및 연결식, sp_executesql, EXEC | 0 / 0 | — |
| G01 | 중첩 NOT, CASE, IS NULL 및 서브쿼리 OR | 4 / 4 | SQL005, SQL005, SQL002, SQL005 |
| G02 | HAVING, GROUP BY, COUNT(DISTINCT), IS DISTINCT FROM | 0 / 0 | — |
| G03 | 대괄호 범위, ESCAPE, 고정 접두사·변수·연결식 | 1 / 1 | SQL003 |
| G04 | 단일 멤버 반복 및 이스케이프된 단일 멤버 | 0 / 0 | — |
| G05 | 짝 없는 말단 ESCAPE, LIKE 및 NOT LIKE | 0 / 0 | — |
| G06 | 말단 ESCAPE 두 번으로 리터럴 유지 | 1 / 1 | SQL003 |
| G07 | 괄호로 감싼 리터럴, 이스케이프된 선행 % | 1 / 1 | SQL003 |
| G08 | UTF-16, CRLF·CR·LF와 여러 줄 문자열 | 3 / 3 | SQL001, SQL006, SQL003 |
| H01 | CROSS/OUTER APPLY, TOP, WITH (NOLOCK) | 5 / 5 | SQL001, SQL001, SQL002, SQL006, SQL003 |
| H02 | PIVOT 결과 와일드카드 | 1 / 1 | SQL001 |
| H03 | MERGE ON·WHEN MATCHED 및 OUTPUT inserted.* | 0 / 0 | — |
| H04 | DELETE TOP, OUTPUT과 WHERE 함수 | 1 / 1 | SQL002 |
| P01 | 뒤쪽 GO 배치의 구문 오류로 전체 진단 생략, 오류 위치 3행 | 0 / 0 | — |

## 발견 결함과 수정

| 결함 ID | 분류 | 최소 재현 SQL | 원인과 적용한 수정 | 회귀 |
| --- | --- | --- | --- | --- |
| A4-01 | Confirmed Bug · SQL001 누락 | `SELECT 1 WHERE EXISTS (SELECT A.* FROM dbo.SampleA A EXCEPT SELECT B.* FROM dbo.SampleB B);` | 모든 집합 연산의 투영을 단순 EXISTS와 같이 제외했습니다. 이제 UNION 계열만 예외를 전달하고, 투영 값으로 행을 비교하는 EXCEPT와 INTERSECT에서 와일드카드를 검사합니다. | D03~D05, 대조 D02 |
| A4-02 | Confirmed Bug · SQL001 오탐 | `DELETE FROM dbo.SampleA OUTPUT deleted.*;` | OUTPUT과 SELECT가 `SelectStarExpression`을 공유했습니다. `QuerySpecification.SelectElements`에서만 와일드카드를 검사하도록 범위를 좁혔습니다. | H03, 대조 H04 |
| A4-03 | Confirmed Bug · SQL003 오탐 | `SELECT Id FROM dbo.SampleA WHERE Label LIKE '[aa]tail';` | 대괄호 집합에 같은 값이 반복되어도 여러 값으로 셌습니다. 동일한 문자만 반복된 집합은 고정 접두사로 처리합니다. | G04, 대조 G03 |
| A4-04 | Confirmed Bug · SQL003 오탐 | `SELECT Id FROM dbo.SampleA WHERE Label LIKE '%tail!' ESCAPE '!';` | 첫 문자 검사만으로 짝 없는 말단 이스케이프를 놓쳤습니다. 짝 없는 말단 이스케이프는 제외하고 짝을 이룬 리터럴은 유지합니다. | G05~G06 |
| A4-05 | Confirmed Bug · SQL003 누락 | `SELECT Id FROM dbo.SampleA WHERE Label LIKE ((N'%tail'));` | 괄호 노드 아래의 문자열 리터럴에 도달하지 못했습니다. 괄호를 벗겨 상수 리터럴을 확인하고 리터럴 자체의 좌표를 사용합니다. | G07 |

수정 전 복합 검증은 20건 통과, 7건 실패였습니다. 각 실패를 재현한 기대값을 유지해 수정 후 27건이 모두 통과했습니다. EXISTS에서 행 존재 여부를 판단하는 방식과 EXCEPT·INTERSECT의 투영 값 비교가 A4-01 판단의 근거입니다. 대괄호 집합 및 ESCAPE 처리의 근거는 SQL Server의 LIKE 문법입니다. [EXISTS](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/exists-transact-sql?view=sql-server-ver16) · [EXCEPT·INTERSECT](https://learn.microsoft.com/sql/t-sql/language-elements/set-operators-except-and-intersect-transact-sql) · [LIKE](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/like-transact-sql?view=sql-server-ver16)

## 규칙별 결과 및 남은 제한

| 규칙 | 위치가 일치한 진단 | Expected Behavior 및 Known Limitation |
| --- | ---: | --- |
| SQL001 | 18 | CTE·파생 테이블·집합 비교의 와일드카드를 찾습니다. COUNT(*), 직접 EXISTS 투영, 동적 SQL 문자열의 제외를 확인했습니다. 실제로 확장되는 컬럼은 스키마가 필요합니다. |
| SQL002 | 8 | WHERE의 YEAR·MONTH·CAST·CONVERT와 서브쿼리의 독립 WHERE를 검사합니다. SELECT·ON·HAVING·ORDER BY의 호출과 상수 함수의 제외를 확인했습니다. 컬럼 바인딩과 인덱스 사용은 추정할 수 없습니다. |
| SQL003 | 7 | LIKE·NOT LIKE, ESCAPE, 고정 접두사와 괄호를 검증했습니다. 변수·연결식은 정적으로 평가하지 않으며 대괄호 범위의 유효 문자와 비교 결과는 콜레이션과 데이터 형식에 따라 달라집니다. |
| SQL004 | 2 | 여러 CTE와 중첩 EXISTS에서 NOT IN의 서브쿼리만 찾습니다. NULL 가능성과 대안의 결과 동등성을 판단하려면 제약조건과 실제 데이터가 필요합니다. |
| SQL005 | 4 | 중첩 NOT, 괄호, AND로 나뉜 그룹과 서브쿼리 WHERE에서 그룹당 하나씩 보고합니다. JOIN ON, HAVING의 그룹은 범위 밖입니다. |
| SQL006 | 9 | CTE, 저장 프로시저, 집합 연산, APPLY의 SELECT DISTINCT 키워드를 찾습니다. COUNT(DISTINCT), IS DISTINCT FROM, GROUP BY는 별도 문맥입니다. |

**Needs Investigation** · EXISTS 안에서 `DISTINCT` 및 `OFFSET/FETCH`가 결합되면 중복 제거 후의 행 수가 존재 여부에 영향을 줄 수 있습니다. 이 조합과 콜레이션에 의존하는 대괄호 범위의 실제 비교는 이번 합성 검증에 포함하지 않았습니다. 스키마나 실행 환경을 필요로 하는 결과와 성능은 별도 검증 대상입니다.

## 전체 검증과 Phase 4-B 인계

| 검증 | 기준선 | 수정 후 |
| --- | --- | --- |
| xUnit | 111건 통과 | 138건 통과, 실패 0건 |
| Vitest | 7건 통과 | 7건 통과, 실패 0건 |
| 백엔드·프런트엔드 빌드 | 통과 | 통과. Vite의 기존 Monaco 번들 크기 경고 유지 |
| 실제 Chrome | — | 168행 복합 SQL에서 8개 진단의 정렬 및 선택 범위, 키보드·클릭, 편집 후 무효화, 빈 결과 및 구문 오류 확인 |

백엔드 수정본은 사용 중인 API와 분리된 출력 경로에서 빌드했으며 Chrome은 별도 루프백 포트의 수정본을 사용했습니다. `sql-accuracy`와 `sql-verification`의 SKILL.md를 직접 읽어 적용했습니다. 두 스킬을 별도 도구로 호출한 기록은 없습니다.

Phase 4-B에서는 개선 SQL 후보의 적용 조건을 먼저 정의할 수 있습니다. 컬럼 바인딩, NULL 제약, 데이터 형식과 콜레이션, 조인 카디널리티, 반환 결과의 동등성이 필요한 후보는 해당 근거를 명시해야 합니다. 실행계획 분석을 추가할 경우 SQL 정적 진단과 별도의 파일 입력으로 다루고, 추정 계획과 실제 실행에서 수집한 정보의 차이를 표시할 수 있습니다.
