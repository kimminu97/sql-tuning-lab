# Phase 8-A Windows 로컬 실행 패키지

## 배포 형식

Windows x64 Release 폴더로 `net10.0` ASP.NET Core 앱을 게시한다. `--self-contained true`가 .NET과 ASP.NET Core 런타임을 포함한다. 폴더 게시로 정적 파일을 별도로 유지하며, ScriptDom과 XML 분석에 사용하는 기존 동작을 보존하도록 단일 파일·트리밍·Native AOT를 비활성화했다. 배포 EXE는 원래 .NET apphost의 파일명을 바꿔 생성한다. 관리 DLL과 런타임 설정 이름은 그대로 둔다. [Microsoft .NET 게시 방식](https://learn.microsoft.com/en-us/dotnet/core/deploying/)

```text
release/<빌드 ID>/
├── SQL-Tuning-Lab-win-x64.zip       # -Zip을 지정한 경우
└── SQL-Tuning-Lab-win-x64/
    ├── SQL Tuning Lab.exe
    ├── SqlTuningLab.Api.dll, SqlTuningLab.Core.dll, ScriptDom 및 런타임
    ├── wwwroot/index.html, wwwroot/assets/
    └── licenses/
```

## 시작과 종료

`WindowsLocalPackage=true`로 게시한 API만 배포 호스트 진입점을 사용한다. 위임받은 네 API는 개발 호스트와 공유한다. 배포 호스트는 EXE 기준 경로에서 HTML·JS·CSS를 확인하고 `IPAddress.Loopback`과 포트 `0`을 Kestrel에 지정한다. `ListenLocalhost(0)`의 제한을 피하고, 실제 포트는 `StartAsync` 후 `IServerAddressesFeature`에서 읽는다. 기존 포트 사용자는 그대로 두며, 중복 실행마다 OS가 별도 포트를 할당한다. [Kestrel 동적 포트 바인딩](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel/endpoints?view=aspnetcore-10.0#use-dynamic-port-binding)

ASP.NET Core 호스트 구성은 `CreateEmptyBuilder`에서 필요한 기능만 활성화한다. `appsettings*.json`, ASP.NET Core 호스트 환경변수, 일반 `--urls` 옵션은 배포 바인딩에 사용하지 않는다. React의 상대 `/api/*` 요청은 실제 화면을 제공한 동일 Origin에 도착한다. `/`는 `index.html`을 제공하고 `/assets`는 해당 물리 디렉터리만 노출한다. 화면이 하나인 현재 앱에서는 SPA catch-all 없이 새로고침을 지원한다. 찾을 수 없는 API·리소스는 404이고, 존재하는 API의 미지원 메서드는 405다. [기본 설정 없는 WebApplication 빌더](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.webapplication.createemptybuilder?view=aspnetcore-10.0)

시작 성공과 주소 확인 뒤 콘솔에 접속 주소를 출력하고 Windows Shell로 기본 브라우저에 전달한다. `--no-browser`는 자동화나 수동 주소 열기에 쓴다. Shell 호출이 실패하면 콘솔에 주소를 다시 표시하고 서버를 유지한다. 브라우저와 탭은 독립적으로 열려 있다. Ctrl+C는 .NET 콘솔 수명주기로 Kestrel의 종료를 요청한다. 콘솔을 닫으면 같은 프로세스의 서버도 종료되며, 강제 종료 시 요청 마무리는 보장되지 않는다. 시작 실패는 종료 코드 1과 입력 내용이 제외된 메시지를 표시한다. 위치를 바꿔 실행해도 배포 디렉터리 기준으로 정적 파일을 찾는다. 프로젝트 JSON과 보고서는 브라우저가 사용자 다운로드 위치에 저장한다. [Windows Shell 실행 방식](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.processstartinfo.useshellexecute?view=net-10.0)

## 요청 경계

- 모든 요청은 `127.0.0.1:<해당 소켓의 실제 포트>`와 정확히 일치하는 `Host`를 요구한다. 다른 이름이나 포트는 400이므로 로컬 주소를 가리키는 외부 도메인으로 접근할 수 없다.
- `/api`에서 `Origin`이 있으면 현재 HTTP Origin과 정확히 일치해야 한다. `Sec-Fetch-Site`가 있으면 `same-origin`이어야 한다. 다른 Origin, 불일치하는 브라우저 메타데이터, `OPTIONS`는 403이고 CORS 허용 헤더는 붙지 않는다. 헤더를 생략한 로컬 HTTP 도구는 올바른 Host로 API를 호출할 수 있다. 이 검사는 로컬 프로세스를 인증하는 수단으로 사용하지 않는다.
- SQL·파일 크기 제한과 XML의 DTD·외부 엔터티 방어, JSON 파일 검증은 기존 구현을 사용한다. 배포 호스트는 요청 본문이나 환경설정 값을 로그로 남기지 않는다. 응답에는 `nosniff`와 프레임 삽입 거부를 적용한다.
- 개발 호스트는 기존 환경 설정과 개발 CORS를 사용하고 Vite proxy를 유지한다.

## 빌드와 파일 점검

루트에서 `.\scripts\build-windows.ps1 -Zip`을 실행한다. 개발 PC의 .NET 10 SDK와 Node/npm, 첫 복원에 필요한 패키지 소스를 사용한다. 출력은 실행마다 별도 디렉터리를 쓰며 Git에서 제외된다. 스크립트는 잠긴 npm 의존성 복원, TypeScript 검사와 Vite 프로덕션 빌드, SDK Release 게시, 필수 실행 파일과 로컬 JS/CSS 참조 대조, 재배포 라이선스 복사, 선택적 ZIP 생성을 수행한다. 실행 중 필요한 .NET 및 ASP.NET Core 고지, ScriptDom의 MIT 문서, 프런트엔드 번들 고지를 `licenses/`에 넣는다. PDB, 소스·소스맵, 테스트와 Fixture, 로그, 로컬 설정과 인증정보를 배포 대상에서 제외한다. [ScriptDom 라이선스 원문](https://github.com/microsoft/SqlScriptDOM/blob/main/LICENSE)

코드 서명이 없는 배포본에는 Defender 또는 SmartScreen 경고가 표시될 수 있다. 받는 조직의 검토 절차를 따른다. 코드 서명 및 설치 마법사는 후속 범위다.

## 실제 검증 및 성능

### Windows 실행 및 보안 검증

- Windows 빌드 26200 x64, AMD Ryzen 5 5600, .NET SDK 10.0.404, 포함 런타임 10.0.15, Chrome 157.0.8103.79에서 검증했다. 최종 게시의 Node는 20.20.2, npm은 11.6.2였다. Git 기준선 `f443a49`는 Phase 7-C 파일 10개와 기존 테스트 397개의 재검증으로 확보했다.
- 배포 ZIP을 `.phase2-tools/Phase 8-A 배포 확인/`에 풀었다. 게시 폴더와 압축을 푼 폴더의 452개 파일 SHA-256을 각각 대조했다. `C:\Windows`를 작업 디렉터리로 지정해 EXE를 실행했고 실제 로드된 `coreclr.dll`은 압축을 푼 폴더에서 확인했다.
- 기본 브라우저 호출을 활성화하고 실행한 EXE는 `127.0.0.1:63255`를 안내했다. Windows 소켓 목록에서 별도 Chrome 프로세스가 해당 주소에 연결한 것을 확인했다. 데스크톱 Chrome 화면 직접 조회에는 도구 권한 제한이 있었으며 화면 렌더링과 사용자 흐름은 동일 배포본의 자동 Chrome 테스트로 검증했다.
- 전용 테스트 콘솔에서 Ctrl+C를 전달해 종료 코드와 포트 해제를 대조했다. 별도 인스턴스를 띄워 서로 다른 포트에서 각각 HTTP 200을 반환하고, 한 인스턴스가 종료된 뒤 다른 인스턴스가 계속 응답함을 확인했다. 이미 점유한 포트와 외부 바인딩 환경 설정을 넣었을 때도 실제 소켓은 단일 `127.0.0.1` 리스너였다.
- 부적절한 Host 400, Origin·요청 메타데이터·preflight 403, 로컬 클라이언트와 동일 Origin POST 성공을 확인했다. 별도 로컬 Origin에서 Chrome이 보낸 요청도 403이었다. HTML·CSS·JS와 새로고침을 확인했고, 알 수 없는 API·리소스·내부 파일은 404, 기존 API의 GET은 405였다. `wwwroot`를 뺀 사본은 포트를 열기 전에 실패 코드와 안내를 출력했다.
- 패키지 확장자와 정적 폴더 목록을 대조하고, 자격증명·접속 문자열 패턴과 합성 SQL/XML 표식을 검색했다. 발견된 비밀번호 프로퍼티 대입은 Monaco의 일반 입력 컴포넌트 코드였다. 배포 E2E에서 SQL/XML 표식의 런타임 로그 유입과 앱의 외부 요청은 없었다. 10 MiB 초과 업로드와 DTD·외부 엔터티 거부를 다시 확인했다.

| 검사 | 결과 |
| --- | --- |
| Debug 솔루션 빌드 및 xUnit | 빌드 성공, 263개 통과 |
| TypeScript·Vite 빌드 및 Vitest | 빌드 성공, 121개 통과. 기존 Vite 번들 크기 경고가 있었다. |
| Chrome 개발 구성 E2E | 별도 .NET API·Vite 검증 13개 통과 |
| Chrome Windows 배포 E2E | ZIP에서 실행한 단일 EXE로 같은 13개 통과 |
| Windows 배포 전용 HTTP·호스트 검사 | 4개 통과 |
| 패키징 및 무결성 | Release win-x64 Self-contained 및 ZIP 생성·압축 해제 성공 |

### 같은 PC의 개발·배포 실행 비교

개발 측은 Debug API와 Vite 프로덕션 미리보기이며 Vite HMR은 측정 범위 밖이다. 처음 세 항목은 Chrome 컨텍스트와 서버를 매 실행 새로 열어 3회 중앙값을 구했다. 서버 준비는 프로세스 시작 요청부터 바인딩 출력 수신까지, 편집기 표시는 첫 탐색부터 Monaco 입력 활성화까지다. 메모리는 합성 SQL 단건 분석 직후 Windows 작업 집합으로, 양쪽 모두 API 프로세스만 포함한다. SQL 클릭과 500노드 지표는 각 E2E에서 한 번 예열한 뒤 세 번 재측정했다. JSON 저장·복원은 모드별 E2E에서 한 번 측정했으며 다운로드·파일 선택 자동화가 포함된다.

| 지표 | 개발 | Windows 배포 |
| --- | ---: | ---: |
| 서버 준비 (ms) | 289.4 | 217.3 |
| 첫 Monaco 편집기 표시 (ms) | 438.6 | 511.3 |
| API 프로세스 작업 집합 (MiB) | 60.7 | 57.0 |
| SQL 클릭부터 응답 본문 (ms) | 46.060 | 46.978 |
| 500노드 대응 요약 표시 (ms) | 32.7 | 35.2 |
| 500노드 대응 후보 계산 (ms) | 0.831 | 0.872 |
| 양쪽 500노드 그래프 열기 (ms) | 139.7 | 141.2 |
| 프로젝트 JSON 다운로드·파일 읽기 (ms) | 112.1 | 124.8 |
| 새 세션 JSON 파일 선택·복원 (ms) | 224.4 | 204.7 |

게시 폴더는 122,296,745바이트(116.63 MiB), ZIP은 53,611,236바이트(51.13 MiB)다. ZIP SHA-256은 `30F9EADB5DE156446D3BE1A88D921046610D2B33B37EB5F2BBED46E33161AEAA`다. 위 타이밍에는 브라우저·OS 캐시와 해당 장비의 부하가 영향을 준다. 브라우저 프로세스 첫 기동, 전체 브라우저 작업 집합, 장시간 메모리는 별도 측정이 필요하다.

## 제한사항과 Phase 8-B 인계

현재 x64 Windows에서 압축 해제 후 실행 가능한 수동 배포본이다. 개발 머신의 시스템 .NET에는 10.0 공유 런타임이 없었고, 프로세스가 포함된 런타임을 로드했다. 깨끗한 별도 Windows PC, 다른 기본 브라우저, 쓰기 제한 설치 위치는 미검증이다. 코드 서명 상태는 `NotSigned`로 확인했다. 기본 브라우저 호출 실패와 OS가 포트 0 할당 자체를 거부하는 상황은 강제로 재현하지 않았다.

Phase 8-B에서는 개발 도구가 없는 별도 Windows x64 PC에서 일반 사용자 권한으로 ZIP 실행과 종료를 재현하고, 조직 배포용 서명과 SmartScreen 동작을 검토한다. 릴리스마다 동일 패키징 명령, ZIP 해시, 배포본 E2E 결과를 보관하고 포함 런타임의 보안 업데이트 여부를 확인한다.
