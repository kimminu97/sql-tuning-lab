# Phase 13-B-9 프런트엔드 성능 최종 검증

## 기준점과 환경

13-B-8의 기존 변경 9개를 확인했다. Release 빌드와 xUnit 1,154개, Vitest 293개를 기준에서 다시 통과시킨 뒤 `b024e918f41cc5961a82560cc21ba3040e8a25cf`로 커밋하고 로컬 `main`을 fast-forward했다. 13-B-9 작업 트리는 `codex/phase-13-b-9`다. 로컬 `origin/main`은 `c4de389`이다.

Windows 25H2 빌드 26200.8246, Ryzen 5 5600 6코어·12논리 프로세서, OS 인식 RAM 15.9GiB, .NET SDK 10.0.404·런타임 10.0.15, Node 24.22.3, Chrome 158.0.8127.108을 사용했다. 잠금된 패키지는 React·React DOM 19.2.4, Vite 8.3.8, Monaco 0.52.2, TypeScript 5.9.3, Playwright Core 1.65.1이다. 제품의 Windows 호스트는 앱과 로컬 정적 자산을 같은 루프백 Origin으로 제공한다. Chrome 벤치에서는 Vite preview가 이 자산 디렉터리와 현재 Release API를 연결했다.

13-B-7의 이전 종합 모델 20.25→39.78ms 및 최초 표시 106.40→136.86ms는 각 4회의 별도 표본이다. 13-B-8의 86.32→87.55ms는 SQL·계획·스키마·SSMS를 미리 연결한 뒤 창을 연 값이다. 현재 입력과 화면 상태별 측정을 각각 비교했다. 기존 Showplan·프로시저·스키마 참고값은 그래프 410.83ms, 521문장 분석 274.49ms, 2,000객체 교체 633.01ms다. [13-B-7](integrated-analysis-final-validation.md) · [13-B-8](backend-performance-final-validation.md) · [Showplan](execution-plan-final-validation.md) · [스키마](schema-analysis-final-validation.md) · [프로시저](index-and-procedure-final-validation.md)

## 측정 방법

- 일반 Release 자산을 별도 디렉터리에 빌드한 뒤 화면당 동일 Chrome 1440×900에서 재생했다. 최초 시작은 새 브라우저 컨텍스트와 비어 있는 캐시에서 측정했다. 반복 화면은 지정한 API 자료를 준비한 뒤 상호작용부터 목표 요소와 두 `requestAnimationFrame` 콜백까지 측정했다. 콜백은 브라우저 프레임 진행의 지표이며 픽셀이 실제 표시된 시점을 확정하지 않는다.
- 제품의 `integrateTuning`을 Vite SSR에서 같은 API 데이터로 호출했다. 기준 소스와 수정 소스의 실행 순서를 반복마다 바꿨다. Showplan·인덱스의 기존 요청 내 조회 자료를 워밍업한 모델 비용이다. 사례별 4회 워밍업과 24회 측정에 대해 최소·최대·평균·중앙값·p95·표준편차와 원시 표본을 기록했다.
- Chrome CDP의 스크립트·스타일·레이아웃과 React 커밋 수를 조작별로 수집했다. Long Task는 PerformanceObserver로 관측했다. 추적용 빌드의 React `Profiler`는 별도 디렉터리에서만 활성화했다. `actualDuration`은 React의 렌더링 시간으로, 일반 배포본의 화면 시간과 분리했다. [React Profiler](https://react.dev/reference/react/Profiler) · [Chrome Performance](https://developer.chrome.com/docs/devtools/performance/reference)
- API 응답 헤더·본문의 완료 시점과 브라우저의 `Response.json()` 완료를 구분했다. 응답 JSON 메서드 구간에는 본문 소비도 포함된다. 13-B-8의 이미 분리한 수신과 JSON.parse 자료를 참조하며 서버와 브라우저의 다른 시계를 빼지 않았다. [Resource Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming)

## 종합 모델과 관계

별도 기준 수집의 고밀도 모델은 중앙값 26.03ms였다. PLAN 정규화·그룹화 22.64ms, SQL·스키마·행동 2.42ms, 관계 범위 계산 0.01ms였다. 동일 프로세스 교차에서는 PLAN 정규화·그룹화가 19.99→13.75ms, 모델 전체가 23.94→19.73ms였다. 각 중앙값의 표본을 서로 더하거나 빼서 나머지 구간을 역산하지 않았다.

한 연산자가 암시적 변환, Spill, 예상/실제, 접근과 같은 여러 검토 항목에 참여할 때 지표와 Worker 출력의 표시 문자열과 근거 객체를 항목마다 다시 만들고 있었다. `integratedAnalysis.ts`에서 같은 후보 연산자의 공유 근거를 한 번 만들고, 기존 항목별 참조 등록과 정렬 순서를 보존했다. QueryPlan·RelOp·진단 키 구성, 출력 컬럼 근거의 특정 역할, 통계 보류 및 큰 정수의 표시 문자열은 기존 조건을 사용한다. 공유 배열은 후보 연산자 처리 범위에 있다.

| 모델 | 기준 p50 ms | 수정 p50 ms |
| --- | ---: | ---: |
| 소형 | 0.02 | 0.03 |
| SQL 1,088·PLAN 2,000 | 23.94 | 19.73 |
| 프로시저·인덱스 500 | 9.16 | 7.86 |
| 겹치는 편집과 1,000객체 | 10.84 | 8.97 |
| 겹치는 편집과 1,950객체 | 9.71 | 8.81 |

5개 모델의 근거와 편집 관계, 행동 및 표시 순서의 해시가 일치했다. 모델 해시에서는 거대한 공통 Statement·QueryPlan 객체를 중복 직렬화하는 대신 이미 입력에서 확인한 개체 키를 사용했다. 기준 고밀도 모델의 SQL 1,088, PLAN 2,000, 고유 근거 5,589, 참조 14,589, 검토 2,840건이 동일했다.

## 실행계획 그래프

`preparePlanGraph`와 `layoutPlanGraph`는 계획 및 연산자 맵에 의존한다. 선택·확대·이동 시 레이아웃 구조 의존성은 달라지지 않는다. 기존 그래프는 선택 또는 포커스 키가 바뀌면 SVG와 전체 버튼 내용의 JSX를 다시 구성했다. 별도 렌더링 단위로 연결선을 분리하고 각 버튼을 연산자, 선택, 포커스 속성으로 메모했다. 독립 실험에서 500노드 선택의 스크립트 시간이 11.33→3.57ms였고 화면 중앙값은 110.92→111.72ms였다. 메모는 그래프가 열린 동안에만 유지되며 선택된 버튼, 키보드 이동, 경고 및 런타임 값은 기존 처리를 따른다.

후속 실험은 SVG 연결선의 순서와 명령을 한 path로 전달했다. 10·100·499·500노드에서 경로 및 노드 레이블의 해시가 같고 501노드는 목록 전환을 유지했다. 500노드의 DOM은 5,501→5,003개, 최초 표시 스크립트는 126.07→105.23ms였고 화면 중앙값은 561.76→560.02ms였다. 499노드 화면 중앙값은 437.82→402.60ms였다. 이 독립 실험에서 준비된 메모 빌드와 SVG 빌드를 비교했다. [React memo](https://react.dev/reference/react/memo)

## 같은 입력의 기준·최종 화면 측정

4회 워밍업, 24회 일반 Release 표본이다. 최초 표시·선택·필터·페이지는 각각 별도의 시작과 목표 요소를 사용한다. CDP 스크립트는 그 구간의 누적값 차이다. 근접한 변화율은 개선 판정에 사용하지 않았다. 같은 호스트에서 별도 수집된 브라우저 배치에는 스케줄링 및 다른 테스트 프로세스의 영향을 받을 수 있다.

| 케이스 | 화면 p50 ms | 변화 ms / 비율 | 화면 p95 ms | 스크립트 p50 ms | 커밋 p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| graph-open-10 | 57.51 → 61.31 | +3.80 / +6.6% | 74.75 → 75.09 | 2.78 → 2.58 | 3 → 3 |
| graph-open-100 | 140.77 → 148.59 | +7.82 / +5.6% | 154.97 → 180.58 | 8.02 → 7.76 | 3 → 3 |
| graph-open-499 | 392.15 → 416.36 | +24.21 / +6.2% | 433.85 → 445.91 | 20.66 → 17.07 | 3 → 3 |
| graph-open-500 | 483.64 → 476.73 | -6.91 / -1.4% | 679.94 → 548.79 | 96.62 → 89.95 | 4 → 4 |
| graph-select-500 | 110.92 → 95.09 | -15.83 / -14.3% | 136.23 → 113.93 | 11.33 → 3.69 | 2 → 2 |
| graph-zoom-500 | 188.00 → 189.92 | +1.92 / +1.0% | 225.55 → 213.48 | 0.48 → 0.45 | 1 → 1 |
| graph-pan-500 | 61.22 → 56.32 | -4.90 / -8.0% | 68.63 → 73.69 | 0.47 → 0.47 | 1 → 1 |
| integrated-open | 78.55 → 89.65 | +11.10 / +14.1% | 111.38 → 104.42 | 25.39 → 20.28 | 2 → 2 |
| integrated-page | 69.37 → 68.44 | -0.93 / -1.3% | 73.06 → 85.77 | 1.71 → 1.71 | 1 → 1 |
| integrated-filter | 45.18 → 44.31 | -0.87 / -1.9% | 46.26 → 46.63 | 1.02 → 1.10 | 1 → 1 |
| integrated-detail | 42.49 → 46.42 | +3.93 / +9.2% | 61.08 → 64.25 | 1.27 → 1.47 | 1 → 1 |
| integrated-progress | 35.01 → 34.77 | -0.24 / -0.7% | 48.73 → 50.80 | 2.62 → 2.65 | 1 → 1 |
| report-open | 114.35 → 113.68 | -0.67 / -0.6% | 131.87 → 133.91 | 24.78 → 22.75 | 2 → 2 |

최종 500노드 처음 열기의 CDP 레이아웃은 45.68ms, 스타일 재계산은 35.73ms였다. 24회에서 수집된 Long Task는 기준 32건과 최종 30건이다. 스크립트, 스타일, 레이아웃 및 브라우저 프레임의 비용이 구분되며 시각적 완료시간에 합산하지 않았다. 준비된 종합 화면에서는 스크립트 시간이 줄었지만 화면 p50은 증가하고 p95는 감소했다. 페이지·필터·상세·검토 진행·보고서도 각각 같은 입력에서 확인했다.

## 초기 로딩·편집기·다른 화면

Monaco는 기본 SQL 화면에서 로컬 Worker를 사용한다. 기존 편집기와 모델은 소유 컴포넌트에서 생성하고 종료할 때 이벤트 구독·편집기·모델을 해제한다. SQL 구문 강조와 UTF-16 위치 이동은 기존 Monaco 흐름을 거친다. 개선 SQL 전후 표시는 펼칠 때 구성되는 HTML 비교 영역을 사용한다.

Vite 번들에 패키지를 추가하거나 외부 CDN을 도입하지 않았다. Monaco가 기본 입력에 필요하므로 에디터의 첫 로딩을 다른 사용자 동작 뒤로 옮기는 방식은 보류했다. 목록의 페이지 크기와 그래프 500노드 표시·501노드 목록/계층 대체, 프로시저 500노드 및 2,500관계 표시 한도를 보존했다. [Vite 배포 빌드](https://vite.dev/guide/build.html) · [Monaco API](https://microsoft.github.io/monaco-editor/typedoc/)

## Chrome 프로파일과 메모리 관측

일반 Release에서 500노드 선택의 CDP 스크립트 중앙값은 11.33→3.69ms였다. 동일한 2회 React 커밋에서 대부분의 버튼이 이전 속성을 유지한다. 별도 단일 trace의 `FunctionCall` 합은 11.804→5.597ms, `Paint`는 17.387→28.208ms였다. Trace의 중첩 이벤트를 각각 구간으로 보고 합산하지 않았다. 확대와 키보드 이동은 기존 stage transform 경로를 유지했다.

500노드 열기의 전체 페이지 JS heap 관측 중앙값은 34.45→46.91MiB, 선택 직후는 48.79→39.25MiB였다. 이 표본은 브라우저 전체의 즉시 값이며 GC 시점에 영향을 받는다. 동일한 DOM 표시 범위에서 근거와 경고를 유지했다. 이전 스키마·계획을 보유하는 객체, Monaco 모델과 Worker, 구독, 분리 DOM, Blob URL의 반복 사용 후 잔류는 13-B-10에서 재검증한다.

## 초기 번들과 비교 범위

전체 배포 자산은 기준 90개 4,837,816바이트, 최종 90개 4,838,017바이트였다. 엔트리 JS는 3,822,108→3,822,309바이트, Monaco Worker는 양쪽 259,995바이트다. 로컬 gzip 합계는 1,321,484→1,321,525바이트다. gzip 수치는 파일별 압축 표본이고 브라우저 Resource Timing 전송값과 별개다. Vite 500kB 경고를 수치 목표로 삼아 청크를 쪼개거나 첫 편집의 로딩 부담을 이후 동작으로 옮기는 변경은 보류했다.

## 초기 로딩, 대량 SQL, 스키마 및 기타 화면 결과

세 점검 묶음은 각각 같은 입력과 4회 워밍업·24회 측정을 사용했다. 시작 및 SQL 목록은 기준과 최종 SVG 빌드, 대형 SQL·인덱스·프로시저는 해당 화면에서 동일 동작을 하는 기준과 버튼 메모 적용 빌드다. 마지막 SVG 변경은 실행계획 그래프 영역에서만 사용된다.

| 화면 | 기준 → 수정 p50 ms | 변화 ms / 비율 |
| --- | ---: | ---: |
| 최초 Monaco 입력 준비 | 469.91 → 496.06 | +26.16 / +5.6% |
| 199,892자 Monaco 붙여넣기 | 56.05 → 55.85 | -0.19 / -0.3% |
| SQL 진단 1,088개 분석부터 표시 | 238.61 → 287.99 | +49.38 / +20.7% |
| Monaco 진단 위치 이동 | 50.96 → 51.83 | +0.86 / +1.7% |
| Monaco 한 글자 수정 | 35.29 → 48.93 | +13.64 / +38.7% |
| SQL 25개 페이지 | 75.63 → 73.57 | -2.06 / -2.7% |
| SQL 50개 페이지 | 108.82 → 112.43 | +3.60 / +3.3% |
| SQL 100개 페이지 | 184.48 → 188.79 | +4.31 / +2.3% |
| Missing Index 501개 열기 | 81.67 → 87.63 | +5.96 / +7.3% |
| 521문장 분석의 선택 범위 그래프 | 68.89 → 67.41 | -1.48 / -2.1% |

냉간 시작 때 Monaco 텍스트 입력 요소가 표시될 때까지 측정했다. 기준/최종 리소스는 3개였고 본문/전송 바이트가 1,023,363/1,024,263에서 1,023,413/1,024,313으로 바뀌었다. 3개는 엔트리 JS, CSS, SQL 언어 청크다. 이 Resource Timing 스냅샷에는 워커 내부의 후속 로딩이 포함되지 않는다. 시작 p95는 557.31→566.11ms였다. Cold p50과 p95에서 개선을 확인하지 못했다.

Monaco 시험에는 한글·보충 Unicode 및 LF가 포함된 199,892자 합성 SQL을 실제 붙여넣기로 넣었다. 분석 API에 전송된 내용을 입력과 직접 대조했다. 진단 탐색·키보드의 UTF-16 위치 동작과 저장·복원은 실제 Chrome 회귀로 확인했다. 521문장 프로시저는 전체 관계의 표시 한도가 적용된 상태에서 문장 하나를 선택해 관계 그래프를 열었다. 인덱스는 제안 501개가 API 및 요약에 유지됐다. 개선 SQL 생성·차단·복사와 HTML 비교는 별도의 실제 Chrome 경로에서 검증했다.

스키마의 새 테이블 목록이 표시되는 시점을 분리했다. 양쪽에 같은 합성 DDL 내용을 입력 이벤트로 미리 설정하고 적용 버튼부터 측정했다. 대상은 SQL 의존 분석을 미리 열지 않은 스키마 화면이다. 별도 재평가와 무효화는 Chrome 흐름에서 확인했다.

| 객체 | 응답 바이트 | 본문 수신 p50 ms | 목록 표시 p50 ms | 표본별 수신 후 표시 p50 ms | 앱 `Response.json()` p50 ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 7,343 | 25.47 → 26.29 | 31.20 → 31.52 | 5.10 → 3.69 | 0.40 → 0.40 |
| 100 | 70,253 | 37.93 → 38.92 | 48.66 → 48.63 | 8.65 → 8.00 | 0.80 → 0.80 |
| 500 | 350,253 | 69.92 → 74.56 | 76.38 → 84.83 | 6.47 → 8.96 | 2.65 → 2.65 |
| 1000 | 700,253 | 122.30 → 123.39 | 135.00 → 132.00 | 11.10 → 11.14 | 5.75 → 6.15 |
| 2000 | 1,401,253 | 199.78 → 206.32 | 217.05 → 221.95 | 16.45 → 14.70 | 16.65 → 27.00 |

표의 수신 후 값은 각 표본에서 시점 차이를 구한 뒤 중앙값을 취했다. `Response.json()`에는 앱의 본문 소비도 포함되므로 독립적인 JSON 파싱 CPU를 나타내지 않는다. 스키마 교체의 주요 지연은 여전히 요청과 응답 구간에 있다. 사용자 파일 읽기와 컬럼이 많은 스키마의 UI 교체는 이 비교에서 분리하지 않았다.

React 프로파일링 전용 빌드에서 1회 워밍업과 6회 측정의 전체 루트 렌더 중앙값은 500노드 열기 75.25→67.00ms, 선택 7.35→3.50ms였다. 열기 커밋 4회, 선택 커밋 2회는 같았다. 일반 Release 개선율과 계산을 섞지 않았다. 확대·드래그·키보드 이동은 기존 좌표와 transform 상태를 사용한다.

## 재현과 원시 자료

작업 트리의 `frontend`에서 일반 Release 출력 디렉터리를 분리한다. 기준은 `b024e91` 소스이고 현재 작업 트리는 최종 후보다. API는 같은 변경 없는 Release DLL을 사용한다.

```powershell
$tools = 'D:/workspace/sql-tuning-lab/.phase2-tools'
$before = Join-Path $tools 'phase13b9-front-before'
$final = Join-Path $tools 'phase13b9-front-edges'
$env:SQL_TUNING_E2E_API_DLL = (Resolve-Path '../backend/SqlTuningLab.Api/bin/Release/net10.0/SqlTuningLab.Api.dll').Path
$env:SQL_TUNING_BENCH_WARMUP = '4'
$env:SQL_TUNING_BENCH_ROUNDS = '24'
$env:SQL_TUNING_BENCH_PROCEDURE = Join-Path $tools 'phase11b-core-bench/inputs/near-limit.sql'
$env:SQL_TUNING_FRONTEND_CASES = '^(graph|integrated)$'
node e2e/measure-frontend-performance.mjs $before (Join-Path $tools 'phase13b9-front-core-before.json')
node e2e/measure-frontend-performance.mjs $final (Join-Path $tools 'phase13b9-front-core-final.json')

git show b024e91:frontend/src/integrated/integratedAnalysis.ts |
  Set-Content -LiteralPath (Join-Path $tools 'phase13b9-integrated-source-before.ts') -Encoding utf8
$env:SQL_TUNING_MODEL_REFERENCE = Join-Path $tools 'phase13b9-integrated-source-before.ts'
$env:SQL_TUNING_E2E_DIST = $final
node e2e/measure-integrated-performance.mjs (Join-Path $tools 'phase13b9-model-ab.json') --model-only
```

`SQL_TUNING_FRONTEND_CASES`의 `startup`, `schema`, `monaco`, `sql-pages`, `index`, `procedure`는 개별 경로다. `SQL_TUNING_FRONTEND_TRACE`를 지정하면 선택 동작 한 회의 Chrome trace를 별도로 저장한다. `build-profile-frontend.mjs <출력 폴더> [기준 소스 폴더]`는 React 프로파일링 자산을 별도로 만들며, 선택 인수에는 기준 `integratedAnalysis.ts`와 `ExecutionPlanGraph.tsx` 파일을 둔다. 일반 Release 자산은 이 래퍼 없이 빌드한다.

원시 자료는 프로젝트 루트의 로컬 `.phase2-tools`에 작성했다. 모델 비교는 `phase13b9-model-ab.json`, 일반 Chrome 비교는 `phase13b9-front-core-{before,after,final}.json`, 연결선 독립 실험은 `phase13b9-graph-path-{after,edges}.json`, React 프로파일은 `phase13b9-react-{before,final}.json`이다. 각 Trace의 `.trace.json`과 환산하지 않은 원시 표본은 로컬 검증 자료에 둔다.

## 정확성, 빌드와 회귀

13-B-8의 47개 요청을 현재 Release API에 다시 보내 HTTP 상태 및 요청·응답 바이트와 원본 SHA-256을 대조했다. 기준 응답 해시가 모두 유지됐다. 프런트엔드에서는 모델 5개 해시, 계획별 화면 레이블과 SVG 경로, 1,088개 SQL 진단, 대형 입력의 요청 원문 및 전체 종합 집계를 별도로 대조했다. 최종 마우스 드래그에서 viewport transform이 실제 갱신되는 것도 확인했다.

- **백엔드** · Release 검증 프로젝트와 참조 앱 빌드는 경고·오류 0개, xUnit 1,154개 통과. 동시 로컬 API가 기존 DLL을 잠근 첫 재빌드는 실패했다. 실행 중 프로세스를 건드리지 않고 별도 출력 디렉터리에 빌드해 성공한 산출물로 테스트했다.
- **프런트엔드** · `tsc --noEmit`, Vite 일반 Release 빌드와 Vitest 293개 통과. 새 테스트를 추가하거나 기존 테스트를 삭제·비활성화하지 않았다.
- **실제 Chrome** · 공개 Showplan을 포함해 전체 79개 통과. 360px부터 일반 데스크톱까지 키보드, 위치 이동, 그래프 한도, 스키마 교체, 생성 SQL 차단, 검토 상태·연결 무효화, 지연 응답, 프로젝트 JSON V1/V2, 안전한 보고서 내려받기를 확인했다.
- **Windows 호스트** · 격리된 임시 Release 실행본에서 02 정적 자산·새로고침·내부 파일 보호와 03 Host·Origin·Fetch Metadata·preflight가 통과했다. 01과 04는 미실행이다.

기존·현재 고유 테스트 수는 1,530개이며 신규 0개, 실제 통과 1,528개, 실패 0개, 미실행 2개다. 처음 계측 중단과 프로시저 관계 범위 선택 실패는 계측 재현 절차를 수정해 같은 흐름으로 재실행했다. 검증 로그는 `phase13b9-{xunit,vitest,chrome,windows}-final.log` 및 `phase13b9-api-contract.json`에 있다.

## 보안, 남은 비용과 13-B-10 인계

제품은 기존 루프백과 입력 제한, 정적 자산 제공 및 오프라인 동작을 유지한다. 벤치에서는 브라우저의 외부 HTTP 요청을 차단하고 발생 여부를 검사했다. 집계와 원시 프로파일은 합성 및 기존 공개 Fixture만 사용했다. 신규 계측과 툴링은 일반 제품 빌드에 주입하지 않는다. 원본 SQL·계획·스키마·생성 SQL을 지속 캐시하거나 외부에 보내는 경로를 추가하지 않았다.

모델 계산, 500노드 선택, 그래프 DOM은 확인된 개선이다. 시작과 넓은 페이지, 500노드 최초 표시, 스키마 적용의 전체 화면 시간에는 일관된 개선 근거가 부족하다. 대형 그래프의 스타일·레이아웃·그리기와 초기 Monaco 로딩, 대형 스키마 응답의 취득 비용이 남았다. 스키마 의존 분석이 모두 완료되는 시점, 실행 중 워커 내부 자산의 전체 전송량 및 개별 컴포넌트의 중단된 React 렌더 횟수는 이 계측으로 분리하지 않았다.

13-B-10에서는 SQL 분석, 계획·스키마 교체, 보고서·프로젝트 생성 및 복원을 장시간 반복한다. `phase13b9-front-core-final.json`의 DOM·heap 스냅샷과 `phase13b9-react-final.json`의 커밋·렌더 기록을 기준으로 사용한다. 그래프 재열기·닫기 후 DOM과 컴포넌트 메모, SQL 편집기·Worker·구독, 보고서 Blob URL의 수명을 추적한다. 공유 근거는 모델 호출 안에서 작성하고 그래프 메모는 컴포넌트 수명과 함께 해제된다. 장시간 GC 및 retaining path 분석은 아직 수행하지 않았다. 백엔드는 13-B-8의 대형 XML 회당 누적 할당 약 114.3MB, 인덱스 요약 약 144.63MB, Kestrel 전체 요청 할당·최대 메모리 미측정을 인계한다. [백엔드 메모리 기준](backend-performance-final-validation.md)

대량 보조 화면 원시 표본은 `phase13b9-front-extras-{before,after}.json`, 정렬된 스키마 비교는 `phase13b9-schema-aligned-{before,edges}.json`, SQL 페이지는 `phase13b9-sql-pages-{before,edges}.json`, 최종 시작은 `phase13b9-startup-final.json`, 드래그 확인은 `phase13b9-pointer-final.json`이다.
