# Phase 13-B 최종 품질 검증 계획

## 기준점과 범위

Phase 13-A 기준점은 `2994e839a462e21d9f3f1309425e48855ceba6d9`이며 로컬 `main`에 fast-forward로 반영했다. 부모는 Phase 12-B의 `e955d31`이다. 13-A의 24개 파일, 독립 Fixture, 기존 검증 로그와 집중 회귀를 대조했다. 스테이징 검사에서 발견한 신규 테스트 파일 끝 빈 줄 한 줄을 제거한 뒤 기준점을 확정했다. 13-B-1 조사 문서는 별도 `codex/phase-13-b-1` 작업 트리에 둔다.

최종 검증은 SQL001~011, PLAN001~006, 개선 초안, 오프라인 스키마·자료형·객체 바인딩·NULL, 인덱스, 프로시저, 종합 분석, 전후 계획·SSMS 비교, 저장·보고서, 성능·반복 사용, 로컬 보안, Windows 배포를 포함한다. 각 단계는 관측 결과, 수기 기대값과 보류 사유를 함께 기록한다. 증거가 부족한 항목은 [결함 및 검증 백로그](final-quality-backlog.md)에 남긴다.

## 개발 환경

| 항목 | 확인 값 |
| --- | --- |
| OS 및 실행 셸 | Windows x64 빌드 26200, PowerShell 7.6.9 |
| Git | 2.53.0.windows.3 |
| .NET SDK / ASP.NET Core | 10.0.404 / 10.0.15, 전체 프로젝트 `net10.0` |
| SQL 파서 | ScriptDom 170.128.0, `TSql160Parser`, 기본 인용 식별자 설정 true |
| 주 검증 Node / npm | 24.22.3 / 11.6.2. npm은 세션 PATH에 없어 로컬 `npm-cli.js`로 실행했다. |
| Chrome / Playwright | 158.0.8127.91 / playwright-core 1.65.1 |
| 프런트엔드 | React 19.2.4, TypeScript 5.9.3, Vite 8.3.8, Vitest 4.1.12, jsdom 29.1.1 |

README의 개발 기준은 Node 24다. 조사한 트리에서 앱의 `engines`, `.nvmrc`, `.node-version` 및 `global.json`을 찾지 못했다. 잠금 파일의 개별 의존성 계약은 Vite가 `^20.19.0 || >=22.12.0`, jsdom이 `^20.19.0 || ^22.13.0 || >=24.0.0`이다. Node 20 전체의 호환성을 추론하지 않는다. 패키징은 `scripts/build-windows.ps1`의 `npm ci`와 프런트엔드 빌드, 자체 포함 `win-x64` 게시, 화면 자산 점검 순서다. [README](../../README.md) · [패키징 스크립트](../../scripts/build-windows.ps1)

Phase 13-A에서 Node 20.20.2의 Windows 호스트 04번은 `execFile`의 7초 한도에서 종료 코드 1을 수집하지 못했다. Node 24.22.3으로 바꿔 4개가 모두 통과했다. 13-B-1에서 기존 13-A EXE를 같은 경로 조건으로 `wwwroot`만 빼 복제한 뒤 `--no-browser`와 7초 제한으로 직접 교차 실행했다. Node 20.13.1은 131~312ms, Node 24.22.3은 127~129ms였고, 각 3회 모두 코드 1과 안내를 반환했으며 리스너를 열지 않았다. 이전 버전과 전체 테스트 하네스 조건은 이번에 재현하지 않았다. 원인 및 장시간 재발 여부는 B1-06에 남긴다.

## 테스트 기준과 이번 실행

| 검사 | Phase 13-A 기존 기록 | 13-B-1 현재 실행 |
| --- | ---: | --- |
| xUnit | 715 | 스키마·개선 초안·의미 회귀 177 통과 |
| Vitest | 271 | 통합·초안·App·프로젝트·보고서 81 통과 |
| 실제 Chrome E2E | 69 | 전체 미실행. 별도 재연결·관계 표시 조사 2건에서 결함 재현 |
| Windows 로컬 호스트 | 4 | 전체 미실행. 누락 자산 직접 프로브 6회는 정상 종료 |
| 고유 테스트 합계 | 1,059 | 집중 회귀 258 통과 |

작업 트리 루트에서 `dotnet build backend/SqlTuningLab.sln --no-restore --nologo`를 실행해 오류·경고 0건을 확인했다. 같은 위치에서 아래 백엔드 필터를 사용했다. 프런트엔드는 `frontend`에서 아래 스크립트를 실행했다. npm 바이너리가 없는 환경에서는 Node로 프로젝트 도구 디렉터리의 npm CLI를 호출했다.

```powershell
dotnet test backend/SqlTuningLab.Tests/SqlTuningLab.Tests.csproj --no-build --no-restore --nologo --filter 'FullyQualifiedName~RewriteCandidateTests|FullyQualifiedName~RewriteSemanticsTests|FullyQualifiedName~SchemaAnalysisTests'
npm run typecheck
npm run test -- src/integrated/integratedAnalysis.test.ts src/rewriteCandidates.test.ts src/App.test.tsx src/project/localProject.test.ts src/components/TuningReportPanel.test.tsx
```

집중 테스트의 실패·건너뜀·취소·시간 초과는 0건이다. 브라우저·모델 조사 프로브와 Windows 직접 실행은 고유 회귀 테스트 집계에 더하지 않았다. 이번에는 전체 1,059개, 프런트엔드 배포 빌드, 전체 Chrome·Windows 패키지 회귀 및 성능 재측정을 수행하지 않았다.

## 독립 Golden 검증 현황

표의 표본은 입력 또는 명시한 판정 단위다. 동일 파일이 여러 분석기를 검증하는 경우 표본을 합산하지 않는다. 수기 토큰·범위·정답, 독립 XPath 결과와 제품의 동작을 고정한 회귀 검사는 용도가 다르다. 테스트 파일에서 기대값 출처가 확인되지 않으면 독립 정확도 분모에서 제외한다. 이번 조사에서는 정확도를 새로 산출하지 않았다.

| 영역 | 독립 표본과 기대값 출처 | 주요 대조 및 검증 공백 |
| --- | --- | --- |
| SQL001~008 | `static-sql.json` 단독 29개·혼합 1개. 수기 판정과 목표 토큰의 UTF-16 범위 | EXISTS, COUNT, JOIN 범위, 주석·리터럴, LIKE·ESCAPE, OR 분기. 동적 구문, 중첩 CTE·상관 범위 보강 |
| SQL009~011 | `search-predicates.json` 단독 38개·혼합 1개. 수기 패턴·토큰·출현 순서 | NULL·컬럼 연산·선택 조건의 양성·음성·미지원. 사용자 함수·괄호 혼합·범위와 토큰 줄바꿈 보강 |
| PLAN001~003 | 기존 공개 10개·합성 2개와 13-B-4의 공개 7개·다중 QueryPlan 합성 표본·독립 수치 반례 | Convert와 Spill 귀속, 정밀도 경계, 0·누락 및 완료 비교 보류. 17.x 전용 공식 XSD와 실제 수집 조건은 미확인 |
| PLAN004~006 | 기존 공개 10개·합성 4개 및 13-B-4 보강 표본 | QueryPlan Grant·Lookup·통계 귀속과 단위, 0·누락을 대조했다. 신규 공개 표본에 없던 명시적 Grant·통계 경고는 합성으로 검증 |
| 병목·비교 | 기존 공개 10개·합성 5개, 13-B-4의 공개 7개와 작업자·범위 반례. 독립 XPath와 동점·UInt64 및 정수 임계값 | Row/Batch, 포함·배타 시간, 서버 범위와 이전 선택, 진단·보고서. 실제 병목 원인과 운영 워크로드는 미검증 |
| 개선 SQL | 기존 `rewrite-candidates.json` 54쌍과 13-B-3의 `rewrite-safety.json` 127쌍. 논리 모델 63건, 신규 수기 전제조건 61개 | 변경 AST, UTF-16과 문장·쿼리 범위, 날짜·정수·NULL·빈 집합·Collation 반례, 서버 차단. 실제 SQL Server 자료형과 세션 의미는 미검증 |
| 프로시저 | `procedure-structure.json` 수기 5개. 문장 15, 참조 22, 관계 28, 검토 4, 보류 10 | 문장 순서·흐름·임시 객체·별칭·호출. 중첩 분기에서 객체 재정의 및 동적 호출 보류 검증 확대 |
| 스키마 바인딩 | 기존 Golden 18개와 13-B-5 바인딩 52개, 카탈로그 수집 범위 3개 | DB·Schema·Collation, 컬럼 범위·상관 참조, CTE·파생·APPLY, 임시 객체. 실제 카탈로그와 완전한 SQL Server 바인딩은 미검증 |
| 자료형·NULL 전제조건 | 기존 Golden 19개와 13-B-3의 스키마 포함 개선 반례 53개. 13-B-5에서 독립 바이트 41개와 기본형·별칭·DDL·JSON 반례 보강 | OUTER JOIN 방향·APPLY·계산 열·충돌·NULL 확장을 대조했다. 실제 엔진의 변환 오류와 결과 동등성은 미검증 |
| 카탈로그·인덱스 | 합성 `schema-metadata.json` 1개에 객체 3·인덱스 7. Missing Index 독립 XPath는 공개 10개·합성 6개 | 공개 3그룹·3제안, 신규 합성 5그룹·9제안. 기존 인덱스 관계는 같은 카탈로그와 인라인 기대값을 공유하므로 독립 비교쌍 총수를 별도 확정할 필요가 있다. |
| SSMS | 수기 합성 측정·회차·연결 12개 | 0·누락·LOB·시간과 IO의 상충·표본 수. 지역화 및 같은 실행의 공개 계획·메시지 쌍 보강 |
| 종합 근거 | `integrated-tuning-analysis.json` 13개 수기 기대값. 별도 통합 테스트 16개 | 동일 Lookup 3출처, 다른 QueryPlan의 동일 NodeId, 범위·전제조건·생성 차단. 재연결·중복 관계·보고서 상태 확인을 확대한다. |

[Golden 파일](../../backend/SqlTuningLab.Tests/Fixtures/Golden) · [SQL·PLAN·SSMS 독립 검증](../phase9/validation-results.md) · [PLAN004~006](../phase10/memory-lookup-statistics-diagnostics-design.md) · [병목](../phase10/bottleneck-analysis-design.md) · [인덱스](../phase11/index-candidate-analysis-design.md) · [프로시저](../phase11/procedure-structure-analysis-design.md) · [개선 SQL](../phase12/sql-rewrite-candidate-design.md) · [오프라인 스키마](../phase12/schema-aware-analysis-design.md) · [종합 분석](integrated-tuning-analysis-design.md)

## Phase 13-A 성능 기준

동일 Windows 배포본과 Chrome에서 워밍업 3회 후 10회 측정한 이전 기록이다. 이번 13-B-1에서는 성능을 재측정하지 않았다.

| 항목 | 13-A 중앙값 |
| --- | ---: |
| SQL 진단 1,088개 표시 | 202.74ms |
| PLAN 진단 2,000개·연산자 500개 표시 | 289.92ms |
| 500노드 그래프 처음 열기 | 412.28ms |
| 스키마 500개 / 1,000개 개선 SQL 생성 완료 | 73.78 / 99.14ms |
| 대량 통합 모델 / 종합 화면 열기 | 23.42 / 104.21ms |
| 필터 / 페이지 / 상세 | 33.48 / 66.52 / 62.19ms |

13-A의 후보 생성은 해당 측정에서 100ms 목표 이내였다. 12-B의 별도 실험은 500/1,000개에서 105/194ms였고 단계별 비용이 분리되지 않았다. 최초 그래프 이동은 이전 10-C의 100ms 목표를 넘긴 기록이 있으며, 13-A의 종합 상세에서 500노드로 이동도 중앙값 336ms였다. 13-A의 Vite 500kB 경고와 통합 화면의 순수 추가 힙 미분리는 이어서 확인한다. 브라우저 표본을 새 컨텍스트로 나눠 얻은 13-A 수치로 반복 사용 안정성을 판단하지 않는다. [측정 조건과 범위](integrated-tuning-analysis-design.md#성능-측정)

## 단계별 검증 계획

| 단계 | 검증 목표와 완료 근거 |
| --- | --- |
| 13-B-1 기준선 | 기준 커밋, 환경, 집중 회귀와 우선순위 백로그를 확보한다. |
| 13-B-2 SQL001~011 | 완료. 기존 69개·신규 36개를 대조하고 SQL008 Collation 오탐을 수정했다. 집중 xUnit 540개 통과. [정적 SQL 검증 결과](static-sql-final-validation.md) |
| 13-B-3 개선 SQL 안전성 | 완료. 동일 127개 신규 표본의 잘못된 초안 6건을 0건으로 수정했다. xUnit 912개·Vitest 271개·집중 Chrome 18개 통과. [개선 SQL 검증 결과](rewrite-safety-final-validation.md) |
| 13-B-4 PLAN001~006·병목 | 완료. 공개 7개·합성 계획과 독립 반례를 보강했다. Worker 중복 합산, PLAN003 경계, 조회 완료 근거, 경고 범위와 전후·SSMS 연결 오류를 수정했다. [실행계획 최종 검증](execution-plan-final-validation.md) |
| 13-B-5 스키마·바인딩 | 완료. 신규 독립 114개와 기존 회귀로 식별·컬럼 범위·NULL·전제조건을 대조했다. 동일 신규 표본 기준 실패 30건을 수정본에서 0건으로 줄였다. [스키마 최종 검증](schema-analysis-final-validation.md) |
| 13-B-6 인덱스·프로시저 | 신규 독립 87개에서 기준 빌드의 26개 실패를 수정했다. XSD·XPath, Index Key·INCLUDE·ColumnId, DML 대상·수명·방향과 그래프 제한을 대조했다. [인덱스·프로시저 최종 검증](index-and-procedure-final-validation.md) |
| 13-B-7 종합 분석 | 백로그 B1-01~03을 수정하고 기존 Golden 13개에 독립 Vitest 13개와 Chrome 5개를 보강했다. 근거 소유, 정밀도, 전제조건, 상태와 내보내기 집계를 대조했다. [종합 분석 최종 검증](integrated-analysis-final-validation.md) |
| 13-B-8 백엔드·전송 | 같은 Release 조건에서 루프백 47개 응답 원문을 대조했다. 2,000객체 검증은 1.523→0.632ms였고, 동일 객체 인덱스 요약의 독립 API 비교는 142.43→86.38ms였다. SQL·XML·직렬화 및 Chrome 수신 비용을 분리 기록했다. [백엔드·전송 검증](backend-performance-final-validation.md) |
| 13-B-9 프런트엔드 렌더링 | 고밀도 종합 모델 교차 중앙값 23.94→19.73ms. 실행계획의 선택 렌더링을 줄이고 동일한 연결 경로를 유지하며 SVG DOM을 줄였다. 목록·Monaco·스키마의 수신 이후 단계를 별도로 기록했다. [프런트엔드 계측](frontend-performance-final-validation.md) |
| 13-B-10 메모리·반복 사용 | Chrome 혼합 업무 자연 30회·진단 GC 50회, 대형 입력 30회, 로컬 API 각 50회를 사용했다. 이전 검토·평가 상태의 참조를 수정하고 세 재현에서 교체 자료의 회수를 확인했다. 제품 수명과 Chrome 진단 도구의 DOM 보유 경로를 기록했다. [메모리·안정성 검증](memory-stability-final-validation.md) |
| 13-B-11 UI·UX·접근성 | 기준·수정 Release에서 업무 흐름과 320~1920px, 실제 Chrome 확대 125~200%를 비교했다. 작업 링크·종합 필터 및 초점·다운로드 복구·자료 교체 안내를 수정하고 신규 Chrome 4개를 통과했다. [화면과 업무 흐름 검증](ui-ux-final-validation.md) |
| 13-B-12 보안 | Windows 제품 호스트의 요청 경계, 입력 크기, 서버 생성 판단, 원문 없는 기본 내보내기, 로그와 저장소, 공개 공급망 공지를 확인했다. 응답 캐시, 다운로드 정리, 입력 JSON 및 DDL 끝 공백을 수정했다. [로컬 보안 최종 검증](security-final-validation.md) |
| 13-B-13 전체 회귀 | 패치된 SDK·런타임에서 전체 xUnit·Vitest·Chrome·Windows를 실행한다. 신규 보안 테스트와 입력 경계 검사, 미실행 범위를 함께 기록한다. [보안 인계 명령](security-final-validation.md#13-b-13과-13-b-14-인계) |
| 13-B-14 Windows EXE·문서 | self-contained 패키지에 포함된 .NET·ASP.NET Core 보안 버전, 파일 구성, 루프백·브라우저·포트 해제·한글과 공백 경로를 검증하고 문서를 확정한다. |

## 실제 DB 미검증 범위

SQL Server에서의 결과 동등성, 자료형·Collation 및 SET 옵션별 동작, 결과의 중복·순서·부작용, 실제 Showplan 수집 조건, 인덱스 유지 비용, 운영 SSMS 권한별 메타데이터 범위 및 SQL 튜닝 효과는 미검증이다. 앱 내부의 파싱·AST 검증과 사용자가 수집한 실측의 조건부 비교를 근거로 운영 효과를 확정하지 않는다.

## 13-B-1에서 인계한 SQL 반례 범위

아래는 13-B-1이 13-B-2에 인계한 후보 목록이다. 13-B-2에서 실제로 선택한 반례, 실행 결과 및 남은 의미 검증 범위는 별도 보고서에 기록했다. [정적 SQL 검증 결과와 13-B-3 인계](static-sql-final-validation.md)

| 규칙 | 우선 추가할 독립 대조 |
| --- | --- |
| SQL001 | 중첩 EXISTS 안의 투영과 바깥 SELECT의 별표, COUNT(*)·주석·문자열·동적 SQL 분리 |
| SQL002 | WHERE 안 날짜/직접 컬럼 함수와 상수·변수·SELECT 투영, 상관 서브쿼리의 부모 범위와 분리 |
| SQL003 | 선행 `%`·`_`와 이스케이프·브래킷 리터럴·변수, Unicode 문자열 앞뒤 위치 |
| SQL004 | 서브쿼리 NOT IN과 값 목록·NOT EXISTS, NOT 괄호와 실제 NULL·빈 집합 가이드 |
| SQL005 | 같은 컬럼 OR 연쇄와 혼합 컬럼, 중첩 AND·OR의 경계, 인용 별칭과 리터럴 유형 |
| SQL006 | SELECT DISTINCT와 집계 DISTINCT, UNION 분기·중첩 SELECT별 소유자 |
| SQL007 | JOIN ON의 직접 CAST/CONVERT와 WHERE 투영, OUTER JOIN·MERGE·TRY 종류의 지원 범위 |
| SQL008 | 같은 Query Block의 반복과 CTE·UNION·중첩 블록의 차이, 길이·style·Collation·별칭 |
| SQL009 | WHERE·JOIN의 직접 ISNULL/COALESCE와 SELECT·SET·사용자 함수, 여러 인수와 NULL 리터럴 |
| SQL010 | 검색 조건의 컬럼 연산과 상수·변수·함수·문자열, 산술 우선순위와 바깥 Query Block |
| SQL011 | NULL 선택 조건과 센티널, 서로 다른 변수·동일 철자 대소문자·괄호와 추가 OR·SET 분리 |

공통 교차 검증은 GO 다중 배치, CRLF/LF, 한글과 보충 Unicode, 인용 식별자 및 잘못된 구문이다. 뜯어낸 조건의 결과 의미와 실제 효과는 별도의 검증 단위로 남긴다.
