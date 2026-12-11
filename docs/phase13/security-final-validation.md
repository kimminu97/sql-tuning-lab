# Phase 13-B-12 로컬 보안과 민감정보 보호 검증

## 기준점과 환경

13-B-11의 변경 19개와 기존 고유 테스트 1,535개를 대조했다. `9fed01deee60d80d569ab04b81897bbfbb7bfb6f`를 로컬 `main`에 fast-forward했다. 이번 변경은 `codex/phase-13-b-12`에 둔다.

Windows 11 25H2, Chrome 158.0.8127.109, Node 24.22.3, React·React DOM 19.2.4, Monaco 0.52.2, Vite 8.3.8, ScriptDom 170.128.0을 사용했다. 기준 .NET 10.0.15, SDK 10.0.404를 확인했다. Microsoft 공식 .NET·ASP.NET Core 10.0.16과 SDK 10.0.405 아카이브를 SHA-512로 대조하고 로컬 격리 폴더에 배치했다. Windows 호스트는 프레임워크 종속 Release와 Vite 정적 자산으로 검증했다. [Microsoft 릴리스](https://github.com/dotnet/core/blob/main/release-notes/10.0/10.0.16/10.0.16.md)

## 위협 모델과 데이터 흐름

외부 웹 Origin의 로컬 API 접근, 의도하지 않은 리스너, 입력 크기·파싱, 출력 이스케이프, 저장·로그와 공급망을 점검했다. 신뢰 경계는 제품의 127.0.0.1 주소와 브라우저 Origin이다. 로컬 실행 권한, 확장 프로그램, 관리자 및 침해된 OS를 별도 신뢰 영역으로 본다. 검증에는 합성 자료와 기존 공개 계획을 사용했다. 공격 재현 대신 입력 계약, 정책, 안전한 출력 및 기존 방어 회귀를 검사했다.

| 단계 | 데이터 및 경계 |
| --- | --- |
| 편집·파일 입력 | 원문 SQL·DDL·SSMS와 파일은 사용자가 명시적으로 입력한다. 활성 Monaco 모델, File, 브라우저 상태에 남을 수 있다. |
| 전송 및 파싱 | API는 상대 URL·same-origin·리다이렉트 거부를 사용한다. 서버가 SQL·Showplan·스키마를 읽고 브라우저가 SSMS와 프로젝트를 읽는다. DB 드라이버, SQL·DDL 실행, 외부 AI 연동을 찾지 않았다. |
| 응답과 표시 | 원문 위치, 진단, 메타데이터와 검토용 초안을 현재 화면에 표시한다. 일부 의도된 API 응답에는 검토에 필요한 SQL 조각과 식별자가 있다. |
| 복사 및 저장 | 복사와 내보내기는 사용자 조작에서 발생한다. 기본 분석 요약은 SQL·Showplan·스키마·초안 원문을 제외한다. 사용자가 입력한 제목·메모·실측 설명은 확인 뒤 저장하며 스스로 넣은 민감정보는 작성자가 검토한다. |
| 교체 및 종료 | 요청 취소, 범위 검사, 이전 객체 및 URL 해제를 사용한다. 사용자가 저장·복사한 파일과 OS의 페이지 파일·덤프는 별도 경계다. |

### 실제 공개 표면

기능 API 12개는 POST다. Windows 호스트의 정적 표면은 GET/HEAD `/`와 지정 디렉터리의 `/assets`다.

| 기능 | 경로 |
| --- | --- |
| SQL 진단·초안 | `/api/analyze`, `/api/analyze/rewrite` |
| 오프라인 스키마 | `/api/schema/import`, `/api/schema/evaluate`, `/api/schema/plan-objects` |
| 스키마 인덱스 | `/api/schema/index`, `/api/schema/index-summary`, `/api/schema/existing-indexes` |
| Showplan | `/api/execution-plan/analyze`, `/api/execution-plan/compare`, `/api/execution-plan/index-draft` |
| 문장 연결 | `/api/sql-plan-links` |

상태·Swagger·디버그·계측 엔드포인트 등록을 찾지 않았다. `Server-Timing`은 고정 구간 이름과 소요 시간을 담는다. Vite 및 일반 ASP.NET Core 개발 호스트는 별도 실행 경로다. 아래 Host·Origin·헤더 결과는 Windows 제품 호스트에 해당한다.

## 로컬 접근 정책 및 정적 파일

- **Verified** · 실행 PID의 IPv4·IPv6 리스너를 대조했다. Windows 호스트는 IPv4 루프백의 동적 포트 한 곳을 열고 그 주소와 실제 포트를 Host로 받는다. 자식의 `ASPNETCORE_URLS`, HTTP/HTTPS 포트, `DOTNET_ENVIRONMENT` 및 Kestrel Endpoint 설정이 제품 주소를 바꾸지 않았다. 별도 두 인스턴스와 종료 후 포트 해제를 확인했다. [Kestrel](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel?view=aspnetcore-10.0) · [Host Filtering](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel/host-filtering?view=aspnetcore-10.0)
- **Verified** · API에서 Origin이 있으면 정확한 로컬 Origin을, Fetch Metadata가 있으면 `same-origin`을 요구한다. 헤더 없는 정상 로컬 호출도 지원한다. 다른 Origin·불일치·OPTIONS는 라우팅 전에 거부한다. 실제 Chrome의 별도 로컬 Origin과 기존 HTTP 검증에서 403 및 CORS 헤더 부재를 확인했다. [Fetch Metadata](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Site) · [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) · [OWASP CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- **Verified** · JavaScript·CSS·Monaco Worker가 로컬 자산에서 열렸다. API·자산의 알려지지 않은 경로와 구성·Git 파일의 기존 404 회귀를 사용했다. 검증용 `wwwroot`에는 소스맵, Fixture, 스냅샷, 런타임 probe 또는 사용자 파일이 없었다. 최종 배포 ZIP의 구성은 미검증이다.
- **Fixed** · Windows 제품 API에 `Cache-Control: no-store`를 설정한다. `nosniff`와 `X-Frame-Options: DENY`를 유지했다. HTML 보고서에는 별도 CSP가 있다. 제품 페이지 전체 CSP와 Referrer-Policy 추가는 이번에 적용하지 않았다. [Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control)

## 파서 및 자원 제한

| 표면 | 실제 제한과 확인 |
| --- | --- |
| SQL | 최대 200,000 UTF-16 코드 단위. TSql160Parser에서 읽고 위치·오류 코드만 제공한다. 분석 계약은 AST와 소유 문맥을 사용한다. |
| XML | 파일당 10 MiB, 깊이 128, 노드·속성 150,000, 별도 문서 문자 제한. 첫 패스가 경계를 확인하고 같은 보호 설정의 리더로 트리를 읽는다. DTD 금지 및 Resolver 없음. 비교도 같은 파서를 쓰며 전체 요청은 20 MiB + 64 KiB다. 파일을 디스크에 스풀하지 않는다. [OWASP XXE](https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html) |
| 스키마 | wire 16 MiB, 메타데이터 10 MiB UTF-8, DDL 1,000,000 UTF-16, 객체 2,000개, JSON 깊이 16, 컬럼·인덱스·관계 수 제한. 예약된 키, 중복, 자료형·이름·ID·NULL의 구조를 확인한다. 레거시 인덱스 입력은 1 MiB와 깊이 10이다. [OWASP 입력 검증](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html) |
| 프로젝트·SSMS | 프로젝트 V1/V2는 128 KiB, 깊이 12, 배열·속성 64, 전체 노드 4,096이다. SSMS 메시지는 2 MiB, 레코드 4,096, 별도의 회차 제한을 적용한다. 브라우저에서 처리한다. |

**Verified** · Windows 제품 호스트에서 고정 순서의 합성 경계 19건을 실행했다. 무작위 seed는 사용하지 않았다. SQL·DDL·XML·JSON에서 한도 직전과 한도가 HTTP 200, 1단위 초과가 413이었다. 스키마 객체 1,999·2,000개는 200, 2,001개는 `object-limit` 정책의 400이었다. Showplan 비교의 파일 두 개가 각각 10 MiB면 수락하고 한 파일이 한 바이트 초과하면 413이었다. 최대 파일 본문 합계는 20 MiB였으며 multipart 포맷 오버헤드가 추가된다. 요청당 제한 시간은 30초, 시스템 여유 메모리 하한은 1.5 GiB다. 마지막 정상 SQL은 200이었다.

분석 전송 오류, 제한 초과 뒤 정상 요청 및 허용된 구조의 기존 회귀를 사용했다. 파서 내부 연산의 즉시 취소, 모든 깊이·압축·코딩 조합, 비정상 전송의 전체 순열은 미검증이다.

## 생성 안전성 및 상태

- 개선 SQL은 서버에서 SQL·패턴·편집 범위를 다시 검증한다. SQL004 NULL, 별칭형과 가림, Collation, 원문 외 구간, SQL011의 허용 분기와 같은 기존 Golden을 보존한다. 검토 완료는 사용자의 기록이다.
- 인덱스 초안은 대상, 식별자, ColumnId, Key·INCLUDE 등 입력을 확인하고 다시 파싱한 AST로 단일 비고유 CREATE NONCLUSTERED INDEX와 대상·컬럼·옵션을 검증한다. 스키마 기반 경로는 사용자 환경 확인 및 정의 비교를 사용한다. 정적 스키마는 운영 DB 정의의 진위 및 최신성을 보장하지 않는다.
- 요청의 원문과 제출 스키마를 기준으로 서버가 검증하며 브라우저는 SQL·계획·스키마·환경 교체 뒤의 이전 초안과 복사를 무효화한다. 프로젝트 V1/V2의 과거 요약은 현재 생성 판단에 적용되지 않는다. [개선 SQL](rewrite-safety-final-validation.md) · [스키마](schema-analysis-final-validation.md) · [인덱스](index-and-procedure-final-validation.md)

## 출력, 브라우저 저장 및 로그

- **Verified** · React 텍스트 경로, HTML 이스케이프, Markdown의 구조·자동 URL 인식 문자 처리 및 HTML 파일의 CSP를 확인했다. 무해한 HTML 모양의 제목은 Chrome에서 글자로 표시됐다. 기존 Chrome에서 저장한 HTML을 격리 페이지에서 열어 자동 외부 요청과 예상 외 요소가 없는지 확인했다. 외부 Markdown 뷰어는 별도 경계다. [OWASP XSS 방어](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- **Verified** · 업무 흐름의 제품 페이지에서 외부 HTTP(S) 요청을 검사했다. Chrome 자체의 백그라운드 통신이나 사용자가 여는 외부 자료와 구분한다. 새 브라우저 검사는 SQL·객체·스키마의 합성 표식을 서버·브라우저 로그, Markdown·HTML·JSON, localStorage·sessionStorage·IndexedDB 및 현재 주소에서 검사한다. Cache Storage·Service Worker가 비어 있고 새로고침으로 활성 분석이 복원되지 않는지 확인한다. [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- **Limitation** · 프로젝트는 허용 키·값 및 수치·깊이·배열을 확인하고 예약 키를 거부한다. 브라우저의 `JSON.parse`가 선행하는 V1/V2 경로는 모든 중복 속성을 따로 판별하지 않는다. 실제 파일 직접 저장, 운영체제 메모리의 물리적 삭제, 브라우저 프로필 전체 삭제는 제품 경계 밖이다.

## 보호 공백과 수정

| ID | 우선순위 | 기준 관측 | 최종 수정과 회귀 |
| --- | --- | --- | --- |
| B12-01 | P2 | 정상 제품 API 응답의 캐시 금지 헤더가 없었다. 실제 디스크 저장은 관측하지 않았다. | `WindowsLocalPackage.cs`에서 no-store를 설정했다. 동일 Windows 테스트의 정상 200·오류 400 응답을 확인했다. |
| B12-02 | P2 | 다운로드 URL을 만든 뒤 링크 준비 실패를 주입하면 해제가 예약되지 않았다. 기준 Vitest에서 해제 0회였다. | `downloadBlob.ts`에서 링크 준비부터 클릭까지 정리 범위를 확대했다. 실패 후 URL 해제 1회, 정상 링크 제거 및 브라우저 시작 유예를 검증했다. |
| B12-03 | P2 | 기준 xUnit에서 중복·미지원 속성·숫자 문자열 4건이 200이었고, 미지원 인코딩 한 건은 처리되지 않은 예외와 Windows EventLog 권한 오류를 기록했다. | `Program.cs` 및 `IndexDraftEndpoint.cs`의 입력 계약과 오류 정책을 적용했다. 동일 5건에서 400 또는 415, 고정 오류 및 정상 후속 SQL을 확인했다. |
| B12-04 | P2 | 합성 DDL의 마지막 줄에 긴 공백이 붙어 총 999,999자였을 때 로컬 가져오기가 30초 이내 응답하지 않았다. 같은 크기의 개행 표본은 약 387ms였다. | `SchemaDdl.cs`에서 원본 크기를 확인한 뒤 파서에 전달하는 마지막 가로 공백·탭을 제거했다. 같은 요청은 12~21ms, 100만 자는 10~28ms였다. 두 응답이 공백 없는 스키마와 바이트 단위로 같았고 100만 자 초과는 413이었다. 내부 공백과 개행은 보존한다. 입력 끝 구문 오류의 열은 제거된 공백 앞에 표시될 수 있다. |

## 의존성과 배포 자료

| 범위 | 확인 결과 |
| --- | --- |
| npm | 공개 npm 레지스트리 감사 전체·`--omit=dev`가 각각 성공했고 반환된 알려진 공지는 각 0건이었다. 제한된 네트워크의 최초 시도는 조회 실패였다. 잠금 파일은 루트 제외 173개 항목이다. 제품 입력 의존성은 React·React DOM·Monaco이며 Vite·Tailwind·TypeScript·Vitest·Playwright는 빌드·테스트에 사용한다. [npm 감사](https://docs.npmjs.com/auditing-package-dependencies-for-security-vulnerabilities/) |
| 공개 공지 대조 | Vite 8.3.8은 대조한 개발 서버 공지의 8.3.7 수정 버전 이후다. 브라우저 React 앱에는 React Server Components용 별도 서버 의존성이 없다. [Vite 공지](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7) · [React 공지](https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components) |
| NuGet | nuget.org 전용 직접·전이 패키지 조회의 반환 공지는 0건이다. 제품의 외부 직접 패키지는 ScriptDom 170.128.0이며 테스트 도구는 제품 런타임과 구분했다. [NuGet 감사](https://learn.microsoft.com/en-us/nuget/concepts/auditing-packages) |
| 런타임·SDK | 10.0.16에는 JSON 관련 CVE-2026-136570·CVE-2026-128145와 Windows 소켓 CVE-2026-133293 등의 수정이 있다. SDK 10.0.405에는 NuGet 수정 CVE-2026-136567이 포함된다. 참조한 공지의 영향 범위를 버전으로 대조했다. 13-B-13은 패치된 환경을 사용하고 13-B-14는 self-contained 산출물에 실제 포함된 .NET·ASP.NET Core 버전을 확인해야 한다. [Microsoft 릴리스](https://github.com/dotnet/core/blob/main/release-notes/10.0/10.0.16/10.0.16.md) |

잠금 파일은 유지했다. 추적 파일의 키·토큰·덤프 패턴, 빌드 정적 확장자 및 프로필 제외 규칙을 조사했다. 이력 전체 내용의 비밀정보 전수 스캔은 미검증이다. 원시 로그·자료 및 검증 런타임은 로컬 `.phase2-tools`에 보관했다.

## 정확성, 사용성 및 자원 회귀

SQL001~011, PLAN001~006부터 스키마·NULL·Collation, 인덱스 Key·INCLUDE·컬럼 식별자, 프로시저 객체 수명, Worker·정밀도, UTF-16 위치, 종합 상태, V1/V2까지 기존 테스트를 유지했다. 정상 초안과 기존 생성 차단, 파일·스키마 교체, Monaco 키보드 이동, 검토 포커스, 보고서 재시도 및 360px 업무 경로를 다시 실행했다. [정확성 및 상태의 단계별 증거](final-quality-validation-plan.md#단계별-검증-계획)

HTTP 계측은 같은 .NET 10.0.16에서 기준·수정 Release를 warm-up 2회, 측정 7회로 비교했다. 기존 47개 모두 상태·응답 크기·SHA-256이 일치했다. 이 가운데 46개는 정상 입력이고 한 개는 기존 Rewrite JSON 거부다. 신규 JSON 거부 정책과 캐시 헤더 변경은 독립 테스트로 평가했다.

| API 왕복 | 기준 p50 | 수정 p50 |
| --- | ---: | ---: |
| 짧은 SQL 분석 | 0.58ms | 0.57ms |
| 500 RelOp Showplan | 37.77ms | 44.49ms |
| 10 MiB 근처 XML | 71.30ms | 76.56ms |
| 2,000객체 스키마 평가 | 37.11ms | 41.33ms |
| 2,000객체 개선 SQL | 47.02ms | 33.76ms |
| 2,000객체 인덱스 초안 | 32.44ms | 35.69ms |

500 RelOp의 사전 계측은 35.94→35.20ms, 500개 인덱스 근거는 사전 29.59→26.80ms와 최종 26.02→38.12ms였다. 반복 간 방향이 달라 증가 원인은 확인하지 못했다. Chrome UI 또한 warm-up 2회, 측정 7회를 사용했다.

| UI 대표 표시 시간 | 기준 p50 | 수정 p50 |
| --- | ---: | ---: |
| 종합 화면 열기 | 74.21ms | 64.79ms |
| 종합 목록 상세 열기 | 45.21ms | 47.32ms |
| 보고서 미리보기 열기 | 74.66ms | 59.94ms |

UI 응답 차이는 이 실행 환경에서 측정한 값이다. Monaco 초기 준비, 대형 스키마 교체, 500노드 그래프 최초 표시·반복 열기 및 Vite 대형 청크 경고는 별도 백로그 항목이다. [기존 성능 관측](ui-ux-final-validation.md#성능-및-메모리-회귀)

13-B-10의 문장·인덱스·종합 인덱스 교체 최소 재현 3건을 다시 실행했다. 이전 자료의 참조 판정, 서버 로그 합성 표식 부재와 테스트 포트 해제를 확인했다. 다운로드 URL의 정상·실패 해제는 신규 단위 테스트로 확인했다. 로컬 API의 5회 자연 혼합 측정에서 첫 주기부터 마지막 주기까지 작업 집합은 179.5→215.1 MiB, 최근 GC 힙은 65.6→42.1 MiB였다. 테스트가 정한 2 GiB 작업 집합 제한 미만이었고 종료 뒤 포트를 반납했다. 짧은 표본으로 장시간 누수 부재를 판정할 수 없다. [Monaco 모델·Worker 및 이전 장시간 측정](memory-stability-final-validation.md)

## 전체 테스트

| 분류 | 기준 고유 | 신규 고유 | 현재 고유 |
| --- | ---: | ---: | ---: |
| xUnit | 1,154 | 5 | 1,159 |
| Vitest | 294 | 2 | 296 |
| Chrome | 83 | 1 | 84 |
| Windows 호스트 | 4 | 1 | 5 |
| 전체 | 1,535 | 9 | 1,544 |

독립 경계 19회, HTTP 동등성 및 성능·메모리 계측은 위 러너별 고유 테스트 수에 합산하지 않는다. TypeScript, Vite, .NET Release 및 Windows 제품 분기 publish를 실행했다.

최종 소스에서 xUnit 1,159개, Vitest 296개, Chrome 84개, Windows 호스트 5개가 모두 통과했다. Chrome 기본 실행의 선택 공개 계획 2개는 로컬 공개 파일 경로를 지정해 별도로 실행했다. 중간 Windows 실행은 제품 분기 빌드 플래그를 빠뜨려 실패했으며, 올바른 분기로 다시 publish하여 재검증했다. 표준 Release 빌드는 경고·오류 0개였다. Vite 대형 청크와 VSTest 임시 산출물 경고는 관측했다.

## 최종 판단

지정한 Windows 로컬 호스트와 자료에서 정상 로컬 접근, 정책 거부, 생성 차단, 입력 한도 및 오류 후 복구를 확인했다. 검증 범위에서 해결되지 않은 P0·P1 제품 보안 결함, 외부 원문 요청, 생성 차단 우회를 발견하지 못했다. 13-B-13은 패치된 환경에서 진행할 수 있다.

실제 출시 ZIP, 미검토 패키지·브라우저 조합, 전수 퍼징, 개별 공지의 공격 재현, 브라우저 프로필 및 OS 클립보드 기록·디스크 삭제는 미검증이다. 제품의 신뢰 경계는 Windows 사용자 세션과 루프백이다. 로컬 프로세스·브라우저 확장·관리자 접근, Markdown 뷰어와 내려받은 파일의 이후 처리는 별도 통제를 받는다.

## 13-B-13과 13-B-14 인계

패치된 SDK·Node 및 Chrome을 준비한다. 아래 `$exe`는 해당 검증 단계의 Windows 제품 EXE 절대 경로, `$dist`는 같은 EXE의 작업 자산 폴더, `$output`은 새 로컬 기록 경로다. 공개 계획 환경변수를 지정한 뒤 선택 테스트도 실행한다. [공개 계획과 인코딩 사본 절차](../phase6/real-showplan-validation-report.md)

```powershell
dotnet build backend/SqlTuningLab.sln -c Release
dotnet test backend/SqlTuningLab.sln -c Release --no-build
Push-Location frontend
npm.cmd run build
npm.cmd run test
$env:SQL_TUNING_E2E_WINDOWS_EXE = $exe
npm.cmd run test:e2e
npm.cmd run test:windows-package
node e2e/verify-input-boundaries.mjs $dist $output
Pop-Location
git diff --check
```

- 원시 증거는 `.phase2-tools/phase13b12-*`의 Windows·Chrome 로그, `phase13b12-boundaries-verified.json`, `phase13b12-http-final.json`, `phase13b12-ui-{before,after}.json`, `phase13b12-api-resource.json`, 세 `*-retention.json`과 npm·NuGet 결과를 사용한다. 측정 스크립트는 `frontend/e2e/measure-backend-performance.mjs`, `measure-frontend-performance.mjs`, `measure-backend-memory.mjs` 및 `audit-workspace.mjs`의 기존 제한 설정을 따른다.
- 신규 집중 회귀는 `SecurityInputContractTests.cs`, `downloadBlob.test.ts`, Chrome 84, Windows 05와 독립 입력 경계 러너다. 이전 Golden과 SSMS, 저장·복원, 생성 차단 및 참조 3건은 전체 검증에 포함한다. [이전 회귀 순서와 남은 성능 범위](final-quality-validation-plan.md)
- 13-B-14에서는 공식 최신 지원 보안 런타임을 내장한 self-contained EXE와 ZIP을 새로 생성한다. 포함된 .NET·ASP.NET Core 실제 버전, 잠긴 파일 없이 동일한 빌드 절차, 정적 파일 목록과 개발 도구 제외, 한글·공백 경로, 두 인스턴스와 포트 해제, 실제 EXE의 Host·Origin·캐시 및 정상 실행을 대조한다. [Windows 배포 절차](../phase8/windows-packaging-design.md)
