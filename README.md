# SQL Tuning Lab

Windows에서 실행하는 T-SQL 정적 분석 도구입니다. Monaco Editor에 SQL을 입력하고 **SQL 분석**을 누르면 ScriptDom이 파싱합니다. 결과 카드에서 진단을 선택하면 해당 SQL 구간이 편집기에서 선택됩니다.

## Windows 배포판 사용

1. `SQL-Tuning-Lab-win-x64.zip` 전체를 원하는 폴더에 압축 해제합니다.
2. 폴더의 **SQL Tuning Lab.exe**를 실행합니다. 서버가 준비되면 Windows 기본 브라우저가 열립니다. 브라우저가 자동으로 열리지 않으면 콘솔의 `http://127.0.0.1:포트/` 주소를 사용합니다. 주소는 실행할 때마다 달라질 수 있습니다.
3. 작업을 마치면 아래 [프로젝트 저장 절차](#로컬-프로젝트-저장과-불러오기)로 JSON을 내려받은 뒤 콘솔에서 **Ctrl+C**를 누릅니다. 다음 실행에서 **프로젝트 불러오기**로 저장 파일을 엽니다. 브라우저 탭을 닫은 뒤에도 콘솔에서 서버를 종료할 수 있습니다.

Windows x64 패키지에 .NET 런타임과 프런트엔드가 포함됩니다. 압축을 푼 상태에서 `wwwroot`와 런타임 파일을 EXE 옆에 두세요. 실행 창에 화면 파일 누락이 표시되면 ZIP 전체를 새 폴더에 다시 압축 해제합니다. EXE는 코드 서명되지 않았으며 Defender 또는 SmartScreen에서 경고가 표시될 수 있습니다. 배포 출처와 조직 보안 정책을 확인하세요. [패키지 구조와 Windows 검증](docs/phase8/windows-packaging-design.md)

### Windows 패키지 빌드

최신 보안 패치가 포함된 .NET 10 SDK와 Node.js/npm을 준비한 뒤 프로젝트 루트의 PowerShell에서 실행합니다. 패키지를 배포하기 전에 EXE에 포함된 .NET·ASP.NET Core 런타임 버전을 확인합니다. [런타임 확인과 보안 검증](docs/phase13/security-final-validation.md#의존성과-배포-자료)

```powershell
.\scripts\build-windows.ps1 -Zip
```

스크립트는 `release/<빌드 ID>/`에 `SQL-Tuning-Lab-win-x64` 폴더와 같은 이름의 ZIP을 만듭니다. 폴더만 만들려면 `-Zip`을 생략합니다. 새 실행마다 고유한 빌드 디렉터리를 사용하고 완료된 패키지 경로를 출력합니다.

`npm ci`가 파일 잠금으로 실패하면 실행 중인 개발 서버나 테스트를 해당 콘솔에서 종료하고 빌드를 다시 실행합니다. EXE가 접속 주소를 출력한 상태에서 브라우저를 열지 못하면 주소를 복사해 사용할 수 있습니다.

## 개발 환경에서 실행

.NET 10 LTS SDK와 npm을 포함한 Node.js 24가 필요합니다. [Microsoft .NET SDK 다운로드](https://dotnet.microsoft.com/en-us/download/dotnet/10.0) · [Node.js 다운로드](https://nodejs.org/en/download)

프로젝트 루트에서 백엔드를 실행합니다.

```powershell
$env:ASPNETCORE_ENVIRONMENT = 'Development'
dotnet run --project .\backend\SqlTuningLab.Api -- --urls http://127.0.0.1:5090
```

두 번째 PowerShell에서 프런트엔드를 실행합니다.

```powershell
Set-Location .\frontend
npm.cmd ci
npm.cmd run dev
```

브라우저에서 [SQL Tuning Lab 열기](http://127.0.0.1:5173). Vite는 로컬 API 요청을 포트 5090으로 전달합니다.

## SQL만 분석하기

1. **SQL 편집기**에 T-SQL을 붙여넣고 **SQL 분석**을 누릅니다. 처음 열면 편집기에 합성 예제가 들어 있습니다.
2. **SQL 결과**에서 진단 제목을 선택하면 해당 원문 범위로 이동합니다. 키보드로 편집기 밖으로 이동하려면 **Ctrl+M**을 누른 뒤 **Tab**을 누릅니다. **Ctrl+M**을 다시 누르면 편집기 안에서 Tab을 입력할 수 있습니다.
3. 실행계획, 스키마, SSMS 실측값은 필요한 경우 추가합니다. 화면 상단의 작업 영역 링크로 이동할 수 있습니다. 개선 SQL은 검토용 초안이며 결과 동등성과 성능은 SSMS에서 별도로 확인합니다.

## 실행계획 파일 열기

1. SQL 편집기 아래 **실행계획 파일 분석**에서 최대 10 MiB의 `.sqlplan` 파일을 선택합니다. 연습하려면 [여러 계획을 담은 합성 파일](backend/SqlTuningLab.Tests/Fixtures/Showplan/tree-2022.sqlplan)을 엽니다.
2. **문장 선택**에서 첫 문장을 고른 뒤 **QueryPlan 선택**에서 PopulateQuery와 FetchQuery를 전환합니다. 두 계획의 루트는 각각 NodeId 0이며 소속 계획으로 구분됩니다.
3. **목록 보기**에서 연산자와 카운터를 표로 확인합니다. **계층 보기**에서는 하위 연산자를 펼치고 원하는 노드를 선택해 상세를 확인합니다. Tab으로 이동하며 Enter 또는 Space로 선택하거나 펼칠 수 있습니다.
4. **그래프 보기**에서는 노드를 클릭하거나 방향키와 Enter로 선택합니다. 빈 공간을 끌거나 Shift+방향키로 화면을 이동합니다. **화면 맞춤**으로 전체를 보고 **선택 노드 확대**로 노드의 이름과 행 수를 읽을 수 있습니다.
5. [런타임 카운터 합성 파일](backend/SqlTuningLab.Tests/Fixtures/Showplan/runtime-2022.sqlplan)의 첫 문장에서 **행 수 차이 검토**를 펼칩니다. 두 번째 문장에는 병렬 Index Seek와 Key Lookup이 있습니다. [런타임 정보가 없는 합성 파일](backend/SqlTuningLab.Tests/Fixtures/Showplan/estimated-2012.sqlplan)에서는 **미기록** 표시를 확인할 수 있습니다.

그래프는 QueryPlan당 최대 500개 연산자를 표시합니다. 이보다 큰 계획은 목록이나 계층 보기에서 탐색할 수 있습니다. 파일 바이트는 로컬 API가 메모리에서 분석합니다. [그래프 탐색과 측정 결과](docs/phase5/execution-plan-graph-design.md) · [계층 구조와 카운터 해석](docs/phase5/execution-plan-tree-design.md) · [입력 및 보안](docs/phase4/execution-plan-design.md)

### PLAN001~003 확인하기

`.sqlplan`을 열고 **계획 진단**에서 XML에 기록된 경고, 표현식, 비교 가능한 런타임 통계를 확인합니다. 카드를 선택하면 해당 문장으로 이동합니다. RelOp가 있는 진단은 QueryPlan과 노드를 선택해 그래프에 강조하고, 500개를 초과하면 목록에서 해당 연산자를 엽니다. [세 규칙을 포함한 합성 계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/diagnostics-2022.sqlplan)

- **PLAN001**은 `PlanAffectingConvert` 경고와 구조화된 암시적 변환 표현식을 별도 근거로 표시합니다.
- **PLAN002**는 기록된 Spill 경고와 세부 카운터를 표시합니다. 누락은 미기록으로 표시하고 값 0은 그대로 보여 줍니다.
- **PLAN003**은 비교 가능한 실제 평균 행 수가 추정의 10배 이상 또는 0.1배 이하인 연산자를 표시합니다. 비교에 필요한 카운터가 부족한 경우에는 보류 이유를 확인할 수 있습니다.

전후 비교와 보고서에서 선택한 문장의 기록 건수 변화를 확인할 수 있습니다. SSMS 실측값은 수집 범위와 단위를 함께 검토하세요. 기록된 근거의 성능 영향은 미측정입니다. [PLAN001~003 지원 범위와 검증 절차](docs/phase9/showplan-diagnostics-design.md)

### PLAN004~006 확인하기

`.sqlplan`을 올린 뒤 **계획 진단 규칙**에서 확인할 항목을 고르고 **근거 및 검토 절차**를 펼칩니다. 카드를 선택하면 해당 문장·QueryPlan 또는 Lookup 연산자로 이동합니다.

- **PLAN004**는 요청·부여·최대 사용 KB, 부여 대기, 피드백과 XML 경고를 표시합니다. 실행 완료 근거가 충분할 때 비율을 계산합니다.
- **PLAN005**는 Key Lookup과 RID Lookup의 기록된 실행 횟수, 반환 행과 읽기량을 보여 줍니다. 병렬·누락 카운터의 평균은 보류합니다. 전후 런타임 차이를 검토하려면 같은 Lookup 유형을 선택해 대응을 직접 확인하세요.
- **PLAN006**은 사용 통계, 샘플링·변경 카운터·갱신 시각과 XML 경고를 표시합니다. 샘플링과 변경 기록만으로 현재 DB의 통계 품질을 확정할 수 없습니다.

전후 비교와 SSMS 통합 분석에는 범위별 기록이 표시됩니다. RelOp의 읽기와 SSMS 테이블 읽기는 각각의 범위에서 검토하세요. 보고서와 프로젝트는 원본과 개체명을 제외한 요약을 제공합니다. [세부 규칙, 보류 기준과 공개 Showplan 검증](docs/phase10/memory-lookup-statistics-diagnostics-design.md)

### 병목 후보와 지표별 검토 순위

1. `.sqlplan`을 열고 문장과 QueryPlan을 고른 뒤 **병목 후보 분석**을 펼칩니다.
2. **검토 지표**에서 읽기, CPU, 경과시간, 실행 횟수, 행 수 차이 또는 추정 비용을 고릅니다. 비교 가능 건수와 보류 이유를 함께 확인합니다.
3. 후보의 **후보 근거 보기**에서 PLAN 진단, 작업자 기록과 검증 절차를 확인합니다. **연산자 상세로 이동**은 그래프 또는 목록의 해당 노드에 포커스를 연결합니다.
4. 전후 파일을 올린 뒤 **전후 병목 후보 검토**를 엽니다. 대응을 사용자 확인한 연산자의 비교 가능한 수치 변화와 계획별 순위를 확인할 수 있습니다. **실행계획 · SSMS 통합 분석**에는 별도 실측 기록이 표시됩니다.

명시적 PLAN 경고와 지표 순위는 검토 순서를 제시합니다. 실제 영향은 동일한 조건의 반복 측정과 실행 결과 검증으로 확인하세요. 비교 범위와 시간 의미가 확인되지 않은 기록은 순위가 보류됩니다. [지표·보류 정책과 검증](docs/phase10/bottleneck-analysis-design.md) · [합성 예제](backend/SqlTuningLab.Tests/Fixtures/Showplan/bottleneck-2022.sqlplan)

### 인덱스 설계 분석

1. `.sqlplan`을 열고 **인덱스 설계 분석**을 펼칩니다. 대상·제안 유형 또는 Impact 정렬을 선택하고 원본 제안과 동일 구성·유사 관계를 확인합니다.
2. **제안 상세 보기**에서 원본 컬럼 순서, XML 그룹 Impact, 관련 접근을 확인합니다. 병목 후보의 **인덱스 검토로 이동**은 같은 QueryPlan의 연산자 근거를 엽니다.
3. **검토용 SQL 생성**은 유효한 제안 한 건의 `CREATE NONCLUSTERED INDEX` 초안을 로컬에서 ScriptDom으로 확인합니다. **검토용 SQL 복사**는 클립보드로만 보냅니다. 대상 DB, 기존 인덱스, 컬럼 자료형과 Key 바이트 제한, 이름 충돌, 권한, 쓰기 비용을 함께 확인하세요.
4. 전후 계획을 올리면 **전후 인덱스 설계 분석**과 **실행계획 · SSMS 통합 분석**에서 선택 계획의 제안과 접근 기록을 확인할 수 있습니다.

Impact는 XML 그룹의 컴파일 추정치입니다. 초안의 Key 순서는 Equality 다음 Inequality이며, 역할 안에서는 XML 순서를 따릅니다. 실제 인덱스 적합성과 성능 효과는 별도 검증이 필요합니다. [설계 및 검증 정책](docs/phase11/index-candidate-analysis-design.md) · [합성 예제](backend/SqlTuningLab.Tests/Fixtures/Showplan/index-candidates-2022.sqlplan)

## 종합 튜닝 분석

1. **SQL 분석**, **실행계획 파일 분석**, **오프라인 스키마**에서 확인할 자료를 입력합니다. 실제 IO/TIME을 비교할 때는 **실측 성능 분석**에 SSMS 메시지를 회차별로 입력하고 비교 범위를 확인합니다.
2. 상단의 **종합 검토**로 이동해 **종합 튜닝 분석**을 펼칩니다. 검토 그룹·유형·생성 상태로 목록을 좁힐 수 있습니다. 문장·QueryPlan·지표로 좁힐 때는 **상세 필터**를 엽니다. 상세 필터를 접어도 적용된 개수가 표시됩니다.
3. 검토 항목을 선택하면 상세로 이동합니다. 원문 위치, 계획 연산자, 스키마, 인덱스 근거와 **개선 행동과 검증 계획**을 확인하세요. **검토 목록으로 돌아가기**는 선택했던 항목으로 돌아갑니다.
4. 데이터와 파라미터를 맞춘 뒤 결과 동등성, 실행계획과 STATISTICS IO/TIME을 SSMS에서 따로 확인합니다. 검토 진행은 사용자 기록으로 남기고 CPU·경과시간·읽기 변화는 각각 확인합니다.
5. **튜닝 보고서**에서 Markdown·HTML로 내려받거나 프로젝트 JSON으로 안전한 집계를 저장합니다. 복원 후 현재 분석에 쓰려면 원본 자료를 다시 입력해야 합니다.

[종합 분석 설계와 검증 범위](docs/phase13/integrated-tuning-analysis-design.md)

## 오프라인 스키마로 후보 검토

1. SSMS에서 테이블 **스크립트 생성**을 열고 테이블과 기존 인덱스의 CREATE 정의를 내보냅니다. **오프라인 스키마**에서 DDL을 붙여넣거나 `.sql` 파일을 적용합니다.
2. SQL Server 2016 이상에서는 **메타데이터 추출 SQL 복사**를 사용해 대상 DB의 카탈로그를 SSMS에서 직접 읽을 수 있습니다. 결과 JSON 전체를 UTF-8 `.sqlschema.json`으로 저장해 업로드합니다. 추출 SQL은 앱에서 실행하지 않으며 실제 SQL Server에서의 실행은 아직 검증하지 않았습니다.
3. **대상 DB**와 **기본 스키마**를 확인합니다. SQL을 분석한 뒤 진단의 **오프라인 스키마 근거**와 **개선 SQL 검토**에서 자료형, NULL 문맥과 전제조건을 확인합니다.
4. 같은 환경의 실행계획을 올린 경우 환경 확인란을 선택합니다. **인덱스 설계 분석**의 제안 상세에서 기존 인덱스, INCLUDE 차이와 선언 Key 바이트를 비교합니다.
5. 프로젝트를 저장하면 스키마의 안전한 집계만 포함됩니다. 프로젝트를 다시 열어 전제조건을 평가할 때는 스키마를 다시 입력합니다.

[오프라인 스키마 지원 범위와 SSMS 준비 절차](docs/phase12/schema-aware-analysis-design.md)

## 개선 SQL 후보 검토

1. SQL을 분석한 뒤 진단 카드의 **개선 SQL 검토**를 펼칩니다. 생성 가능, 메타데이터 확인 필요, 구조 개선 가이드, 생성 보류 상태로 필터링할 수 있습니다.
2. **개선 SQL 생성 및 검증**을 눌러 기존 조건, 변경 범위와 개선안을 확인합니다. 조건식 조각, 검토용 전체 문장, 선택적 파라미터 분기 초안을 서로 구분해 복사할 수 있습니다.
3. 전제조건과 의미 변경 위험을 먼저 확인합니다. 구문·AST 검증 결과와 SQL Server에서의 실제 결과 동등성·성능은 별도입니다. 같은 데이터와 파라미터로 중복·NULL·경계·오류를 비교하고 실제 실행계획 및 SSMS 실측을 검토하세요.

보고서와 로컬 프로젝트에는 후보의 건수와 상태만 기록합니다. 저장한 파일을 복원하면 이전 집계를 확인할 수 있습니다. [지원 패턴, 보류 기준과 검증 설계](docs/phase12/sql-rewrite-candidate-design.md)

## 프로시저 구조 분석

1. 저장 프로시저 또는 일반 T-SQL 스크립트를 편집기에 붙여넣고 **SQL 분석**을 실행합니다.
2. **프로시저 구조 분석**을 펼쳐 전체 입력, Batch 또는 프로시저별 문장과 참조 집계를 봅니다. **문장 트리**와 **객체 및 임시 객체**에서 문장·별칭·생성·쓰기·삭제 위치를 선택하면 Monaco에서 원문을 확인할 수 있습니다.
3. **구조 검토 후보**에서 반복 읽기, 임시 테이블 수정, CTE, 반복문과 커서의 근거 및 추가 확인 방법을 확인합니다. **데이터 흐름**에는 방향별 목록과 관계 그래프가 있습니다. 큰 그래프는 선택한 문장이나 객체로 범위를 좁혀 탐색할 수 있습니다.
4. 실행계획을 올리고 기존 문장 연결을 확인하면 해당 문장의 계획·병목·인덱스 검토를 열 수 있습니다. 보고서와 로컬 프로젝트에는 전체 건수와 유형만 저장됩니다. 프로젝트를 복원한 뒤 그래프를 보려면 원본 SQL을 다시 분석합니다.

표시된 위치와 관계는 정적 근거입니다. 실제 실행 경로, 스캔 횟수, 성능 및 동적 SQL·외부 호출의 내부 동작은 미확인입니다. [설계, 지원 범위 및 검증](docs/phase11/procedure-structure-analysis-design.md)

## SQL 진단과 실행계획 연결

1. 편집기에 `SELECT * FROM dbo.LinkSample`을 입력하고 **SQL 분석**을 누릅니다. [문장 연결용 합성 실행계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/link-2022.sqlplan)을 엽니다.
2. **SQL · 실행계획 문장 연결**과 SQL001 카드에서 **자동 확인된 일치**를 확인합니다. 자동 확인이 어려우면 SQL 문장과 실행계획 문장을 각각 선택하고 **사용자 지정 연결 저장**을 누릅니다.
3. 진단 카드의 **관련 실행계획 열기**를 선택한 뒤 그래프에서 연산자 상세를 확인합니다. **검토 연산자로 지정**을 누르면 해당 연산자가 카드에 표시됩니다.

자동 일치는 원문 텍스트의 대응을 확인합니다. 진단과 연산자의 원인 관계는 별도로 검토해야 합니다. SQL 편집, 재분석 또는 파일 교체 시 이전 연결이 해제됩니다. [문장 식별, 일치 기준과 원문 보호](docs/phase5/sql-plan-link-design.md)

## 튜닝 전후 실행계획 비교

1. **실행계획 비교**에서 **튜닝 전**과 **튜닝 후** 파일을 각각 선택합니다. 연습하려면 [전 합성 계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/comparison-before.sqlplan)과 [후 합성 계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/comparison-after.sqlplan)을 사용합니다.
2. 전후 문장을 선택합니다. 양쪽에서 텍스트가 유일하게 정확히 일치하면 자동 연결합니다. 텍스트가 다르거나 빠져 있으면 후 문장을 직접 선택할 수 있습니다.
3. 각 쪽의 **QueryPlan 선택**과 **그래프 열기**를 사용합니다. **연산자 대응**에서 후보와 근거를 확인하거나 전후 노드를 각각 선택합니다. [전 합성 계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/matching-before.sqlplan)과 [후 합성 계획](backend/SqlTuningLab.Tests/Fixtures/Showplan/matching-after.sqlplan)에서 구조적 후보와 보류 사례를 함께 볼 수 있습니다.
4. **후보 노드 선택**을 누르면 두 그래프에서 해당 노드가 강조됩니다. 아래 표에서 유형, 개체·인덱스, 조건 XML, 추정·실제 기록을 대조합니다. 검토한 관계는 **선택한 두 노드 대응 확인**으로 기록하고 **대응 해제**로 지울 수 있습니다. 파일, 문장 또는 QueryPlan을 바꾸면 확인 관계가 초기화됩니다.

수치 차이는 후 값에서 전 값을 뺀 값입니다. 추정 비용과 실제 기록을 구분하고, 실행 조건이나 카운터 기준을 확인하기 어려운 경우 비교를 보류합니다. 구조적 후보는 대응을 검토할 근거를 제공합니다. [연산자 대응 기준과 SSMS 대조 체크리스트](docs/phase6/operator-matching-design.md) · [문장 및 런타임 비교 기준](docs/phase6/execution-plan-comparison-design.md)

공개 Showplan 10개의 계층과 런타임 카운터를 독립 XML 조회로 대조했습니다. 전후 대응 정확도는 Microsoft 공개 비교 쌍의 수동 확인 범위와 별도 합성 사례에서 측정했습니다. SSMS 직접 대조와 실제 업무의 성능 효과 검증은 남아 있습니다. [실제 Showplan 검증 결과와 재현 절차](docs/phase6/real-showplan-validation-report.md)

## 튜닝 보고서 작성과 내려받기

1. 필요한 SQL 분석 또는 실행계획 분석·비교를 마친 뒤 **튜닝 보고서**에서 사례 제목과 메모를 작성합니다. 선택한 비교 문장과 사용자 확인 대응은 미리보기에도 표시됩니다.
2. **사용자 실측 성능 입력**에 외부에서 기록한 전후 값을 입력하고 **측정 조건 확인**에서 조건을 선택합니다. 해당 자료의 측정값이라면 **현재 분석 자료와 연결 확인**을 누릅니다. SQL이나 파일과 비교 범위를 변경하면 측정값을 그대로 보존하고 연결을 다시 확인하도록 표시합니다.
3. **보고서 미리보기**에서 포함 자료와 메모를 확인하고 확인란을 선택한 뒤 Markdown 또는 HTML을 내려받습니다. HTML은 저장한 파일을 브라우저에서 열어 인쇄할 수 있습니다.

보고서는 도구가 확인한 사실, 검토 제안, 사용자가 입력한 측정값을 구분합니다. SQL과 실행계획 원문은 자동 포함 범위에서 제외됩니다. 작업 중 초안은 새로고침하면 초기화됩니다. [보고서 설계와 검증](docs/phase7/tuning-report-design.md)

## SSMS 실측 성능 분석

1. SSMS에서 측정 대상과 실행 부하, 권한을 확인한 뒤 아래 옵션으로 측정할 SQL을 직접 실행합니다. 전후에서 파라미터, 데이터 범위와 캐시 조건을 확인하고, 회차마다 **메시지** 탭 내용을 따로 복사하거나 텍스트로 저장합니다.

   ```sql
   SET STATISTICS IO ON;
   SET STATISTICS TIME ON;

   -- SSMS에서 사용자가 검증할 SQL 실행

   SET STATISTICS TIME OFF;
   SET STATISTICS IO OFF;
   ```

2. **튜닝 보고서 → 실측 성능 분석**에서 튜닝 전 또는 후 회차를 추가합니다. 영문 메시지를 붙여넣거나 최대 2 MiB의 UTF-8 또는 BOM이 있는 UTF-16LE 텍스트 파일을 열고 **메시지 해석**을 누릅니다.
3. 해당 실행의 TIME과 IO 행을 선택하고 같은 실행 범위임을 확인합니다. 여러 문장이나 프로시저 결과가 섞여 있으면 TIME·IO의 위치를 대조하세요. 회차별로 제외 여부와 이유를 기록할 수 있습니다.
4. 전후 측정 대상의 대응과 **측정 조건 확인**을 검토합니다. 지표별 표본 수, 중앙값, 최솟값·최댓값과 전후 차이를 확인한 뒤 **SSMS 집계를 대표 측정값으로 선택**합니다. 실행계획 파일을 함께 분석했다면 현재 선택한 계획과의 관계를 직접 확인합니다.
5. 보고서를 미리 보고 Markdown 또는 HTML로 내려받습니다. 프로젝트 JSON에는 선택한 집계 수치와 출처가 보존되며, 복원할 때 기존 집계와 새 분석의 관계를 다시 확인합니다. 수동 입력값과 메모도 유지됩니다.

메시지 해석은 브라우저에서 이루어집니다. 원문과 개체명, 문장 설명, 제외 사유는 세션 화면에서만 표시합니다. 도구는 DB에 연결하거나 SQL을 실행하지 않습니다. [지원 출력, 비교 기준과 검증](docs/phase9/ssms-statistics-analysis-design.md)

### 실행계획과 SSMS 실측 함께 검토하기

1. **실행계획 비교**에서 전후 파일과 Statement·QueryPlan을 선택합니다. **실측 성능 분석**에서 전후 회차의 TIME과 IO를 선택해 실행 범위를 확인합니다.
2. **실행계획 · SSMS 통합 분석**을 열고 각 쪽의 **현재 계획·회차 연결**을 누릅니다. 계획 수집 형태, 수집 시각, 세션 메모와 검토 연산자는 선택 사항입니다. 단일 확인 회차와 실제 계획을 같은 실행에서 수집했다면 해당 사용자 확인을 선택할 수 있습니다.
3. SSMS 중앙값과 범위, Showplan 구조·런타임 기록을 확인합니다. 상충하는 변화와 비교 보류 이유는 통합 화면에 표시됩니다. **SSMS 집계를 대표 측정값으로 선택**하면 통합 결과도 보고서에 포함됩니다.
4. 프로젝트를 다시 열면 수치와 요약 스냅샷을 확인할 수 있습니다. 현재 계획·회차 관계는 원본을 다시 열고 확인합니다.

[연결 범위, 관찰 규칙과 검증 결과](docs/phase9/plan-statistics-correlation-design.md)

## 로컬 프로젝트 저장과 불러오기

1. **튜닝 보고서 → 프로젝트 저장**에서 작성 정보와 선택한 분석 요약 범위를 확인하고 **프로젝트 JSON 다운로드**로 .sqltuning.json 파일을 저장합니다.
2. 다시 작업할 때 **프로젝트 불러오기**에서 이 파일을 선택합니다. 현재 작성 중인 사례가 있으면 내용을 검증한 뒤 교체 여부를 확인합니다.
3. 메모와 실측값이 복원되면 SQL을 다시 입력해 분석하고 실행계획을 다시 업로드합니다. 이전 분석 요약은 **저장된 프로젝트 기록**으로 표시됩니다. 새 분석과 실측값의 관계는 **현재 분석 자료와 연결 확인**에서 지정합니다.

파일 크기 한도는 128 KiB이며 SQL·실행계획·SSMS 원문은 저장 대상에서 제외됩니다. 기존 V1을 불러올 수 있고, 사용자 확인 SSMS 집계를 포함한 파일은 V2로 저장합니다. 불러온 사례에서도 Markdown과 HTML을 다시 내려받을 수 있습니다. [프로젝트 V1 포맷](docs/phase7/local-project-design.md) · [SSMS 집계 V2 포맷](docs/phase9/ssms-statistics-analysis-design.md#보고서와-프로젝트-저장)

Windows 앱은 로컬 컴퓨터의 `127.0.0.1`에서 자료를 분석합니다. 프로젝트 JSON과 보고서를 공유하기 전에 직접 작성한 제목·메모·실측 설명을 확인하세요. **복사**로 클립보드에 넣은 SQL은 운영체제의 클립보드 기록과 동기화 설정에 따릅니다. [로컬 보안과 민감정보 보호](docs/phase13/security-final-validation.md)

## Windows에서 검증

```powershell
dotnet build .\backend\SqlTuningLab.sln
dotnet test .\backend\SqlTuningLab.sln
Set-Location .\frontend
npm.cmd run build
npm.cmd run test
```

프런트엔드 빌드는 TypeScript 검사와 Vite 빌드를 수행합니다.

### 자동 Chrome E2E

루트에서 .NET 솔루션을 빌드한 뒤 프런트엔드 프로덕션 빌드와 E2E를 실행합니다. 테스트는 로컬 ASP.NET Core API와 Vite를 임의 포트에서 기동하고 종료합니다.

```powershell
dotnet build .\backend\SqlTuningLab.sln
Set-Location .\frontend
npm.cmd ci
npm.cmd run build
npm.cmd run test:e2e
```

설치된 Chrome의 표준 Windows 경로를 사용합니다. 경로가 다르면 SQL_TUNING_CHROME 환경변수에 실행 파일 경로를 지정합니다. 또는 npx playwright-core install chromium으로 테스트용 Chromium을 준비할 수 있습니다. 빌드 출력이나 SDK 경로가 따로 있으면 SQL_TUNING_E2E_API_DLL과 SQL_TUNING_DOTNET을 지정합니다.

Microsoft 공개 Showplan 검증은 SQL_TUNING_E2E_PUBLIC_PLAN에 보고서에서 지정한 UTF-16 사본 경로를 설정할 때 실행합니다. [E2E 구성, 검증 결과와 공개 계획 재현](docs/phase7/end-to-end-validation-report.md)

배포본 검증은 `SQL_TUNING_E2E_WINDOWS_EXE`에 압축을 푼 EXE의 절대 경로를 지정하고 `frontend`에서 `npm.cmd run test:e2e`와 `npm.cmd run test:windows-package`를 실행합니다. 이 모드에서는 앱의 `--no-browser` 옵션과 테스트 전용 Chrome을 사용합니다. 검증 후 환경변수를 제거하면 기존 개발용 모드로 돌아갑니다.

## 분석 범위와 API

- `POST /api/analyze`에 `{"sql":"SELECT * FROM dbo.Orders;","dialect":"tsql"}` 형식의 JSON을 보냅니다. 빈 입력과 미지원 방언은 400, UTF-16 코드 단위 기준 200,000자 초과는 413을 반환합니다. 문법 오류는 HTTP 200과 `parseSucceeded: false`, 오류 코드와 위치를 반환합니다. 문법 오류가 있는 입력의 발견 목록은 비어 있습니다.
- `includeStructure`와 `includeRewrites`를 각각 true로 요청하면 구조와 개선 후보 상태를 추가합니다. `POST /api/analyze/rewrite`에 같은 원문과 선택한 `pattern`, `sourceStart`, `sourceLength`를 전달하면 검토용 SQL의 구문·AST 검증 결과를 받을 수 있습니다.
- SQL001은 일반, 한정 및 중첩 쿼리의 와일드카드 투영을 찾습니다. `COUNT(*)`, 주석과 문자열, `EXISTS`가 직접 검사하는 쿼리의 와일드카드 투영은 제외합니다.
- SQL002는 WHERE 검색 조건의 컬럼 함수·형변환을, SQL003은 LIKE 상수 패턴의 선행 와일드카드를 찾습니다.
- SQL004는 NOT IN 서브쿼리의 NULL 의미론을, SQL005는 한 WHERE 그룹의 OR 피연산자 3개 이상을, SQL006은 SELECT DISTINCT의 중복 제거를 검토 대상으로 표시합니다. [SQL001~006 탐지 범위와 예외](docs/analysis-rules.md)
- SQL007은 `JOIN ... ON CAST(A.Code AS int) = B.Id`처럼 JOIN 비교의 피연산자에 있는 직접 컬럼 변환을 표시합니다. SQL008은 같은 SELECT 쿼리 블록의 WHERE·JOIN ON에서 구조가 같은 컬럼 변환이 2회 이상 나올 때 첫 위치와 횟수를 표시합니다. [SQL007·SQL008 탐지 범위와 제한](docs/phase9/static-conversion-rules-design.md)
- SQL009는 검색 비교의 컬럼 NULL 처리, SQL010은 컬럼이 포함된 연산식, SQL011은 동일 변수의 NULL 또는 센티널 검사와 컬럼 등호 비교로 구성된 선택적 OR 그룹을 표시합니다. [SQL009~011 탐지 범위와 검증 근거](docs/phase10/search-predicate-rules-design.md)
- 진단 범위는 1부터 시작하는 행과 UTF-16 열로 표현하며 끝 좌표는 범위에서 제외합니다. `O.*`는 한정자를 포함해 선택합니다. 편집하면 기존 결과와 진행 중인 요청이 무효화됩니다.
- ScriptDom `TSql160Parser`는 SQL Server 2022 수준의 구문을 사용하며 인용 식별자 초기값은 켜짐입니다. 해당 문법에 없는 최신 구문과 `GO`를 제외한 SQLCMD 클라이언트 명령은 지원 범위 밖입니다. 문자열 내 동적 SQL과 DB 객체의 유효성은 분석하지 않습니다.
- 분석은 로컬에서 이루어집니다. DB 연결, SQL 실행·자동 적용, 외부 AI 호출, 사용자 SQL 로깅 및 실제 성능 측정 기능은 제공하지 않습니다.

## 개선 후보와 검증 가이드

분석 결과 카드에서 **적용 조건과 검증 체크리스트**를 펼쳐 스키마·NULL·반환 결과 관련 조건을 확인할 수 있습니다. 일부 단순 YEAR 비교와 동일 컬럼 OR 그룹에는 **검증 전 예시**가 표시됩니다. **후보 SQL 복사**는 현재 원문 범위의 후보를 재검증한 뒤 조건식 조각을 클립보드에 복사합니다. Monaco의 원문은 그대로 유지됩니다. 새 후보와 전체 문장 비교는 카드의 **개선 SQL 검토**에서 사용할 수 있습니다. [지원 범위와 검증 방법](docs/phase12/sql-rewrite-candidate-design.md)

SQL007·SQL008을 시험하려면 아래 예제를 편집기에 붙여넣고 **SQL 분석**을 누릅니다. SQL007은 JOIN의 `CAST`를, SQL008은 같은 변환식 3회를 표시합니다. 카드를 선택하면 대표 변환식이 강조됩니다. 적용 조건과 검증 체크리스트에서 자료형, Collation, NULL 및 변환 실패의 영향을 확인할 수 있습니다. 두 규칙은 검토 가이드만 제공합니다. 실행계획을 연결하면 같은 문장으로 이동할 수 있습니다. [형변환 검토와 SSMS 실측 절차](docs/phase9/static-conversion-rules-design.md#실행계획과-ssms-실측-검토)

```sql
SELECT A.Id
FROM dbo.SampleA AS A
JOIN dbo.SampleB AS B ON CAST(A.Code AS int) = B.Id
WHERE CAST(A.Code AS int) > 10 AND CAST(A.Code AS int) < 50;
```

SQL009~011을 시험하려면 아래 예제를 입력한 뒤 **SQL 분석**을 누릅니다. 카드를 키보드나 마우스로 선택하면 `ISNULL`, 전체 연산식, 선택적 OR 그룹의 각 원문 범위가 강조됩니다. **적용 조건과 검증 체크리스트**에서 NULL 처리, 자료형, 실행계획과 변수 상태별 실측 검토 방법을 확인할 수 있습니다. SQL009의 단순 int 동등 비교와 SQL011의 단일 NULL 선택 조건에는 조건부 후보를 검토할 수 있습니다. SQL010은 자료형과 오류 동작을 우선 확인합니다. SQL011의 NULL 기반 가이드는 SQL Server 2025 OPPO 요건을 설명합니다.

```sql
SELECT Id
FROM dbo.Sample
WHERE ISNULL(Amount, 0) + 10 > @Minimum
  AND (@AccountId IS NULL OR AccountId = @AccountId);
```

실행계획 문장을 연결하면 카드의 **관련 실행계획 열기**로 이동할 수 있습니다. Markdown·HTML에는 규칙별 진단 수, 검토 가이드, 문장 연결 수와 **미측정** 상태가 표시됩니다. 프로젝트 JSON V1/V2에는 진단 건수가 저장되며 다시 열면 **이전 분석 스냅샷**으로 표시됩니다. [사용법과 분석 제한](docs/phase10/search-predicate-rules-design.md)

**대량 진단 탐색**은 분석 결과의 **진단 규칙**, **심각도**, **정렬**을 사용합니다. 기본 표시는 원문 위치 순서와 페이지당 50개이며, 페이지당 25개 또는 100개로 바꿀 수 있습니다. 첫·이전·다음·마지막 페이지 버튼으로 이동하고 카드 제목을 선택하면 Monaco가 해당 구문으로 이동합니다. 50개를 초과하는 결과에서 후보 SQL과 관련 실행계획은 카드의 **적용 조건과 검증 체크리스트**를 펼쳐 확인합니다. 보고서와 프로젝트의 진단 집계는 전체 결과를 반영합니다. [대량 진단 최적화와 측정 결과](docs/phase10/large-diagnostics-rendering-optimization.md)

## 개발 환경과 주요 버전

| 항목 | 버전 |
| --- | --- |
| PowerShell | 7.6.9 |
| .NET SDK / ASP.NET Core | 10.0.404 / 10.0.15 |
| ScriptDom | 170.128.0 |
| xUnit / Visual Studio 러너 / .NET Test SDK | 2.9.3 / 3.1.5 / 17.14.1 |
| Node.js / npm | 24.22.3 / 11.6.2 |
| React / TypeScript | 19.2.4 / 5.9.3 |
| Vite / Tailwind CSS / Monaco Editor | 8.3.8 / 4.3.5 / 0.52.2 |
| Vitest / jsdom | 4.1.12 / 29.1.1 |

Phase 4의 품질 검증 및 실행계획 분석 인계는 규칙 문서에서 확인할 수 있습니다. [Phase 4 인계](docs/analysis-rules.md#phase-4-인계)
