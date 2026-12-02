# Phase 12-B 오프라인 스키마 분석

Phase 12-B는 사용자가 제공한 DDL 또는 카탈로그 JSON을 현재 분석에 연결한다. Phase 12-A의 국소 SQL 후보와 ScriptDom 검증을 기준으로 스키마에서 확인할 수 있는 전제조건을 표시한다. 기준점은 `04dd24e`다. 기존 고유 테스트는 xUnit 639개, Vitest 240개, 실제 Chrome 55개, Windows 로컬 호스트 4개다.

## 입력과 수집 범위

| 입력 | 수집하는 항목 | 적용 범위 |
| --- | --- | --- |
| DDL | DB 문맥과 테이블, 테이블 타입, 컬럼, PK·UNIQUE·CHECK·DEFAULT, 선언된 인덱스 | 제공된 스크립트의 선언 범위 |
| `.sqlschema.json` | 서버 제품 버전·주요 버전·엔진 유형, DB Collation·호환성 수준·OPPO 설정, 객체 ID와 이름, 컬럼 및 인덱스 ID, 자료형과 길이, 제약조건 | 현재 DB의 사용자 테이블 중 필터와 메타데이터 권한으로 보이는 범위 |

DDL은 ScriptDom AST의 `USE`, `GO`, 관련 `SET`, `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ADD CONSTRAINT`, 제한된 `CREATE TYPE AS TABLE`을 읽는다. 키의 ASC·DESC, INCLUDE, 필터, 명시적 클러스터링과 계산 열·DEFAULT 표현식을 기록한다. 컬럼 타입 변경처럼 반영을 지원하지 않는 ALTER가 있으면 해당 객체를 부분 상태로 표시한다. DROP과 상충 선언은 충돌로 표시한다. 동적 SQL이나 효과가 불명확한 구문이 있으면 스크립트 정의를 부분 상태로 처리한다. 런타임에 생성된 객체나 실제 서버의 현재 상태는 별도 확인이 필요하다.

JSON의 `format`은 `sql-tuning-lab-schema`, `schemaVersion`은 `1`, `sourceKind`는 `catalog`다. 최상위 필드는 `capturedAt`, `serverEnvironment`, `databases`, `objects`, `coverage`를 포함한다. 객체마다 `columns`, `indexes`, `constraints` 배열이 있고 인덱스는 정의된 컬럼을 이름과 순서로 참조한다. 출처별 수집 상태는 제공됨, 부분, 미수집, 미지원, 충돌, 잘못된 기록을 구분한다. 선택 속성은 모델에 명시된 항목만 허용한다. 필수 속성 누락, 미지원 버전·속성, 중복 속성·객체·ID, 잘못된 Key 순서, 컬럼 참조와 자료형 범위를 검사한다. 카탈로그의 `null`은 미기록 또는 미확인으로 유지한다. 검증에 실패하면 코드와 가능한 위치를 표시하고 현재 적용본을 보존한다.

입력 상한은 UTF-8 기준 10 MiB, DDL 1,000,000자, JSON 깊이 16, 식별자 128자다. DB 64개, 객체 2,000개, 테이블당 컬럼 4,096개, 전체 컬럼 60,000개, 인덱스 16,000개, 관계 180,000개를 허용한다. JSON 요청 전체는 16 MiB까지 허용한다. SQL 분석은 기존 200,000자, 계획 XML은 10 MiB, 프로젝트는 128 KiB 한도를 사용한다. 분석 결과 한도를 초과하면 명시적으로 보류한다.

### SSMS로 준비하기

1. SQL Server 2016 이상에서 카탈로그 추출 SQL을 사용한다. 앱 **오프라인 스키마**에서도 복사할 수 있다. [카탈로그 추출 SQL](../../frontend/src/schema/export-schema-metadata.sql)
2. SSMS에서 대상 사용자 DB를 선택한다. 필요한 경우 스크립트 상단의 `@SchemaName`, `@TableName`을 지정하고 사용자가 직접 실행한다.
3. 결과 그리드의 JSON 값 전체를 열어 편집기에서 UTF-8 `.sqlschema.json`으로 저장한다. 결과에 여러 조각 행이 표시되는 클라이언트에서는 순서대로 이어 붙여 JSON 객체 하나를 만든다. 헤더, 열 이름, 행 번호, 생략 표시를 제외한다. SSMS의 XML·대형 문자열 표시 한도와 복사 잘림을 확인한다. 결과가 크면 이름 필터로 줄인다.
4. 앱에 파일을 업로드한다. 캡처 시각, 변경 여부, 필터, 로그인 메타데이터 가시성, 대상 DB 및 기본 스키마를 확인한다.
5. SQL Server 2012·2014에서는 SSMS **스크립트 생성**으로 테이블과 인덱스의 CREATE 정의를 내보내고 DDL로 입력한다. 이 경우 서버 버전이나 호환성 수준이 자동으로 채워지지 않는다.

추출 SQL은 `sys.tables`, `sys.schemas`, `sys.columns`, `sys.types`, `sys.indexes`, `sys.index_columns`, `sys.key_constraints`, `sys.check_constraints`, `sys.computed_columns`, `sys.default_constraints`, `sys.databases`, `sys.data_spaces`, `sys.database_scoped_configurations`와 `SERVERPROPERTY` 등 메타데이터만 읽는다. `FOR JSON PATH`와 명시적 NULL을 사용한다. ScriptDom으로 구조와 읽기 범위를 검증했다. 실제 SQL Server 실행과 SSMS 버전별 대형 JSON 저장은 미검증이다. FK는 DDL에서 선언을 기록하며 추출 SQL의 FK 관계 수집은 후속 범위다.

## 바인딩과 자료형

객체 키는 DB·스키마·이름·객체 유형이다. 구분자가 있는 한글, 공백, 닫는 대괄호는 AST의 식별자로 읽는다. 다중 DB에서 SQL의 `USE`나 선택된 DB를 사용한다. 단일 이름의 해석에는 명시된 기본 스키마가 필요하다. 기록된 대소문자 변형은 모호로 처리한다. SQL Server Collation이 결정하는 모든 이름 비교를 재현하는 데는 추가 근거가 필요하다.

현재 Query Block에서 직접 컬럼, 테이블 별칭, 중첩 블록과 명시적으로 한정된 상관 참조를 조사한다. 직접 컬럼을 투영하는 CTE·파생 테이블·APPLY의 일부를 따라간다. 고유 후보, 모호, 컨텍스트 미확인, 미기록, 지원 범위 밖, 충돌을 구분한다. 미수집 테이블이 포함된 비한정 컬럼, 중복 별칭, View·Synonym, 외부 서버, 동적 SQL, 복합 투영 및 세트 연산은 보수적으로 보류한다.

임시 테이블, 테이블 변수, 사용자 제공 `CREATE TYPE AS TABLE`과 READONLY TVP는 프로시저 구조의 선언·참조 범위를 재사용한다. 동적 호출 영향, 조건부·중복 선언, 외부 임시 테이블, 생명주기가 불분명한 ALTER·DROP, `SELECT INTO`로 유도된 스키마는 보류한다.

컬럼에는 시스템형과 별칭형, 길이 바이트, precision·scale, Collation, IDENTITY·계산 열, 선언 NULL 여부를 기록한다. `nvarchar(n)`은 n의 두 배를 바이트 길이로 사용하고 MAX는 -1로 구분한다. decimal은 정밀도 1–9/10–19/20–28/29–38을 각각 5/9/13/17바이트로 계산한다. 시간 자료형 길이는 scale로 산출한다. 별칭형, CLR 및 특수형, 부분 정보로 변환 안전성을 확인할 수 없는 경우 보류한다.

DDL에서 생략한 NULL 속성은 미확인이다. PK는 유효한 선언의 구성 컬럼에 NULL 불가 근거를 제공한다. UNIQUE는 NULL 불가의 근거로 사용하지 않는다. CHECK는 정의, Disabled·신뢰 상태와 연결 근거를 제공하며 범위와 NULL 통과를 일반적으로 증명하지 않는다. LEFT·RIGHT·FULL JOIN과 OUTER APPLY가 만든 NULL은 선언의 NOT NULL과 분리한다. NULL 제외 필터나 데이터 분포로 쿼리 결과의 비NULL을 자동 증명하지 않는다.

## 개선 후보 평가

| 규칙 | 평가 | 범위 |
| --- | --- | --- |
| SQL002 | 날짜형, 직접 컬럼, 지원하는 시작·종료 경계 | YYYYMMDD 문자열처럼 보이는 문자 및 별칭형·계산 열은 자료형 안전성 근거를 따로 확인한다. |
| SQL004 | 양쪽 바인딩·비교형·Collation 및 쿼리 문맥 NULL | 기존 후보 AST 허용 범위를 유지한다. OUTER JOIN·APPLY가 포함된 생성 보류 진단에도 별도 NULL 근거를 표시한다. |
| SQL005 | 동일 컬럼과 정수 리터럴 범위 | 문자 리터럴, Collation, 형변환 영향이 남으면 조건부 상태로 유지한다. |
| SQL009 | 단순 ISNULL·COALESCE의 직접 기본 제공 int 전제 | 확인된 문자 및 기타 불일치 자료형은 후보 생성을 보류한다. |
| SQL011 | 컬럼 문맥과 서버·DB의 OPPO 검토 조건 | SQL Server 2025, 호환성 170, 설정 기록을 참고한다. 연결된 계획의 변형 ID는 별도로 표시하며 실제 적용은 계획에서 확인한다. |
| SQL007·008 | 컬럼 자료형·길이·Collation·NULL, JOIN의 명시적 변환 대상과 인덱스 Key | 변환 우선순위, 잘림, 변환 오류, 공백·선행 0과 반복 변환을 검토한다. 실제 평가 횟수는 계획과 실측에서 확인한다. |
| SQL010 | 컬럼형, precision·scale, 리터럴 분류, CHECK 기록 | 값 범위, 오버플로, 나눗셈, 반올림, 문자열 의미는 추가 검증이 필요하다. |

평가 상태는 충족·불충족·미확인·충돌이다. 후보 생성 요청에서 서버가 현재 SQL·범위·스키마를 다시 평가한다. 불충족 또는 충돌이면 SQL과 복사를 보류한다. 미확인 전제조건이 있으면 12-A의 조건부 검토 상태가 유지된다. ScriptDom 통과, 전제조건 충족, 실제 결과 동등성, 실제 성능은 서로 다른 근거다.

## 인덱스와 Showplan

같은 DB·스키마·테이블의 Key 순서·방향, INCLUDE 집합, 유일성·PK·UNIQUE, 필터, 비활성·가상 상태 및 인덱스 유형을 비교한다. 명시적 구성 일치, INCLUDE 포함·확장·차이, 접두부, Key 순서, 방향 차이, 일부 Key 공유 및 필터·상태 보류를 표시한다. 힙과 columnstore 등 특수 인덱스는 정의를 구분한다. 클러스터형 Key의 암묵적 행 로케이터는 참고 정보로 별도 표시한다. 관계는 인덱스 제거·재사용·성능을 결정하지 않는다.

단일 계획에서 사용자가 같은 수집 환경임을 확인하면 Showplan Object와 소속 Statement·QueryPlan·operatorKey, Missing Index ColumnId와 제품 주요 버전을 대조한다. 이름만 일치, 환경 미확인, 충돌, 객체·인덱스 미기록을 표시한다. 정의가 수집 시점 이후 바뀌었거나 권한으로 누락될 수 있다. 전후 계획 비교는 기존 독립 범위를 유지한다.

SQL Server 2008–2014 디스크 rowstore 비클러스터형 Key는 16개·900바이트, 2016–2025는 32개·1,700바이트를 모델링한다. 제품 버전과 엔진 종류가 충분히 확인된 범위에서 적용한다. 고정 길이 초과와 가변 길이 선언 합계 초과를 구분하고, 실제 값은 확인할 수 없음을 표시한다. MAX·미지원 Key, 컬럼 미기록, 버전·ColumnId 충돌, 기존 인덱스와 같은 이름·구성 충돌 시 검토 SQL을 보류한다. 가능한 경우 기존 식별자 이스케이프와 단일 CREATE INDEX ScriptDom 검증을 사용한다. DROP·ALTER·자동 UNIQUE·필터 및 실제 적용은 범위 밖이다.

## UI, API 및 정보 보호

오프라인 스키마 패널에서 파일 또는 텍스트를 적용하고, DB·기본 스키마·환경을 확인하거나 제거한다. 객체 검색, 스키마 필터, 페이지 단위 25개 목록, 선택 객체의 컬럼·인덱스·제약조건 상세를 제공한다. SQL 진단은 원래 위치에서 스키마 근거를 확인한다. 인덱스 상세에 수집 범위, Key 검토와 비교 관계를 표시한다. 스키마와 SQL·계획의 변경 때 현재 결과를 다시 연결하며, 취소되거나 늦게 반환된 응답을 무효화한다.

| API | 입력 및 용도 |
| --- | --- |
| POST `/api/schema/import` | DDL/JSON 입력을 검증하고 공통 스냅샷 반환 |
| POST `/api/schema/evaluate` | 현재 SQL과 선택한 스키마 범위를 별도 평가 |
| POST `/api/analyze/rewrite` | 기존 생성 요청에 선택 스키마 추가, 서버에서 전제조건 재검사 |
| POST `/api/schema/plan-objects` | 스키마가 있는 단일 계획의 객체 메타데이터만 로컬에서 추출 |
| POST `/api/schema/index` | Missing Index 단건 비교와 선택적 초안 생성 |
| POST `/api/schema/existing-indexes`, `/api/schema/index-summary` | 객체 내부 Key 공유 후보와 보고서용 전체 제안 집계 |

비교 쌍은 객체당 2,048건, Missing Index 단건은 기존 정의 1,024개, 보고서의 일괄 비교는 제안 512건을 상한으로 삼는다. 화면 필터와 무관하게 전체 제안 수와 보류·미검토 건수를 유지한다.

원본 DDL·스키마·입력 SQL은 현재 페이지의 메모리와 동일 출처 로컬 요청에서만 사용한다. 위치·코드 중심 오류를 반환하며 요청 본문, 식별자, 파라미터나 인증 정보는 로그 및 다운로드에 자동 기록하지 않는다. DB 접속, SQL 실행, 외부 API 호출은 없다. Markdown·HTML·프로젝트 V1/V2는 허용 목록의 유형과 숫자 집계만 저장한다. 이전 프로젝트를 열면 저장 당시 집계를 표시하고 스키마 근거의 재평가에는 새 스키마 입력이 필요하다. 사용자가 직접 작성한 메모는 기존 프로젝트 저장 조건을 따른다.

## 검증과 재현

DDL/JSON 공통 구조, 직접·중첩·임시 객체, NULL 문맥, 스키마 충돌·차단, 인덱스 구성·Key 상한, 정적 추출 스크립트, 레거시 API를 검사한다. 실제 Chrome은 DDL·파일, 적용 실패 후 보존, 생성·복사 차단, NULL 확장, 인덱스, 보고서·복원, 모바일 및 지연 응답을 검증한다. 합성 스키마와 기대값은 독립적으로 작성했다. [카탈로그 JSON](../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-metadata.json) · [바인딩](../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-binding.json) · [전제조건](../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-preconditions.json)

검증 결과는 xUnit 715개, Vitest 242개, Chrome E2E 62개, Windows 로컬 호스트 4개로 고유 테스트 1,023개 통과다. 12-A의 938개를 유지하고 85개를 추가했다. 정수 범위 경계 보완 후 Chrome의 스키마 시나리오 7개를 재실행했다. 백엔드 빌드와 프런트엔드 타입 검사·빌드가 통과했다. 기존 Vite 번들 크기 경고가 남아 있다.

측정은 `frontend/e2e/measure-schema-performance.mjs`와 기존 `frontend/e2e/measure-procedure-performance.mjs`를 사용한다. 워밍업 3회와 10회 실측을 기본값으로 한다. HTTP 왕복/본문 읽기, 서버 단계, 입력부터 화면까지, 적용 후 UI를 구분한다. 각 실측 수치의 단위는 ms이며 파일 크기는 바이트다.

### 스키마 규모별 측정 결과

Chrome 158.0.8127.88, AMD Ryzen 5 5600, 로컬 Windows 패키지에서 실행했다. 2개 DB의 객체마다 컬럼 5개와 인덱스 2개를 생성했다. 값은 중앙값 [최소–최대]이며 객체 규모별 워밍업 3회 후 10회를 기록했다. 서버 단계는 `Server-Timing` 기준이다. HTTP는 응답 본문 수신까지, Chrome은 표시 이후 두 렌더링 프레임까지 측정했다.

| 항목 | 10개 | 100개 | 500개 | 1,000개 |
| --- | ---: | ---: | ---: | ---: |
| DDL HTTP | 3.98 [3.60–22.65] | 7.01 [6.31–10.17] | 35.81 [28.42–42.95] | 83.60 [79.40–132.24] |
| DDL 서버 파싱 | 2.75 [2.47–21.37] | 4.81 [4.36–7.97] | 28.61 [21.57–35.82] | 62.86 [56.03–106.92] |
| DDL 모델 검사 | 0.15 [0.12–0.19] | 0.17 [0.17–0.21] | 0.86 [0.79–1.15] | 3.45 [2.85–15.72] |
| JSON HTTP | 3.40 [2.92–3.79] | 8.78 [6.47–14.18] | 26.69 [24.05–45.61] | 60.64 [50.80–91.88] |
| JSON 서버 파싱 | 1.89 [1.64–2.04] | 2.58 [2.32–5.12] | 11.77 [11.25–13.45] | 30.23 [22.97–43.45] |
| JSON 모델 검사 | 0.17 [0.14–0.68] | 0.21 [0.19–0.37] | 0.95 [0.89–1.38] | 2.52 [1.91–3.19] |
| 10–60문장 전제조건 평가 HTTP | 4.64 [4.04–8.83] | 5.95 [5.16–9.42] | 18.99 [18.31–25.62] | 47.85 [35.95–68.20] |
| 객체 사전 구성 | 0.01 [0.01–0.02] | 0.03 [0.02–0.04] | 0.09 [0.09–0.12] | 0.22 [0.19–0.28] |
| 컬럼 바인딩 | 0.20 [0.15–0.36] | 0.18 [0.17–0.37] | 0.19 [0.18–0.27] | 0.23 [0.18–0.32] |
| 전제조건 평가 단계 | 0.08 [0.07–0.11] | 0.08 [0.07–0.16] | 0.08 [0.07–0.12] | 0.08 [0.07–0.12] |
| 한 후보 전제조건 HTTP | 3.46 [2.88–3.92] | 4.31 [3.96–7.30] | 19.52 [16.45–45.47] | 48.97 [34.78–66.02] |
| 인덱스 비교·초안 HTTP | 3.39 [3.02–3.62] | 4.22 [3.67–6.99] | 18.12 [16.89–19.24] | 37.13 [34.06–51.76] |
| 인덱스 서버 단계 | 1.21 [1.01–1.38] | 1.69 [1.61–2.94] | 7.67 [7.21–8.91] | 16.50 [15.16–28.15] |
| 후보 생성·검증 HTTP | 3.99 [3.30–4.64] | 4.48 [3.94–8.23] | 19.25 [18.31–39.76] | 46.89 [39.31–54.36] |

| 항목 | 10개 | 100개 | 500개 | 1,000개 |
| --- | ---: | ---: | ---: | ---: |
| DDL 업로드 → 첫 화면 | 58.89 [57.63–73.72] | 60.75 [57.33–127.80] | 145.98 [110.88–152.37] | 231.84 [222.28–240.82] |
| JSON 업로드 → 교체 화면 | 70.55 [52.17–72.55] | 71.78 [69.64–139.83] | 246.02 [233.51–258.40] | 444.18 [425.85–474.57] |
| 적용된 목록 펼치기 | 28.66 [27.13–30.44] | 26.79 [23.74–45.96] | 29.11 [26.52–40.81] | 29.91 [25.83–45.63] |
| 페이지 이동 | — | 34.97 [33.91–35.46] | 35.03 [32.70–35.92] | 34.45 [33.08–52.45] |
| 객체 검색 | 35.45 [34.03–36.16] | 34.94 [34.03–36.67] | 35.27 [34.38–35.65] | 35.23 [34.69–36.05] |
| 선택 객체 상세 | 34.80 [34.32–36.09] | 35.10 [34.37–50.67] | 35.01 [34.14–35.99] | 35.02 [34.15–35.34] |
| 후보 생성 → 복사 버튼 | 69.82 [52.24–71.54] | 70.77 [69.22–88.47] | 105.47 [88.89–174.39] | 193.92 [191.36–232.79] |
| 보고서 미리보기 | 70.10 [69.50–87.94] | 69.41 [68.70–70.47] | 69.65 [68.97–71.16] | 69.57 [68.81–88.99] |

| 객체 | DDL 입력 / 응답 | JSON 입력 / 응답 | 전제조건 응답 |
| ---: | ---: | ---: | ---: |
| 10 | 2719 / 25147 | 21852 / 24839 | 15949 |
| 100 | 27199 / 247447 | 213733 / 243360 | 95706 |
| 500 | 135999 / 1235447 | 1066933 / 1214960 | 95706 |
| 1000 | 271999 / 2470447 | 2133434 / 2429461 | 95706 |

인덱스 비교·초안 응답은 886바이트, 개선 SQL 생성 응답은 2,117바이트였다. 500개 DDL 첫 화면과 객체 검색·페이지 이동은 목표 범위였다. 단건 후보 생성 HTTP는 최대 54.36ms였다. Chrome에서 후보 복사 버튼까지는 객체 500개와 1,000개에서 100ms 목표를 초과했다. 큰 스냅샷 전체의 로컬 직렬화·전송, 응답 처리, UI 렌더링을 포함한 값이며 세부 단계별 병목 비중은 측정하지 않았다.

### 스키마 미입력 비교

두 패키지를 같은 Chrome에서 순차 실행했다. 196,000자 SQL의 진단 1,088개에 대해 레거시 결과 해시와 전체 응답 크기 1,857,504바이트가 같았다. 아래는 기존 조작의 중앙값 [최소–최대] ms다.

| 조작 | Phase 12-A | Phase 12-B |
| --- | ---: | ---: |
| SQL 진단 1,088개 표시 | 343.67 [326.95–384.79] | 345.28 [306.82–392.74] |
| PLAN 진단 2,000개 표시 | 254.36 [232.40–317.73] | 266.78 [245.50–391.28] |
| 인덱스 제안 500개 펼치기 | 134.09 [94.08–162.78] | 137.79 [113.63–166.57] |
| 그래프 500노드 표시 | 263.63 [237.57–322.04] | 261.05 [226.29–283.02] |

SQL 진단 표시 목표 500ms를 측정 10회 모두 충족했다. PLAN과 인덱스 화면은 중앙값이 각각 약 12ms와 4ms 늘었고 실행 간 편차가 있다.

## Phase 13-A 인계

정적 진단과 원문 범위, 확인한 스키마·전제조건, 프로시저 데이터 흐름을 문장과 Query Block 범위에서 연결한다. 실행계획의 PLAN 경고·병목·Missing Index 제안, 수집된 기존 인덱스, 전후 변경은 Statement·QueryPlan·operatorKey 및 확인된 환경에 묶어 유지한다. SSMS의 실측 조건·반복·비교 가능 여부를 외부 관측값으로 보존한다. 후속 통합 검토에서는 근거 출처, 범위 불일치, 충돌 또는 미확인을 표시하고 사용자가 검증할 순서와 적용 전제조건을 구성한다.

실제 SSMS에서 권한별 수집 범위와 큰 JSON 결과의 저장 방법을 확인한다. 버전·엔진별 카탈로그와 Collation 바인딩의 경계, FK 및 키의 제약 근거, 지원되는 실제 OPPO 계획 기록을 독립 Fixture로 보강할 수 있다. 후보 검토를 실제 결과 동등성 및 반복 측정으로 연결할 때는 현재 전제조건 상태와 측정 근거를 따로 보존한다.

## 공식 참고 자료

- [카탈로그와 가시성](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/catalog-views-transact-sql) · [메타데이터 권한](https://learn.microsoft.com/en-us/sql/relational-databases/security/metadata-visibility-configuration)
- [sys.columns](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-columns-transact-sql) · [sys.types](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-types-transact-sql)
- [sys.indexes](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-indexes-transact-sql) · [sys.index_columns](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-index-columns-transact-sql)
- [sys.key_constraints](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-key-constraints-transact-sql) · [sys.check_constraints](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-check-constraints-transact-sql)
- [SQL Server 용량 상한](https://learn.microsoft.com/en-us/sql/sql-server/maximum-capacity-specifications-for-sql-server) · [CREATE INDEX](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-index-transact-sql) · [자료형 우선순위](https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-type-precedence-transact-sql) · [정수 상수의 자료형](https://learn.microsoft.com/en-us/sql/t-sql/data-types/int-bigint-smallint-and-tinyint-transact-sql)
- [FOR JSON](https://learn.microsoft.com/en-us/sql/relational-databases/json/format-query-results-as-json-with-for-json-sql-server) · [OPPO](https://learn.microsoft.com/en-us/sql/relational-databases/performance/optional-parameter-optimization)
