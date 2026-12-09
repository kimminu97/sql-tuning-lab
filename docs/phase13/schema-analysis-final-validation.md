# Phase 13-B-5 오프라인 스키마 및 바인딩 최종 검증

2026-12-08에 Phase 13-B-4의 변경 24개, xUnit 950개 및 기존 Chrome 검증 기록을 대조했다. `23b6aa3`으로 로컬 `main`에 fast-forward했고, 이번 변경은 `codex/phase-13-b-5` 작업 트리에 미커밋으로 남겼다.

## 검증 범위와 독립 표본

현재 기능은 사용자가 제공한 DDL 또는 .sqlschema.json V1의 오프라인 스냅샷으로 지원하는 직접 객체와 컬럼의 근거를 표시한다. 입력 수락, 객체·컬럼 기록, 바인딩, 자료형, 쿼리 문맥의 NULL, 개선 전제조건, 생성 구문, 실제 결과 동등성과 실측 성능을 구분했다. 수집 자료에 객체가 없으면 권한 제한·미수집·미지원이 모두 가능하다. [스키마 설계](../phase12/schema-aware-analysis-design.md) · [Metadata Visibility](https://learn.microsoft.com/en-us/sql/relational-databases/security/metadata-visibility-configuration)

기존 독립 파일은 바인딩 18개와 전제조건 19개다. 13-B-3 개선 Golden 127개 중 DDL을 직접 첨부한 53개의 결과도 전체 회귀에서 다시 확인했다. 기존 DDL·카탈로그 공통 모델 테스트는 Id·K·D·Payload·Rate·V의 기반 자료형·바이트와 명시적 NULL을 대조하고, DDL에서 생략한 NULL과 카탈로그에 기록한 NULL 값을 각각 유지한다. [기존 바인딩](../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-binding.json) · [기존 전제조건](../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-preconditions.json) · [개선 SQL Golden](../../backend/SqlTuningLab.Tests/Fixtures/Golden/rewrite-safety.json)

| 신규 독립 xUnit 단위 | 개수 | 수기로 정한 기대값 |
| --- | ---: | --- |
| 컬럼 바인딩과 문맥 | 52 | 상태, 기반형, NULL, 해당 SQL009 생성 정책 |
| 카탈로그 컬럼 수집 범위 | 3 | 전체 제공에서만 비한정 컬럼의 유일성을 확인 |
| JSON 오류·모순 | 8 | 목표 스냅샷을 거부 |
| DDL 잘못된 선언 매개변수 | 6 | 기본값으로 대체하지 않고 거부 |
| 자료형별 바이트·MAX | 41 | 선언 저장 길이와 정밀도 경계 |
| 스칼라 별칭형 | 2 | 선언이 제공돼도 기본형 전용 초안에서 제외 |
| 제약조건과 DB별 object_id | 2 | PK 복합 컬럼, UNIQUE·CHECK의 NULL 한계, DB별 ID 독립 |
| 합계 | 114 | 전체 신규 통과 114 |

동일 114개를 기준 바이너리와 수정본으로 대조했다. **기준 84 통과·30 실패, 수정 114 통과·0 실패**다. 독립 표본은 SQL Server 실행 결과나 전체 SQL 정확도의 통계로 사용하지 않는다. [신규 독립 기대값](../../backend/SqlTuningLab.Tests/SchemaFinalGoldenTests.cs)

## DDL·JSON 및 자료형

DDL은 USE·GO의 데이터베이스 문맥, CREATE TABLE·CREATE INDEX, 직접 제약조건 및 ALTER TABLE ADD, CREATE TYPE AS TABLE을 읽는다. 명시적인 NULL/NOT NULL, PK의 NULL 근거, IDENTITY·계산 열·DEFAULT·CHECK 및 COLLATE 기록을 구분했다. NULL 선언 생략의 경우 기본 설정을 확정할 자료가 없으면 미기록을 유지한다. SET이나 컨텍스트를 통해 실제 SQL Server가 적용한 값은 오프라인에서 확정하지 않는다. 인덱스가 테이블보다 먼저 나오거나 외부 객체를 변경하는 코드는 미해결 이슈로 남고, 덮어쓰기·분기·동적 DDL과 같은 확정할 수 없는 정의를 최종 정의처럼 사용하지 않는다. 미지원 ALTER·DROP의 이름이 Collation 또는 기본 스키마에 따라 기존 테이블을 가리킬 수 있으면 해당 기존 정의를 부분 확인으로 표시한다. 이미 확인된 충돌은 유지한다. [CREATE TABLE 및 NULL 기본 규칙](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-table-transact-sql) · [CREATE TYPE](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-type-transact-sql)

JSON V1에서는 필수 속성, 중복 속성, 중복 DB별 객체 및 컬럼 ID, 인덱스 키 순서, 인덱스·제약조건 참조, 자료형과 숫자 범위, 빈 목록·null·false·0, 스키마 버전과 입력 한도를 확인했다. 선언 자료형과 시스템형이 다른데 별칭이 아니라고 표시한 경우와 PK가 참조하는 컬럼이 NULL 허용이라고 명시한 경우는 모순으로 거부한다. 일반 카탈로그는 개별 객체의 제공 상태와 전체 컬럼 수집 범위를 각각 유지한다. 일부 컬럼 누락은 비한정 컬럼의 유일성 근거가 될 수 없다. 잘못된 JSON을 적용하면 화면의 기존 스냅샷을 보존한다. [sys.columns](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-columns-transact-sql) · [sys.types](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-types-transact-sql)

스칼라 별칭형은 이름과 별칭 여부를 표시한다. 현재 모델에서 기반형·자료형 Schema·자료형 ID를 독립적으로 확인할 수 없는 DDL은 이를 추측하지 않는다. 별칭형의 기반형이 int여도 SQL009의 기본 int 정책에서 차단한다. `sysname`, CLR, `sql_variant`, `rowversion`·`timestamp`, XML, 공간형과 새 엔진 자료형은 XML/날짜/int 등으로 임의 변환하지 않는다. `float`는 선언 정밀도 1~53과 4·8바이트의 관계를 검증하고, 범위를 넘는 정수 인자를 생략한 것처럼 해석하지 않는다.

문자·이진 길이와 카탈로그의 바이트를 구분했다. nchar·nvarchar는 선언 단위의 2배이고 MAX는 `-1`을 그대로 유지한다. UTF-8 문자열의 저장 바이트와 Unicode 보충 문자의 개수·표시 폭을 같다고 보지 않는다. decimal/numeric의 9/10·19/20·28/29 자리 경계와 5/9/13/17바이트, datetime2·time·datetimeoffset의 scale 경계, 기본값과 잘못된 scale을 대조했다. 카탈로그 바이트는 물리 행 압축이나 binary 변환 결과의 크기를 보장하지 않는다. [decimal과 numeric](https://learn.microsoft.com/en-us/sql/t-sql/data-types/decimal-and-numeric-transact-sql) · [datetime2](https://learn.microsoft.com/en-us/sql/t-sql/data-types/datetime2-transact-sql) · [float와 real](https://learn.microsoft.com/en-us/sql/t-sql/data-types/float-and-real-transact-sql)

## 객체·컬럼·쿼리 범위

현재 풀이는 ScriptDom 식별자 구성으로 Database·Schema·Object를 분리한다. 같은 object_id의 서로 다른 DB, 같은 테이블명의 다른 Schema, 대괄호와 큰따옴표, 내부 공백·점·닫는 대괄호, 한글과 보충 Unicode, 서버 한정 이름을 대조했다. 기본 Schema 또는 다른 DB에서 생략한 Schema에 근거가 부족하면 보류한다. DDL이 특정 DB를 명시하지 않은 정의는 선택한 문맥에서만 사용할 수 있다. 원격 서버의 네 부분 이름을 로컬과 연결하지 않는다. [Database identifiers](https://learn.microsoft.com/en-us/sql/relational-databases/databases/database-identifiers)

Collation은 식별 후보의 보수적 충돌 감지에만 사용한다. 대소문자·악센트·폭·가나·정규화에 따른 잠재 충돌이 있으면 정확히 같은 표기가 하나여도 단독 바인딩을 확정하지 않는다. 문자열을 같은 객체로 합치지 않으며, 잠재 모호함과 이미 확인된 정의 충돌을 별도로 표시한다. 컬럼 값 Collation을 객체 식별 규칙으로 사용하지 않는다. 13-B-3의 NOT IN 상관 별칭 보호는 그대로 적용된다. 실제 DB·tempdb·서버 Collation, 이진 Collation과 Unicode 비교의 모든 조합은 미검증이다. [Collation과 Unicode](https://learn.microsoft.com/en-us/sql/relational-databases/collations/collation-and-unicode-support)

| 52개 독립 바인딩 단위 | 수 |
| --- | ---: |
| 정확한 연결 | 20 |
| 올바른 보류 · 모호 | 10 |
| 올바른 보류 · 문맥 미확인 | 10 |
| 올바른 보류 · 미지원 | 9 |
| 올바른 보류 · 미기록 | 2 |
| 올바른 보류 · 확정 충돌 | 1 |
| 잘못된 연결·누락·과도한 보류 | 0 |

비한정 컬럼은 가장 가까운 Query Block을 먼저 검사한다. 관련 로컬 정의와 컬럼 목록이 충분히 기록되어 있고 대상 컬럼이 없을 때 외부 후보를 확인한다. 일부 객체나 컬럼이 빠진 경우에는 외부 바인딩도 단정하지 않는다. 명시적 별칭은 내부에서 외부 별칭을 가릴 수 있고, 별칭이 있는 테이블의 원래 이름을 별도 참조로 등록하지 않는다. 일반 파생 테이블이 외부 FROM의 별칭을 사용하는 경로와 APPLY 오른쪽이 이후에 등장하는 테이블을 참조하는 경로를 차단했다. APPLY 오른쪽은 해당 왼쪽 입력에 한해 직접 컬럼을 바인딩한다. [서브쿼리 이름 규칙](https://learn.microsoft.com/en-us/sql/relational-databases/performance/subqueries) · [FROM·JOIN·APPLY](https://learn.microsoft.com/en-us/sql/t-sql/queries/from-transact-sql)

CTE의 외부 컬럼 목록, 이전 CTE 참조, 파생 테이블의 직접 별칭 투영과 명시적 출력 목록을 대조했다. 결과 이름이 잠재 충돌하거나 UNION·재귀·계산·함수·SELECT * 등으로 결과 자료형을 확정할 수 없는 경우를 보류한다. [CTE](https://learn.microsoft.com/en-us/sql/t-sql/queries/with-common-table-expression-transact-sql)

## NULL·제약조건·임시 객체

직접 연결 20개 중 기대 NULL 불가는 12개, 가능은 7개, 미기록은 1개였으며 전부 일치했다. LEFT·RIGHT·FULL과 중첩 JOIN에서 보존 쪽과 확장 쪽, CROSS·OUTER APPLY의 직접 투영을 대조했다. `WHERE ... IS NOT NULL`이 있더라도 복합 조건을 해석해 기존 NULL 문맥을 자동 승격하지 않는다. SQL004의 알려진 NULL 위험 차단과 SQL009의 nullable int 변환은 서로 다른 정책으로 유지한다.

PK의 전체 구성 컬럼이 NULL 불가라는 근거와 복합 키 일부의 개별 유일성을 구분한다. UNIQUE, 필터 인덱스, DEFAULT, FK 및 CHECK는 개별 컬럼이나 결과의 NULL 불가, 1:1 관계와 값 범위를 자동 증명하지 않는다. CHECK 정의·활성·신뢰의 누락을 구분하며, DDL 선언에는 운영 신뢰 상태를 채우지 않는다. CHECK에서 UNKNOWN이 가능한 `Qty >= 0`을 `Qty IS NOT NULL`로 재해석하지 않는다. [sys.key_constraints](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-key-constraints-transact-sql) · [sys.check_constraints](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-check-constraints-transact-sql)

임시 테이블의 직접 생성과 GO 사이 참조, DROP 후 재생성, 분기 선언, 글로벌 임시 객체, tempdb 이름 모호함, 원격 범위 및 외부 호출 영향을 대조했다. 수명이나 컴파일 경로가 불명확하면 보류한다. 테이블 변수는 Batch·Procedure 범위를 유지하며, READONLY TVP는 선언된 Table Type을 사용하고 동명 일반 테이블의 정의를 가져오지 않는다. 재정의와 여러 호출의 전체 제어 흐름 정확성은 13-B-6 범위다.

## 전제조건 및 서버 차단

52개 바인딩 평가에서 SQL009 자료형 전제조건 기대는 **충족 17, 불충족 3, 미확인 31, 충돌 1**이며 수정본이 모두 일치했다. 스키마에 알려진 별칭형이나 확정 충돌이 있으면 서버는 초안 및 전체 변경 문장을 null로 반환한다. 자료가 부족하면 기존 조건부 정책이 적용되며 UI는 해당 항목을 미확인으로 표시한다. 알려진 NULL이나 충돌을 미확인 근거로 덮지 않는다. SQL002·004·005·011과 SQL007·008·010의 스키마 가이드는 기존 독립 회귀 및 수정본 전체 테스트로 확인했다. 운영 DB 최신성, 실제 비교·변환 의미, OPPO 적용 여부 및 결과 동등성은 별도 근거가 필요하다.

## 메타데이터 추출과 환경 범위

읽기 전용 카탈로그 추출 SQL은 ScriptDom으로 변수 선언 2개와 SELECT 1개를 확인했고, 테이블 접근은 `sys.*`, SELECT INTO는 0건이다. 컬럼의 `user_type_id`로 선언 자료형을 연결하고 시스템형 조인은 시스템 ID와 자체 자료형 ID가 같은 행으로 제한한다. 인덱스·키·컬럼은 소유 object_id, index_id, column_id를 AST로 대조했다. FOR JSON PATH·INCLUDE_NULL_VALUES·JSON_QUERY의 배열·널 구조를 V1 합성 카탈로그와 검토했다. 기존 지원 정책은 JSON 추출 SQL Server 2016 이상이며, 2012·2014는 DDL 입력이다. 이번 검증은 실제 엔진의 호환성, 권한별 XML/JSON 출력, 카탈로그 바인딩 또는 SSMS 대용량 저장을 실행하지 않았다. [추출 SQL](../../frontend/src/schema/export-schema-metadata.sql) · [sys.tables](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-tables-transact-sql) · [sys.indexes](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-indexes-transact-sql) · [sys.index_columns](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-index-columns-transact-sql) · [FOR JSON](https://learn.microsoft.com/en-us/sql/relational-databases/json/format-query-results-as-json-with-for-json-sql-server)

Showplan과 같은 이름은 환경 확인의 대체 근거로 사용하지 않는다. 이름·DB/Schema·ColumnId 불일치, 사용자 환경 확인, 계획 및 스키마 교체, 기록과 맞지 않는 인덱스를 기존 회귀로 검증했다. 인덱스 구성 및 실제 제약 재현은 13-B-6으로 남긴다.

## 수정 전후 동일 반례

| ID | 최소 재현 | 수정 |
| --- | --- | --- |
| B5-01 | `[Cafe]`와 `[Café]` 또는 `[X]`와 `[Ｘ]` 객체·컬럼·별칭 동시 존재 | `SchemaLookup`, `SchemaBinder`, `SchemaLocals`에 잠재 이름 충돌을 적용하고 정확한 단일 식별 근거가 없는 경우 보류한다. |
| B5-02 | 로컬 컬럼이 없는 상관 쿼리, 일반 파생 테이블의 `x.K`, APPLY 뒤에 선언한 `y.K` | `SchemaBinder`에서 로컬 수집 완전성, 합법적인 외부 탐색, APPLY에서 보이는 왼쪽 입력을 분리한다. |
| B5-03 | `CREATE TABLE dbo.A(K int);` 다음 `ALTER TABLE dbo.a ALTER COLUMN K varchar(20);` | `SchemaDdl`에서 변경 후보를 이름 그룹으로 찾아 이전 타입의 확인 상태를 해제하고 확정 충돌은 유지한다. |
| B5-04 | `SELECT ... FROM OtherDb..A` 또는 DB가 생략된 DDL을 다른 DB의 객체로 조회 | `SchemaLookup`에서 현재 기본 Schema와 스코프 없는 DDL의 적용 DB를 제한한다. |
| B5-05 | JSON에 `name=DifferentName, systemName=int, alias=false` 또는 PK 컬럼을 nullable로 기록 | `SchemaInput`이 일관되지 않은 스냅샷을 거부한다. |
| B5-06 | `float(54)`, `CREATE TYPE dbo.AliasInt FROM int` 뒤 별칭형 컬럼에 `ISNULL(K,0)=0` | `SchemaTypes`가 잘못된 선언을 거부한다. `SchemaDdl`은 스칼라 별칭형 선언이 테이블 전체를 불명확하게 만들지 않도록 하고, 알려진 별칭형의 SQL009 초안은 차단한다. |

기준의 각 실패와 현재 기대값은 같은 테스트 ID로 재현 가능하다. 예제는 모두 합성 자료다. [114개 독립 회귀](../../backend/SqlTuningLab.Tests/SchemaFinalGoldenTests.cs)

## 테스트·성능·정보 보호

| 검사 | 기존 고유 | 신규 | 현재 고유 | 이번 통과 |
| --- | ---: | ---: | ---: | ---: |
| xUnit | 950 | 114 | 1,064 | 1,064 |
| Vitest | 273 | 0 | 273 | 273 |
| 실제 Chrome E2E | 71 | 1 | 72 | 20 |
| Windows 호스트 | 4 | 0 | 4 | 미실행 |
| 합계 | 1,298 | 115 | 1,413 | 1,357 |

`dotnet build` 경고·오류 0건, 전체 `dotnet test`, Node 24.22.3의 로컬 TypeScript·Vite 빌드와 Vitest 전체를 확인했다. Vite의 기존 대형 진입 청크 경고는 남아 있다. 실제 Chrome 158 및 로컬 ASP.NET Core로 18·49~52·55~66·69·70·72를 실행했다. 초기 새 브라우저 시나리오에서 동일 문구의 다른 전제조건을 선택하는 테스트 탐색자 오류를 바로잡았다. 최종 실행 실패·취소·건너뜀은 0건이다. Chrome 52개와 Windows 호스트 4개는 이번에 실행하지 않았고, 동일 테스트의 재실행은 고유 수에 합산하지 않았다.

실제 로컬 API에 기준과 수정본의 동일 합성 입력을 전송했다. `CREATE TYPE ... FROM int`가 포함된 별칭형 컬럼과 중복 정의 뒤 미지원 ALTER가 등장한 충돌 사례에서 기준은 모두 미확인으로 처리해 초안 2건을 반환했다. 수정본은 각각 불충족과 충돌로 구분해 2건을 차단했다. 클라이언트에 임의 충족 값을 넣어도 서버는 제출 스키마를 다시 평가했다. 10 MiB 초과와 DDL 100만 자 초과는 413, 2,001객체는 400으로 반환했으며 스냅샷을 반환하지 않았다.

### 성능

동일한 합성 DDL·카탈로그 JSON으로 10·100·500·1,000·2,000객체를 비교했다. 각 테이블에 컬럼 4개, 명시적 PK, 인덱스 1개를 두고 최대 60개의 LEFT JOIN과 SQL009 후보에서 수집했다. API는 워밍업 2회 후 5회, Chrome은 워밍업 1회 후 3회의 중앙값이다. 파일 적용은 1440×900 뷰포트에서 화면이 표시된 뒤 두 프레임까지 포함했다.

| 객체 | DDL API 기준 → 최종 | JSON API 기준 → 최종 | 평가 API 기준 → 최종 | 생성 API 기준 → 최종 | Chrome 최초 표시 / 교체 기준 → 최종 |
| ---: | ---: | ---: | ---: | ---: | --- |
| 10 | 3.63 → 4.39ms | 3.67 → 4.09ms | 5.88 → 7.71ms | 3.90 → 3.75ms | 63.01 → 62.11ms / 66.89 → 67.41ms |
| 100 | 27.32 → 26.58ms | 13.41 → 14.22ms | 25.42 → 23.86ms | 12.28 → 10.78ms | 73.71 → 75.52ms / 98.57 → 83.82ms |
| 500 | 33.23 → 34.97ms | 32.86 → 41.71ms | 25.90 → 33.09ms | 26.81 → 26.97ms | 139.37 → 133.81ms / 217.52 → 199.88ms |
| 1,000 | 72.24 → 62.90ms | 64.43 → 46.08ms | 42.20 → 37.78ms | 47.62 → 30.95ms | 173.89 → 186.22ms / 333.37 → 349.68ms |
| 2,000 | 123.08 → 123.51ms | 109.79 → 102.70ms | 66.09 → 76.51ms | 65.46 → 72.92ms | 242.19 → 243.60ms / 584.46 → 633.01ms |

2,000객체 서버 기록에서 DDL 파싱 83.25 → 92.63ms, DDL 정규화 9.67 → 16.84ms, JSON 파싱·형식 검증 44.02 → 46.04ms, JSON 정규화 8.71 → 12.41ms였다. 객체 인덱스는 0.52 → 1.00ms, JOIN과 NULL 확장을 포함한 바인딩은 0.51 → 0.79ms, 전제조건은 0.17 → 0.21ms였다. 사용한 입력에서 두 빌드의 각 응답 크기는 같았다. 2,000객체는 DDL 3,289,254, JSON 3,230,152, 평가 95,921, 초안 2,179바이트다. 큰 표본에서 일부 시간이 늘었다. 이 측정만으로 전송·정규화와 화면 교체에 기여한 비용을 분리할 수 없다. 13-B-8·9의 단계별 분석 항목에 남긴다. 이름 후보를 찾을 때는 DB·Schema·이름 키나 미확정 대상의 이름 그룹을 조회하며, 각 컬럼마다 전체 객체를 다시 읽는 검색은 추가하지 않았다.

Markdown·HTML과 프로젝트 JSON은 스키마 식별자, 원본 DDL·SQL, 계산 열·DEFAULT·CHECK·필터, 스키마 파일 원문과 생성 SQL을 기본 내보내기에 자동 포함하지 않는다. Chrome 회귀는 합성 표식과 로컬 API를 사용한다. 입력 크기 10 MiB, DDL 100만 자, 객체 2,000개, JSON 깊이 및 API 요청 한도를 유지했다. 실제 업무 데이터, 서버 연결, DDL·SQL 실행 및 운영 성능은 검증 범위 밖이다.

## Phase 13-B-6 인계

Missing Index 그룹·Equality·Inequality·Include·ColumnId, Key 순서와 접두부, 묵시적 클러스터형 키, 필터·유일성·비활성·가상 인덱스, 선언 Key 바이트와 버전 제한, SQL 초안과 안전한 DDL 범위를 대조한다. 프로시저 객체 읽기·쓰기, 임시 객체 재정의·수명, 분기와 제어 흐름, 반복 UPDATE, 동적 SQL·외부 호출의 보류를 정리한다. 13-B-7의 B1-01~03 및 13-B-4 파서·응답 크기·500노드·UInt64 집계 인계를 유지한다. [검증 계획](final-quality-validation-plan.md) · [백로그](final-quality-backlog.md)
