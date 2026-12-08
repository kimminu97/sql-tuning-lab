# Phase 13-B-3 개선 SQL 생성 안전성 검증

2026-12-08, Windows 로컬 작업 트리 `codex/phase-13-b-3`에서 검증했다. Phase 13-B-2의 6개 파일과 SQL008 회귀를 확인한 뒤 `b7baf8d`를 로컬 `main`에 fast-forward로 통합했다. 이번 단계 변경은 검토용 작업 트리에 미커밋으로 남겼다.

## 지원 계약과 검증 단위

원본이 ScriptDom으로 파싱되는지, 선택한 규칙·패턴에 해당하는지, 정확한 범위에서 초안 AST를 생성했는지, 제출된 스키마 전제조건을 평가했는지, 독립 모델에서 의미가 일치하는지를 각각 확인했다. SQL Server에서의 결과 동등성과 실측 성능은 미검증 상태다. [기존 후보 설계](../phase12/sql-rewrite-candidate-design.md) · [오프라인 스키마 설계](../phase12/schema-aware-analysis-design.md) · [종합 분석 설계](integrated-tuning-analysis-design.md)

기존 표본은 개선 후보 Golden 54쌍(초안 14, 보류·미지원 40), 제한된 논리 모델 31건, 스키마 바인딩 18건, 전제조건 19건이다. 신규 Golden은 합성 SQL과 DDL로 구성한 규칙·패턴·범위 127쌍이다. 표현식의 정확한 변경 내용과 시작 앵커, 예상 상태 및 SQL011 두 분기의 전체 예상 SELECT를 수기로 작성했다. 기존과 신규 데이터셋은 각자의 판정 단위를 유지한다. [기존 Golden](../../backend/SqlTuningLab.Tests/Fixtures/Golden/rewrite-candidates.json) · [신규 Golden](../../backend/SqlTuningLab.Tests/Fixtures/Golden/rewrite-safety.json) · [독립 검증 코드](../../backend/SqlTuningLab.Tests/RewriteSafetyGoldenTests.cs)

| 규칙과 패턴 | 평가 단위 | 후보 탐지 TP / FP / FN / TN | 초안 생성 | 스키마 차단 | AST·바인딩 형태 보류 또는 미지원 |
| --- | ---: | ---: | ---: | ---: | ---: |
| SQL002 YEAR, YEAR + MONTH, CAST, CONVERT | 35 | 20 / 0 / 0 / 15 | 10 | 10 | 15 |
| SQL004 NOT IN → NOT EXISTS | 29 | 14 / 0 / 0 / 15 | 7 | 7 | 15 |
| SQL005 OR → IN | 17 | 5 / 0 / 0 / 12 | 5 | 0 | 12 |
| SQL009 ISNULL, COALESCE | 27 | 16 / 0 / 0 / 11 | 5 | 11 | 11 |
| SQL011 선택적 NULL 파라미터 | 19 | 4 / 0 / 0 / 15 | 4 | 0 | 15 |
| 합계 | 127 | 59 / 0 / 0 / 68 | 31 | 28 | 68 |

후보 탐지는 특정 원문의 패턴·범위 조합이 `eligible`인지 평가한다. 스키마에서 차단된 28쌍은 해당 구조가 탐지되었으므로 TP에 포함된다. 68쌍의 TN은 해당 조합에 대한 생성 보류 또는 미지원이다. 같은 SQL 안의 다른 독립 후보는 이 판정의 분모에 포함되지 않는다. 생성 31쌍에는 스키마 부재, 계산 열, 일부 바인딩·Collation·실행 문맥 미확인으로 조건부 제시된 초안이 포함된다. 표본은 실제 SQL 정확도 추정치로 사용하지 않는다.

## 규칙별 반례와 의미

### SQL002 날짜형과 경계

직접 컬럼의 지원되는 YEAR 비교, 같은 컬럼의 인접 YEAR·MONTH AND, 스타일 없는 날짜 CAST·CONVERT의 유효한 8자리 `yyyyMMdd` 비교를 점검했다. 시작일 자정을 포함하고 다음 기간의 자정을 제외한다. 윤년 2024년과 2000년, 평년 1900년, 12월에서 다음 해로 넘어가는 경우, 0001년과 9999년, NULL을 별도로 검증했다. 월 0·13, 9999년 12월과 마지막 일자, 다른 컬럼·별칭, OR 혼합, 잘못되거나 모호한 날짜, 두 자리 연도와 변환 스타일은 해당 후보를 보류했다.

공식 자료형 범위는 `date`·`datetime2`가 0001-01-01부터 9999-12-31, `datetime`이 1753-01-01부터 9999-12-31, `smalldatetime`이 1900-01-01부터 2079-06-06이다. 기존 YEAR 정책은 1753~9998 및 `date`·`datetime`·`datetime2`를 지원한다. YEAR의 `smalldatetime`은 차단을 유지하고, 월·일 후보는 두 경계를 저장형으로 나타낼 수 있는지 평가한다. 예를 들어 2079-06-05의 다음 날은 범위 안에 있고 2079-06-06의 다음 날은 범위를 벗어난다. 날짜형 별칭, 문자열, 숫자 코드, `time`, `datetimeoffset`은 알려진 스키마로 차단한다. 스키마가 없으면 실제 자료형, 정밀도와 리터럴 해석을 확인해야 한다. `SET LANGUAGE`, `SET DATEFORMAT` 및 저장형 반올림은 실제 세션에서 미검증이다. [SQL Server 날짜 및 시간 자료형](https://learn.microsoft.com/en-us/sql/t-sql/functions/date-and-time-data-types-and-functions-transact-sql) · [CAST 및 CONVERT](https://learn.microsoft.com/en-us/sql/t-sql/functions/cast-and-convert-transact-sql)

### SQL004 NULL, 빈 집합, 이름 해석

외부 값과 내부 결과 모두 쿼리 문맥에서 비NULL인지 검사한다. 외부 NULL과 빈 내부 집합에서 원본 `NOT IN`은 TRUE다. 외부에 `IS NOT NULL`을 붙이면 그 행이 사라진다. 내부에 NULL만 있거나 불일치 값과 NULL이 섞이면 `NOT IN`은 UNKNOWN이 될 수 있고 일치 행이 없는 `NOT EXISTS`는 TRUE다. 중복 일치·불일치와 정수 경계도 따로 점검했다. OUTER JOIN·APPLY의 NULL 확장, 직접 CTE·파생 투영, 임시 객체, 일부 객체 미기록, 스키마 충돌을 쿼리 문맥과 함께 대조했다.

AST에서 별칭으로 한정된 직접 컬럼, 지원하는 단일 FROM과 내부 조건을 검사한다. 내부 WHERE의 OR는 상관 조건과 결합할 때 기존 그룹으로 유지한다. 같은 이름의 별칭, 내부 비한정 컬럼, 외부 참조 내부 조건, 여러 FROM, TOP·OFFSET·GROUP BY·UNION과 복합·비결정적 투영은 해당 형태를 보류한다. 내부 DISTINCT는 기존 지원 검증에 포함했다. 서로 다른 내장 비교형은 스키마에서 차단하고 문자열의 Collation 근거가 부족하면 조건을 표시한다. SQL Server 2017부터 ANSI_NULLS는 항상 ON이다. 이전 버전의 세션 의미는 별도 확인이 필요하다. [NULL 및 UNKNOWN](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/null-and-unknown-transact-sql) · [IN 및 NOT IN](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/in-transact-sql) · [EXISTS](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/exists-transact-sql) · [SET ANSI_NULLS](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-ansi-nulls-transact-sql)

### SQL005 숫자 리터럴과 Collation

같은 직접 컬럼의 연속된 단순 동등식이 공통 리터럴 계열일 때만 기존 IN 후보를 검토한다. 반복 리터럴, 선행 0, int 최대값, Unicode 접두사와 이스케이프, 후행 공백·문자열 길이, 원래 그룹 바깥 AND를 확인했다. 명시적 COLLATE, NULL 비교, 변수·함수, 서로 다른 컬럼, 혼합 리터럴과 decimal·int 범위 밖 리터럴은 보류했다. 음수 리터럴은 현재 AST 후보 범위 밖이며, 독립 정수 모델은 음수·int 최소값을 포함한다. SQL Server는 int 범위를 넘는 정수 상수를 bigint로 자동 승격하지 않으며 decimal로 다룰 수 있다. 문자열의 코드페이지·패딩·Collation 및 다른 자료형의 암시적 변환은 조건부 검토 범위다. [정수 자료형](https://learn.microsoft.com/en-us/sql/t-sql/data-types/int-bigint-smallint-and-tinyint-transact-sql) · [자료형 우선순위](https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-type-precedence-transact-sql) · [Collation 우선순위](https://learn.microsoft.com/en-us/sql/t-sql/statements/collation-precedence-transact-sql)

### SQL009 ISNULL과 COALESCE의 인자와 자료형

지원 대상은 직접 컬럼과 같은 비음수 int 리터럴을 대체값·비교값으로 사용한 양의 WHERE 동등식이다. COALESCE는 지원하는 두 인자 형태만 평가한다. int의 NULL·0·다른 정수·최대값과 OUTER JOIN이 NULL을 확장하는 상황을 대조했다. 문자형, 별칭형, tinyint·smallint·bigint·decimal·float는 현재 스키마 정책으로 차단한다. 컬럼 미기록이나 계산 열은 미확인 상태를 유지한다. 대체값 불일치, 복잡한 표현식, 다중 인자, NOT·CASE·JOIN ON·투영·UPDATE 등의 문맥에서는 해당 형태를 보류했다. ISNULL의 첫 인자 자료형과 문자열 잘림, COALESCE의 자료형 우선순위 및 여러 번 평가될 수 있는 인자는 독립적인 의미 차이 근거다. [ISNULL](https://learn.microsoft.com/en-us/sql/t-sql/functions/isnull-transact-sql) · [COALESCE](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/coalesce-transact-sql)

### SQL011 선택적 파라미터와 실행 문맥

단일 지원 SELECT에서 `컬럼 = @p OR @p IS NULL`과 나머지 필터를 독립 대조했다. 두 분기는 같은 문장 형태를 유지하며 SELECT 한 개씩을 포함한다. TOP WITH TIES, ORDER BY, OPTION 및 FOR JSON/XML이 AST에 남는지 검사했다. 여러 선택 조건, IF·WHILE·TRY 내부, SELECT INTO·할당, CTE·UNION·INSERT, sentinel 비교, JOIN·GROUP BY와 시퀀스 등의 미지원 문맥을 보류했다. 쿼리 문맥을 검증할 수 있는 스키마가 있어도 실행 문맥은 미확인이다. 후속 `@@ROWCOUNT`·`@@ERROR`, 결과 집합·메타데이터, 오류 및 컴파일 시점, 순서, 계획 캐시는 수동 확인 항목이다. OPPO는 SQL Server 2025에서 데이터베이스 호환성 수준 170과 설정이 전제되며 실제 적용은 실행계획의 근거가 필요하다. [OPPO 문서](https://learn.microsoft.com/en-us/sql/relational-databases/performance/optional-parameter-optimization)

## UTF-16 원문 범위와 생성 AST

원문의 수기 앵커에서 토큰 위치를 계산하고 ScriptDom이 반환한 UTF-16 시작·길이·행·열, Statement 키, Query Block 시작과 대조했다. 한글·Unicode 식별자, 이모지 주석과 CRLF, LF, 이스케이프된 대괄호, 큰따옴표와 QUOTED_IDENTIFIER, 문자열 내부의 SQL 키워드·세미콜론, 여러 배치와 중복 표현식, 같은 진단의 겹치는 대안을 포함했다. 전체 파일 자동 병합은 기존 설계 범위 밖이다.

표현식 후보는 수기 예상 텍스트와 편집 범위 바깥 원문을 비교하고 원래 문장형의 단일 AST임을 확인했다. SQL011은 단일 IF의 `@p IS NULL`과 각 BEGIN/END 안의 단일 SELECT를 확인했다. 두 SELECT의 전체 AST를 수기 기대 SELECT와 각각 정규화해 대조했다. 최종 표본에서 원문 범위 불일치, 구조 불일치, AST 검증 실패와 필수 근거 누락은 모두 0건이다. [공통 엔진](../../backend/SqlTuningLab.Core/Rewrites/RewriteEngine.cs) · [신규 Golden 테스트](../../backend/SqlTuningLab.Tests/RewriteSafetyGoldenTests.cs) · [기존 겹침과 원문 회귀](../../backend/SqlTuningLab.Tests/RewriteCandidateTests.cs)

## 스키마 전제조건과 서버 재검증

| 독립 전제조건 행 | 기대 | 최종 일치 |
| --- | ---: | ---: |
| 충족 | 19 | 19 |
| 불충족 | 26 | 26 |
| 미확인 | 13 | 13 |
| 충돌 | 3 | 3 |
| 합계 | 61 | 61 |

이 표의 단위는 명시적으로 비교한 개별 전제조건이다. 하나의 초안이 여러 조건을 갖거나 별도 진단 문맥 조건이 있는 경우가 있다. 스키마 없음·미기록, 상이한 DB에 있는 동명 객체, NULL 확장, 중복·충돌, 교체·제거와 대상 DB 변경을 확인했다. 전제조건 평가와 생성 단계가 반환하는 상태·근거를 대조했다. 결과에서 잘못된 충족·차단·보류는 0건이었다.

`POST /api/analyze/rewrite`는 제출한 원문과 범위로 후보를 다시 찾고, 제출한 스키마를 독립 평가한다. 불충족이나 충돌 시 생성 SQL과 전체 문장은 null이다. 잘못된 패턴 ID, Statement 사이의 범위 섞기, 시작점·길이 변경, 신구 원문이 다른 요청, 조작한 클라이언트 충족 값, 구문·자원 한계를 확인했다. 유효한 이전 원문과 이전 스키마를 모두 제출하면 stateless API는 해당 요청만 판단할 수 있다. 브라우저의 이전 응답은 원문·스키마·대상 DB의 현재 상태로 무효화한다. 제출 자료의 운영 DB 최신성은 별도 확인이 필요하다. [서버 엔드포인트](../../backend/SqlTuningLab.Api/RewriteEndpoint.cs) · [서버 차단 회귀](../../backend/SqlTuningLab.Tests/RewriteCandidateTests.cs)

## 발견한 결함과 수정 전후

| 결함 | 재현 골든 | 수정 및 검증 |
| --- | --- | --- |
| B3-01 SQL004 한쪽 NULL 근거 손실 | `SELECT A.Id FROM dbo.T A WHERE A.Id NOT IN (SELECT B.Id FROM dbo.U B);`에서 한쪽만 바인딩되고 그 Id가 NULL 허용 | 일반 바인딩 미확인 판정보다 이미 확인한 NULL 위험을 먼저 적용한다. 안·밖 각 사례에서 조건부 초안 2건을 서버 차단으로 변경했다. 부분 스키마의 알려진 비NULL, 충돌과 OUTER JOIN 인접 사례도 확인했다. |
| B3-02 SQL002·009 별칭형 판정 | `CREATE TABLE dbo.T (Id int, D dbo.DateAlias NULL, K dbo.IntAlias NULL);`에 `CAST(D AS date)='20261208'` 또는 `ISNULL(K,0)=0` 사용 | 기반형의 기록 여부와 관계없이 명시된 별칭 자료형을 먼저 판정한다. 조건부 초안 2건을 서버 차단으로 변경했다. 일반 미기록 및 계산 열은 미확인으로 유지했다. |
| B3-03 SQL004 별칭 가림 검사 | `SELECT [Café].Id FROM dbo.T [Café] WHERE [Café].Id NOT IN (SELECT [Cafe].Id FROM dbo.U [Cafe]);` 및 `A`와 전각 `Ａ` 변형 | 지원하는 직접 별칭에 대해 대소문자 외 악센트·폭·가나 차이도 가림 가능성이 있으면 보수적으로 보류한다. 재파싱을 통과하던 초안 2건을 차단했다. 이 비교는 SQL Server의 개별 Collation 엔진을 재현하지 않으며, 보수적 보류로 적용 가능한 변환도 제외될 수 있다. [SQL Server 식별자](https://learn.microsoft.com/en-us/sql/relational-databases/databases/database-identifiers) · [Collation과 Unicode](https://learn.microsoft.com/en-us/sql/relational-databases/collations/collation-and-unicode-support) |

| 동일 127쌍 비교 | 13-B-2 기준 바이너리 | 수정 후 |
| --- | ---: | ---: |
| Golden 통과 / 실패 | 121 / 6 | 127 / 0 |
| 후보 탐지 TP / FP / FN / TN | 59 / 2 / 0 / 66 | 59 / 0 / 0 / 68 |
| 원래 보류할 표본에서 잘못 생성 | 6 | 0 |
| 불충족을 미확인으로 처리해 차단 누락 | 4 | 0 |
| 잘못된 충족 판정이나 과도한 차단 | 0 | 0 |

첫 실험에서 CTE 표본의 Query Block 기준점을 WITH에 둔 검증 코드의 기대 위치 오류 1건을 따로 찾았다. AST 소유 시작인 WITH 다음 SELECT를 수기 앵커로 지정해 수정했다. 수정 전후 표는 바로잡은 동일 Fixture로 기준 바이너리와 현재 바이너리를 비교한 결과다.

## 화면과 복사 상태

기존 개선 후보와 종합 분석은 공유 UI에서 미확인·조건부, 제출한 스키마 근거 충족, 충돌·차단, 평가 대기를 구분한다. 새 초안 응답에 자체 평가가 있으면 그 근거를 우선 표시한다. 평가가 대기 중이거나 차단 상태이면 이전 초안 복사는 허용되지 않는다. 사용자 검토 상태나 확인 체크박스로 서버 차단을 넘어갈 수 없다. SQL011의 `@@ROWCOUNT`·`@@ERROR` 및 결과 집합을 실행 문맥 설명에 명시했다.

Chrome에서 편집기와 종합 분석 모두 ScriptDom 검증과 결과 동등성 미검증을 표시하는지, 허용된 복사가 Monaco 원문을 유지하는지, 편집이나 스키마 변경 뒤 이전 요청이 무효화되는지 확인했다. 새 70번 시나리오는 초안 응답을 지연시키고 동일 이름의 테이블이 있는 DB를 int에서 varchar로 전환한다. 두 화면에서 생성이 차단되고 복사 버튼이 표시되지 않는지 검사한 뒤 스키마를 제거하고 새 조건부 초안을 생성해 원문을 대조한다. [공유 후보 UI](../../frontend/src/components/RewriteDetails.tsx) · [종합 Chrome 회귀](../../frontend/e2e/integrated-workflow.mjs)

## 독립 논리 모델과 실제 환경 한계

값에 대한 독립 계산은 총 63건이다. 기존 31건에 32건을 추가했다. 63건 중 55건은 지정된 입력에서 기존 표현식과 변경 방향의 논리·선택 행이 일치했다. 차이 8건은 NULL이 있는 anti-join 6건, 빈 집합에서 외부 NULL 필터를 임의 추가한 1건, ISNULL의 좁은 varchar 대체값 잘림 1건이다. 제품은 관련 NULL 및 varchar 사례에서 알려진 스키마로 초안을 차단하며 외부 NULL 필터를 덧붙이지 않는다. 정수, Gregorian 날짜, 제한된 3값 논리 모델은 SQL Server의 자료형·Collation·코드페이지·세션 설정, 복합표현식의 평가 순서, 실제 데이터와 결과 스키마, 변환 오류, 계획 캐시를 재현하지 않는다. 실제 SQL Server 연결·SQL 실행·운영 성능 측정은 미실행이다. [의미 모델 회귀](../../backend/SqlTuningLab.Tests/RewriteSemanticsTests.cs)

## 빌드, 성능, 데이터 보호

| 검사 | 13-B-2까지 고유 | 신규 고유 | 현재 고유 | 이번 최종 통과 |
| --- | ---: | ---: | ---: | ---: |
| xUnit | 751 | 161 | 912 | 912 |
| Vitest | 271 | 0 | 271 | 271 |
| 실제 Chrome E2E | 69 | 1 | 70 | 18 |
| Windows 호스트 | 4 | 0 | 4 | 미실행 |
| 합계 | 1,095 | 162 | 1,257 | 1,201 |

신규 xUnit은 Golden 127개, 논리 모델 32개, API 2개다. 기준선 집중 회귀 161개와 신규를 포함한 중간 집중 회귀 273개도 통과했다. 고유 합계에 재실행을 더하지 않았다. `dotnet build` 경고·오류 0건, `dotnet test` 실패·건너뜀 0건, 프런트엔드 `npm run typecheck`, `npm run build`, 전체 `npm run test`를 확인했다. Vite는 기존 대형 진입 청크 경고를 출력했다. Node 24.22.3으로 실제 Chrome E2E 01·02·50~59·61·62·64·66·69·70을 실행했다. Chrome 52개와 Windows 4개는 이번 범위에서 미실행이다.

초안 API의 원본 파싱·후보 재선택·스키마 평가·대체 문장 검증 흐름을 재사용한다. 추가 연산은 좁은 후보의 별칭 두 건 비교와 이미 바인딩한 피연산자의 NULL·자료형 판정이다. 전체 스크립트 재파싱 추가, 스키마 전체 재검색, AST 복제 또는 미리 생성하는 초안 수 증가는 없다. 초기 `/api/analyze`에서는 계획과 근거만 수집하고 초안은 요청 시 생성한다.

합성 NOT IN 입력 한 종류로 같은 호스트의 기존·현재 API를 비교했다. 스키마 업로드는 측정 밖에서 한 번 하고, 각 조건에서 워밍업 3회와 루프백 왕복·응답 읽기 10회를 수행했다. 요청·응답 크기는 UTF-8 본문 크기다.

| 스키마 객체 | 기존 중앙값 및 범위 | 현재 중앙값 및 범위 | 요청 / 응답 |
| --- | --- | --- | --- |
| 2개 | 2.27ms (1.59~7.03ms) | 1.86ms (1.54~7.15ms) | 1,524 / 5,453바이트 |
| 500개 | 43.72ms (38.73~51.38ms) | 43.47ms (38.72~51.05ms) | 352,006 / 5,453바이트 |

동일 표본에서 본문 크기는 같았고 측정 범위가 겹쳤다. 이 측정은 요청 비용의 간단한 회귀 확인이며 단계별 프로파일링과 운영 SQL의 실행 성능을 다루는 측정은 별도로 남는다.

Chrome의 로컬 UI와 API 테스트는 합성 민감 표식으로 로그와 Markdown·HTML·프로젝트 JSON을 확인했다. 로컬 초안 응답의 SQL과 저장·내보내기 요약을 각각 확인했다. SQL·스키마 원문과 내부 키를 다운로드에 포함하지 않는 기존 정책 및 외부 요청 0건을 검증했다. 기존 SQL 200,000자와 스키마 JSON 16 MiB 등의 제한은 유지했다. 후속 13-B-8·9는 전송·파싱·바인딩·브라우저 렌더링을 분리해 측정하며, 종합 보안은 13-B-12 범위다.

## Phase 13-B-4 인계

공개 Showplan과 수기 XPath 합성 표본으로 PLAN001~006의 Statement·QueryPlan·RelOp 귀속을 먼저 확인한다. 병렬 Worker별 실제 행 수와 실행 횟수·읽기 카운터, 합산 단위 및 실제·추정 비교의 분모를 기록한다. 누락과 0, 부분 Workers, 실행되지 않은 노드, Row/Batch, 포함·배타 시간처럼 비교할 수 없는 경우는 보류한다. Memory Grant와 Spill 경고는 계획·연산자 근거를 나누고, 통계 로드 정보·경고·누락을 구분한다. 병목 후보의 순위·동점·판단 보류를 독립적으로 대조한다. 종합 분석의 B1-01~03은 13-B-7에 남겨 둔다. [검증 계획](final-quality-validation-plan.md) · [백로그](final-quality-backlog.md)
