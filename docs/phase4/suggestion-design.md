# Phase 4-B 개선 후보와 검증 가이드

## 사용 방법

Monaco에 SQL을 입력하고 **SQL 분석**을 누릅니다. 결과 카드의 **적용 조건과 검증 체크리스트**를 열면 전제조건, 의미 변경 위험, 검증 절차를 확인할 수 있습니다. 조건을 충족한 카드에는 **조건부 SQL 후보 · 검증 전 예시**와 **후보 SQL 복사** 버튼이 표시됩니다. 복사하는 값은 조건식 조각이며 Monaco의 원본과 선택 범위에 영향을 주지 않습니다. 클립보드 접근에 실패하면 코드 영역에서 직접 복사할 수 있습니다.

## 응답 계약

기존 Finding의 `suggestion`, `verification`, `requiresExecutionPlan`, 위치 등은 기존 필드로 제공됩니다. 새 선택적 필드 `improvement`는 다음 값을 제공합니다.

| 필드 | 값 |
| --- | --- |
| `suggestionType` | `guidance` 또는 `conditional-sql` |
| `candidateSql` | 조건식 조각 또는 `null` |
| `preconditions` | 적용 전 확인할 스키마와 SQL 조건 |
| `semanticRisks` | 반환 결과가 달라질 수 있는 조건 |
| `verificationSteps` | 적용 여부를 판단하기 위한 검증 절차 |
| `confidence` | `high`. ScriptDom AST에서 탐지 구문 패턴을 확인한 정도 |
| `isPerformanceMeasured` | 항상 `false` |

이 신뢰도를 사용해 실제 성능 향상이나 결과 동등성을 예측할 수 없습니다. 이전 API 응답처럼 `improvement`가 생략된 경우 기존 카드 내용으로 표시합니다.

## 규칙별 정책

| 규칙 | 후보 정책 | 확인할 사항 |
| --- | --- | --- |
| SQL001 | 가이드 | 실제 스키마와 필요한 반환 컬럼·순서·별칭을 확인합니다. 클라이언트 매핑과 출력물 영향도 검토합니다. |
| SQL002 | 적격한 `YEAR(컬럼) = 정수`에만 반개방 연도 범위 조건 예시 | 컬럼 형식, 리터럴 해석, NULL, 연도 경계, 계산 열 인덱스와 실행계획을 확인합니다. |
| SQL003 | 가이드 | 접두어 검색이 요구사항에 맞는지 검토하고, 검색 데이터·인덱스·전체 텍스트 검색에 맞춰 반환 결과를 비교합니다. |
| SQL004 | 가이드 | 외부 비교식과 서브쿼리의 NULL 가능성, 데이터 형식, 빈 서브쿼리 및 대안의 반환 결과를 비교합니다. |
| SQL005 | 적격한 동일 컬럼의 OR 그룹에만 IN 조건 예시 | 컬럼 바인딩, 리터럴 형식, 콜레이션, NULL, 주변 조건의 논리적 그룹을 확인합니다. |
| SQL006 | 가이드 | 중복 제거 요구사항, JOIN으로 늘어난 행, 기본키·유일성 제약, 실행계획 및 제거 시 반환 결과를 확인합니다. |

### SQL002 연도 범위

`WHERE` 조건에서 AST가 왼쪽에 한정되지 않은 내장 YEAR 호출, 값 인자에 단순 컬럼 참조, 오른쪽에 **1753~9998** 정수 리터럴을 갖는 등호 비교를 확인할 때 후보를 생성합니다. 예를 들어 `YEAR(OrderDate) = 2026`에는 `(OrderDate >= '20260101' AND OrderDate < '20270101')`를 제시합니다.

상·하한이 모두 `datetime` 범위에 들어가는 연도만 지원합니다. 날짜 구분자가 없는 네 자리 연도의 `yyyyMMdd` 경계를 사용합니다. 기존 위치는 YEAR 호출을 가리키며, 후보 조각의 적용 단위는 **등호 비교식 전체**입니다. `MONTH`, `CAST`, `CONVERT`, 역방향 비교, 변수, 복합식, 명시적 `COLLATE` 및 범위 밖 연도에는 가이드를 제공합니다. [SQL Server datetime](https://learn.microsoft.com/en-us/sql/t-sql/data-types/datetime-transact-sql?view=sql-server-ver15) · [YEAR](https://learn.microsoft.com/en-us/sql/t-sql/functions/year-transact-sql?view=sql-server-ver16)

후보 적용 전에 컬럼이 `date`, `datetime`, `datetime2`인지 확인하세요. 날짜 문자열과 숫자, `time`, `datetimeoffset`, `smalldatetime`의 변환·경계는 해당 타입을 확인한 뒤 별도로 검토해야 합니다. NULL과 양쪽 경계의 직전·정각 값을 포함해 결과를 비교하세요.

### SQL005 IN 목록

SQL005가 검출한 OR 그룹 전체가 구문상 동일한 컬럼 표기와 같은 종류의 리터럴을 동등 비교할 때만 생성합니다. 값은 0~2,147,483,647 범위의 정수 리터럴, 일반 문자열 또는 Unicode 문자열 중 하나로 통일되어야 합니다. 양쪽을 바꾼 동등 비교는 지원하며 원본 리터럴 순서, 식별자 인용 및 문자열의 따옴표 이스케이프를 보존합니다. 예를 들어 `Status = 'A' OR Status = 'B' OR Status = 'C'`에는 `(Status IN ('A', 'B', 'C'))`를 제시합니다.

서로 다른 컬럼 표기, 명시적 `COLLATE`, 서로 다른 리터럴 종류, 변수, NULL 리터럴, 연산식, 서브쿼리 및 중간 AND나 괄호가 그룹 멤버를 이루는 경우에는 가이드를 제공합니다. 변경할 때 기존 OR 그룹과 주변 AND·OR·NOT의 바인딩을 지키고, NULL과 일치·불일치에서 반환 결과와 읽기량을 비교하세요. [SQL Server IN과 OR 비교](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/in-transact-sql?view=sql-server-ver16)

## 검증 범위와 Phase 4-C 인계

후보는 AST에서 허용한 조건식 조각입니다. 합성 예제의 생성 결과와 T-SQL 파싱을 테스트했으며, 스키마 결합, SQL Server 실행 및 의미 동등성은 별도 검증이 필요합니다. 실행계획을 도입할 때는 사용자가 제공한 계획 파일을 별도 입력으로 받고, 원본과 후보의 계획 비교에서 추정 값과 실제 실행에서 수집된 값을 구분할 수 있습니다. 반환 결과 검증은 계획 비교와 독립적으로 남습니다.
