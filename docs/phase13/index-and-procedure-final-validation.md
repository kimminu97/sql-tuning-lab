# Phase 13-B-6 인덱스 및 프로시저 정확성 검증

## 기준점과 표본

2026-12-09, Phase 13-B-5의 검토된 13개 파일을 `930891a`에 커밋하고 로컬 `main`에 fast-forward했다. 그 빌드에서 xUnit 1,064개와 Vitest 273개가 통과했다. Phase 13-B-6 작업은 `codex/phase-13-b-6`에 있다.

| 대조 단위 | 분모 및 기대값 출처 |
| --- | --- |
| 공개 및 합성 Showplan | 기존 공개 17개와 인덱스·소유 범위 합성 2개에서 독립 XPath로 제안 있는 QueryPlan 8개, 그룹 12개, 제안 16개를 대조했다. Equality 19, Inequality 9, Include 34, ColumnId 62개가 일치했다. 공개 그룹과 제안은 각각 6개, 합성은 6그룹·10제안이다. 별도 XSD 검증은 기존 두 공개 원본에서 2022 스키마 불일치를 재현했고 해당 원본의 XPath 결과는 일치했다. |
| 인덱스 Golden | 63개 독립 xUnit. Impact 9, XML 대상·ColumnId 4, 이름 충돌 1, 선언 바이트 15, Key 개수 6, Key·INCLUDE 자료형 7, 혼합 고정폭 1, 구성 관계 6, 가용성 6, 접두부·로케이터·쌍 집계 각 1, 생성 AST 5다. |
| 프로시저 Golden | 기존 수기 JSON 5개에서 문장 15, 객체 참조 22, 관계 28, 검토 4, 보류 10을 대조한다. 신규 검증은 방향과 역할 6, 모호한 별칭 2, READONLY 대상 3, 수명·호출·롤백·종료 경계 9, 분기 1, 재정의 1, UTF-16 위치 및 소유 2다. 입력 문자열과 작성한 기대 위치·역할·방향을 사용한다. |
| UI 경계 | Vitest에서 그래프 노드 499/500/501 및 관계 2,499/2,500/2,501의 표시 및 전체 목록 건수를 확인했다. Chrome 신규 시나리오는 카탈로그 상태·접두부·환경 해제·원격 레코드와 프로시저 수명·조인 대상·위치 이동을 다룬다. |

신규 xUnit은 같은 DLL을 기준 코어와 수정 코어로 각각 실행했다. 기준은 61개 통과와 26개 실패, 수정 빌드는 87개 통과다. 기대값은 수기 자료형 폭 합, 구조·역할 및 관계 방향, XSD와 XML 구조에서 정했다. 비정상 XML 변형은 XSD 적합 표본과 구분하며 SQL·DDL 합성 사례는 실제 서버에서 컴파일하지 않았다.

## Missing Index XML과 계획 근거

Showplan 2022 XSD는 `MissingIndexGroup`마다 필수 `Impact`와 1개 이상의 제안, 제안마다 EQUALITY·INEQUALITY·INCLUDE 중 최대 3개 그룹, 컬럼마다 정수 `ColumnId`를 정의한다. 파서는 배치·Statement·QueryPlan·그룹·제안 소유를 유지한다. 0, 소수, 100은 기록으로 취급한다. 누락과 NaN, INF, 범위 초과, 해석 불가 값은 보류한다. 원본과 호환되는 제안별 Impact 값은 동일 그룹 기록의 참조이며 분석에서 합산하지 않는다. 빈 그룹·미지원 역할·역할 충돌은 초안을 보류한다. [공식 Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/) · [Missing Index 제안](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/tune-nonclustered-missing-index-suggestions)

대상은 DB·스키마·테이블의 완전한 이름을 비교하고, 접근 근거는 동일 QueryPlan의 대상 토큰으로 대조한다. 다른 대상의 같은 ColumnId는 허용한다. 한 대상에서 이름과 ID 관계가 충돌하면 관련 연결과 초안을 보류한다. 명시적이지만 XSD에 정의되지 않은 Server 속성이 있는 제안은 원본 목록에 남겨 사용자가 확인할 수 있다. 파일 간 이름만 유사한 구성과 제안 기록의 출현·소멸은 해당 XML의 관측이다. Lookup·Scan·Seek와 OutputList/SeekPredicates/Predicate의 연결은 해당 객체에서 관측한 근거다. Worker 중복·미완료·일부 누락의 비교 보류와 64비트 이상 카운터 문자열 처리는 기존 실행계획 정책을 따른다. [실행계획 검증](execution-plan-final-validation.md)

## 후보 관계와 기존 인덱스 메타데이터

원본 후보 구성의 동일 분류는 세 역할별 컬럼 집합에 기반한다. Equality·Inequality의 내부 순서가 달라지면 같은 구성이라도 초안 Key 순서 관계는 따로 표시한다. INCLUDE 순서는 집합 비교에 영향을 주지 않는다. 동일 순서 Key에서 INCLUDE 포함 방향을 구분하고 접두부, 일부 교집합, 역할 차이를 별도 표시한다. 가능한 비교, 검토, 대상 외, 한도 때문에 보류한 쌍과 화면에 보여 주는 관계 수의 분모가 다르다. 동일 객체별 5,000쌍, 전체 20,000쌍, 표시 상세 500건 상한을 유지한다. 500개의 서로 다른 동일 대상 구성은 124,750쌍 중 5,000쌍을 검토했다.

기존 인덱스 비교는 `key_ordinal`과 방향, 명시 INCLUDE를 읽는다. `index_column_id`는 Key 순서 근거에서 제외한다. 연속하지 않은 양의 Key 순서와 중복 이름·정렬 번호는 입력 검증으로 거부한다. 후보의 INCLUDE를 기존 Key에 보유한 경우 명시적 포함 여부에 반영한다. 기존 INCLUDE만으로 후보 Key 순서를 인정하지 않는다. 접두부의 후보 INCLUDE 차이와 기존 인덱스의 필터·활성·가상·Unique·제약조건·방향을 확인한다. 카탈로그에서 가용성이 미기록이면 보류로 표시한다. DDL 비교는 선언 구성에 한해 기존 정책을 유지하며 상태·수집 완전성에는 확인이 필요하다. Columnstore·XML·공간·Hash와 Heap은 일반 rowstore Key 비교에서 사용하지 않는다. [sys.indexes](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-indexes-transact-sql) · [sys.index_columns](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-index-columns-transact-sql)

후보의 명시적 구성과 클러스터형 Row Locator를 따로 표시한다. 근거는 활성 및 비가상으로 확인된 단일 클러스터형 인덱스에 한정한다. 제안에 이미 명시한 컬럼은 Row Locator 참고에서 제외한다. Heap RID, 유일성·파티션별 물리 위치, 클러스터형 정의 누락은 추정하지 않는다. 파티션용 메타데이터가 일반 Key 순서를 바꾸지 않는다. 필터 원문의 일치, NULL, 형변환, 조회 결과의 집합 포함은 증명하지 않는다. Primary/Unique 제약 변경과 인덱스 자동 삭제·대체 판단은 지원 범위 밖이다. [인덱스 설계 가이드](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-index-design-guide) · [Filtered Index](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)

## Key 제한과 CREATE INDEX

수집 환경이 확인된 SQL Server rowstore 비클러스터형 Key는 2014까지 16개·900바이트, 2016부터 32개·1,700바이트를 사용한다. 검증한 엔진 메타데이터에 맞지 않거나 확인되지 않으면 적용 조건을 표시한다. INCLUDE를 Key 개수와 바이트에서 제외한다. 선언 길이 초과가 가변 길이에서만 생기면 실제 값과 후속 DML 범위를 점검하는 조건부 초안을 제공한다. 확인된 고정폭만으로 위반하면 다른 Key 자료형이 미확인이어도 보류한다. CLR·사용자 정의형·계산 열 등의 세부 인덱스 적합성, 권한, SET, 파티션 파일그룹은 별도 확인한다. `xml`과 최대 길이 텍스트·이진형의 Key 제한 및 INCLUDE 허용 범위를 구분하고 `text`·`ntext`·`image`는 양쪽에서 보류한다. [최대 용량](https://learn.microsoft.com/en-us/sql/sql-server/maximum-capacity-specifications-for-sql-server) · [INCLUDE 제약](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-indexes-with-included-columns)

AST는 단일 배치·단일 `CREATE NONCLUSTERED INDEX` 및 배치·옵션·필터·유일성·대상·이름·Key·INCLUDE를 확인한다. Key 방향은 Showplan에 기록되지 않아 SQL 구문에 지정하지 않는다. 초안에 DB 전환을 넣지 않고 화면에 대상 DB를 별도 표시한다. 대괄호 내부 점·공백·보충 Unicode 및 닫는 대괄호를 검증했다. 제어 문자, 과도한 길이, 주석·세미콜론 포함 이름 등은 기존 보수적 식별자 정책으로 보류한다. [CREATE INDEX](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-index-transact-sql)

## 프로시저 범위와 흐름

- ScriptDom AST에서 배치·프로시저·상위 문장·Query Block·제어 프레임과 UTF-16 시작점·길이를 기록한다. CREATE/ALTER/CREATE OR ALTER, 여러 GO, LF·CRLF·이모지와 주석을 대조했다.
- INSERT SELECT, JOIN UPDATE/DELETE, SELECT INTO, MERGE, OUTPUT INTO, INSERT EXEC에서 원본과 대상을 나눴다. CREATE/ALTER/DROP TABLE과 TRUNCATE는 기존 DDL 직접 대상 정보다. CREATE INDEX 대상은 별도 DDL 관계다. DROP INDEX 등 지원하지 않는 문장은 상세 역할 미지원으로 남는다. [UPDATE](https://learn.microsoft.com/en-us/sql/t-sql/queries/update-transact-sql) · [DELETE](https://learn.microsoft.com/en-us/sql/t-sql/statements/delete-transact-sql) · [MERGE](https://learn.microsoft.com/en-us/sql/t-sql/statements/merge-transact-sql) · [OUTPUT](https://learn.microsoft.com/en-us/sql/t-sql/queries/output-clause-transact-sql)
- 가장 바깥 FROM의 별칭만 쓰기 대상 판정에 사용한다. Collation에 따라 충돌할 수 있는 표기와 복수 별칭, 갱신 대상이 미확인인 파생 객체는 보류한다. CTE 정의와 참조는 영구 이름과 분리하고 View·Synonym 내부는 확인하지 않는다. READONLY로 선언한 테이블 매개변수 쓰기 위치는 남기되 확인된 쓰기 관계는 생기지 않는다. [CTE](https://learn.microsoft.com/en-us/sql/t-sql/queries/with-common-table-expression-transact-sql) · [테이블 매개변수 제약](https://learn.microsoft.com/en-us/sql/relational-databases/tables/use-table-valued-parameters-database-engine)
- #지역 및 ##전역 이름, 테이블 변수, 외부에서 제공할 수 있는 임시 객체를 나눈다. GO는 배치 경계다. 같은 세션에서 임시 객체 이름이 재사용될 수 있고 테이블 변수는 배치나 프로시저 범위 안에 있다. 같은 이름의 임시 객체 카드에 여러 가능한 수명이 얽히면 정의를 확정하지 않고 참조 위치는 유지한다. [CREATE TABLE](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-table-transact-sql) · [table 형식](https://learn.microsoft.com/en-us/sql/t-sql/data-types/table-transact-sql) · [CREATE PROCEDURE](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-procedure-transact-sql)
- 반복 읽기에는 참조 위치와 문장 수를 따로 집계한다. Self Join 및 IF/ELSE의 읽기 수는 정적 위치다. 반복 UPDATE는 동일한 제어 프레임에서 생성·삭제·변경·불투명 호출·롤백·제어 이동 및 조기 종료의 경계를 넘지 않은 근거만 묶는다. 같은 위치 조건에서도 결과 안전성, 동일 행의 갱신이나 통합 가능성을 판단하지 않는다. WHILE·CURSOR·TRY/CATCH·트랜잭션 명령·조기 종료는 실행 가능성 검토 근거다.
- 객체 읽기 → 문장·CTE, 문장 → 쓰기·생성·외부 호출의 방향을 검증했다. EXEC 문자열이나 변수, `sp_executesql`, 외부·연결 서버·OPENQUERY 내부와 실제 부작용은 미확인이다. 관계 중복 제거는 그래프에만 적용하며 원문 참조 위치는 보존한다. 그래프 500노드·2,500관계 한도를 넘겨도 관계 목록과 분석·보고서 전체 카운트는 유지한다.

## 수정 전후 동일 반례

| ID | 최소 재현과 기준의 관측 | 수정 및 동일 반례 |
| --- | --- | --- |
| B6-01 | MissingIndex의 예외 Server 속성과 같은 대상 안에서 다른 이름에 재사용한 ColumnId, 숫자 형식이 잘못된 ColumnId가 로컬 근거 또는 생성 가능 기록으로 남았다. | `IndexQueryEvidence.cs`에서 원격 제안을 미연결로 유지하고 목표 내 ID와 이름의 양방향 충돌 및 형식 오류를 보류한다. `IndexReviewPanel.tsx`, `schemaApi.ts`에서 보류를 기존 인덱스 집계와 초안까지 유지한다. 4개 실패 → 0개. |
| B6-02 | 카탈로그에서 Disabled/Hypothetical이 null인 동일 Key가 명시적 일치로 처리됐다. 접두부 관계에는 INCLUDE 차이가 없었다. 가상·중복 클러스터형 기록에서 Row Locator를 추정했다. | `SchemaIndexReview.cs`에서 가용성 보류와 실제 명시 컬럼 차이를 나누고 단일 확인된 Row Locator만 사용한다. 4개 실패 → 0개. |
| B6-03 | 같은 Key 인덱스 65개와 고립 인덱스 1개의 비교에서 미검토 가능 쌍 32개에 대상 외 65개가 포함됐다. | `SchemaIndexReview.cs`에서 Key별 비트 집합을 합쳐 비교 가능한 쌍을 한 번씩 계산한다. UI와 보고서에서 전체·검토·대상 외·한도를 구분한다. 1개 실패 → 0개. |
| B6-04 | `char(1701)`과 계산 열을 같이 사용하면 확인된 Key 위반을 미확인으로 표시했다. DDL의 XML Key와 악센트 이름 충돌도 각각 미확인 또는 생성 가능으로 분류됐다. | `SchemaIndexReview.cs`, `SchemaTypes.cs`, `IndexDraftService.cs`에서 확인된 하한·XML 타입·식별자 후보 충돌·기본 방향 AST를 확인한다. 3개 실패 → 0개. |
| B6-05 | UPDATE/DELETE의 `A`와 `Á`·`Ａ`, READONLY 대상 UPDATE/DELETE/OUTPUT INTO에서 실제 쓰기 관계처럼 기록됐다. | `ProcedureReferenceVisitor.cs`에서 별칭 변형 충돌과 읽기 전용 타깃을 보류한다. 5개 실패 → 0개. |
| B6-06 | DROP·재생성, 외부 EXEC, 롤백, 조기 반환·예외 또는 상호 배타적 분기를 건너 두 UPDATE를 같은 검토 근거로 묶었다. 여러 #테이블 정의 중 첫 선언 컬럼이 표시됐다. | `ProcedureStructureAnalyzer.cs`에서 검토 묶음의 수명·제어 프레임·상태 경계와 참조 위치를 분리한다. 9개 실패 → 0개. |

## 빌드·회귀 및 브라우저

| 검사 | 기존 고유 | 신규 | 현재 고유 | 실제 통과 |
| --- | ---: | ---: | ---: | ---: |
| xUnit | 1,064 | 87 | 1,151 | 1,151 |
| Vitest | 273 | 7 | 280 | 280 |
| Chrome E2E | 72 | 2 | 74 | 35 |
| Windows 호스트 | 4 | 0 | 4 | 0 |
| 합계 | 1,413 | 96 | 1,509 | 1,466 |

백엔드 빌드는 경고·오류 0건이었다. 프런트엔드 타입 검사 및 배포 빌드가 성공했으며 기존 Vite 대형 청크 경고는 남아 있다. Chrome 158에서 관련 시나리오 35개가 최종 통과했고 39개 및 Windows 4개는 이번에 실행하지 않았다. 초기 신규 Chrome 시나리오의 원격 제안 선택 대기 문제는 보류 필터로 대상을 고정해 재실행했다. Showplan XSD와 XPath 검증 및 반복 실행은 통과 수에 합산하지 않았다.

## 성능 측정

Windows x64, Ryzen 5 5600, Node 24.22.3, Chrome 158.0.8127.108에서 동일 합성 입력과 루프백 API로 재측정했다. 지연 값은 실제 SQL Server 튜닝 성능이 아닌 앱 처리 시간이다.

| 인덱스 측정 | 기준 빌드(ms) | 수정 빌드(ms) |
| --- | ---: | ---: |
| Showplan 분석 API, 제안 500개·연산자 500개 | 60.41 | 54.24 |
| 같은 규모 Showplan 코어 파싱 | 25.03 | 24.79 |
| 같은 규모 Missing Index만 추출 | 2.85 | 3.82 |
| 브라우저와 같은 후보 분석 모듈, 5,000쌍 검토 | 6.13 | 6.77 |
| 스키마 없이 AST 검증 초안 왕복 | 0.86 | 0.85 |
| 기존 인덱스 500개 비교 왕복, 2,048쌍 검토 | 23.02 | 22.22 |
| 선언 Key 바이트 및 기존 인덱스 500개 대조 왕복 | 17.69 | 21.50 |
| 선언 Key 바이트 확인 포함 초안 왕복 | 17.25 | 23.18 |
| 360px Chrome의 목록 최초 표시, 제안 500개·연산자 501개 | 116.70 | 100.08 |
| 같은 화면의 상세 펼침 단일 관측 | 66.98 | 50.01 |
| 같은 화면의 보고서 단일 관측 | 113.53 | 118.52 |

API 및 후보 모듈은 3회 워밍업 후 15회 중앙값, 최초 목록은 1회 워밍업 후 3회 중앙값이다. Key 바이트는 기존 인덱스 대조와 같은 API에서 측정했다. 스키마 포함 경로는 기준보다 3.81~5.93ms 늘었다. 후보 비교 쌍 수와 500개 화면 상세 상한은 유지됐다.

| 프로시저 측정, 199,892자·521문장 | 기준 빌드(ms) | 수정 빌드(ms) |
| --- | ---: | ---: |
| AST 순회·객체 참조·관계 코어 | 11.04 | 17.51 |
| 반복·수명·검토 그룹화 코어 | 3.36 | 3.54 |
| 구조 순회 및 검토 합계 코어 | 15.23 | 21.44 |
| Chrome 분석 시작부터 응답까지 | 255.75 | 274.49 |
| 구조 화면 최초 표시 | 98.25 | 98.92 |
| 그래프 구성 및 선택 범위 최초 표시 | 100.03 | 100.00 |
| 필터 | 27.26 | 42.41 |
| 페이지 | 50.09 | 66.64 |
| 보고서 | 99.96 | 99.90 |

코어 표에는 고정 입력 10회 워밍업 후 41회 중앙값을 사용했다. Chrome 프로시저 표는 2회 워밍업 후 5회 중앙값이다. 전체 참조 4,369개와 관계 4,305개는 동일했고 수명·제어 경계 재분류 후 검토 항목이 744개에서 745개가 됐다. 그래프는 전체 규모가 한도를 넘겨 문장 단위로 좁힌 경로를 측정했다. 단일 측정 세트에서 코어 구조 합계가 6.21ms, Chrome 분석 완료가 18.74ms 늘었다. 원인 및 반복 측정 재현성은 13-B-8과 13-B-9에서 확인한다.

## 보안과 보고서·복원

기본 Markdown·HTML 및 프로젝트 JSON은 구조와 집계의 고정 필드만 내보낸다. 합성 표식으로 원본 SQL·Showplan·DDL·생성 SQL, 원격 이름, 객체·인덱스·필터와 동적 SQL 원문 제외를 검증했다. 가용성 미기록의 새 집계 값은 이전 양식의 JSON V1/V2에 없어도 불러올 수 있다. 세션의 상세와 복원된 과거 요약을 구분한다. 128 KiB 제한과 루프백 API·Host/Origin, Showplan의 DTD·외부 엔터티 방어 정책을 유지했다.

## 운영 검증의 한계와 13-B-7 인계

실제 DB 접속, SQL·DDL 실행, SQL Server 컴파일, 운영 카탈로그 수집·Collation·권한·SET·저장 공간·실제 값 길이·쓰기 비용 검증은 하지 않았다. 실제 인덱스 대체 가능성, 실행 성능, 동적 본문, 완전한 컬럼 의존성, 프로시저 결과 동등성은 미확인이다. 정적 객체 그래프는 제어 경로 전체를 실행하지 않는다. 최신 서버 전용 XSD 차이는 [실행계획 최종 검증](execution-plan-final-validation.md)에 남겼다.

B1-01 재연결 후 검토 상태 복원, B1-02 및 B1-03의 변화 관계 집계·중복 이동 항목은 [기존 백로그](final-quality-backlog.md) 상태를 유지한다. 후속 대조는 QueryPlan 범위, 같은 근거의 중복 제거, 인덱스·프로시저 증거, 생성 보류와 스키마 충돌, Worker 정밀도와 SSMS 연결, 현재 상태 무효화, 화면 집계와 보고서·JSON의 일관성을 포함한다. 이번 작업에서 종합 엔진의 신규 결함은 확정하지 않았다.

## 변경 파일

- 백엔드 인덱스와 자료형 · `IndexDraftService.cs`, `IndexQueryEvidence.cs`, `SchemaIndexReview.cs`, `SchemaTypes.cs`
- 백엔드 프로시저 및 Golden · `ProcedureReferenceVisitor.cs`, `ProcedureStructureAnalyzer.cs`, `IndexProcedureFinalGoldenTests.cs` (신규)
- 화면·모델·보고서 · `IndexReviewPanel.tsx`, `indexAnalysis.ts`, `procedureStructure.ts`, `localProject.ts`, `indexReport.ts`, `SchemaPanel.tsx`, `SchemaPlanEvidence.tsx`, `schemaApi.ts`, `schemaModels.ts`, `schemaSummary.ts`
- 화면과 프로젝트 테스트 · `ProcedureFlowGraph.test.tsx` (신규), `indexAnalysis.test.ts`, `localProject.test.ts`
- Chrome · `procedure-workflow.mjs`, `schema-workflow.mjs`, `workflow.mjs`
- 문서 · 이 보고서 (신규), [최종 검증 계획](final-quality-validation-plan.md), [백로그](final-quality-backlog.md)
