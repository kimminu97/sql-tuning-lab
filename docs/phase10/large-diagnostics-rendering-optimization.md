# Phase 10-A-1 대량 진단 목록 및 Monaco 최적화

Phase 10-A의 196,000자 합성 SQL은 SQL009 448건, SQL010 448건, SQL011 192건을 반환한다. 기준선 Git 커밋은 `1e022aad96b65531c3354ccdefb96a00dcaa879f`다. 측정용 두 프로덕션 패키지는 같은 ASP.NET Core Release 바이너리를 사용하고 Vite 프런트엔드 빌드만 교체했다.

## 병목과 구현

기존 SQL 패널은 응답을 받은 뒤 모든 카드와 접힌 상세 DOM을 한 번에 만들었다. Chrome CDP에서 메인 페이지 스크립트, 스타일 계산과 레이아웃을 확인했다. 프로덕션 빌드의 집계로 React만의 시간을 분리할 수 없어 스크립트 시간은 브라우저 작업으로 보고한다. [Chrome Performance](https://developer.chrome.com/docs/devtools/performance/) · [React Profiler](https://react.dev/reference/react/Profiler)

- 전체 `AnalysisResult`는 기존 Workspace 상태가 보존한다. 목록에만 원문 순서, 규칙·심각도 필터, 정렬, 페이지 크기와 선택을 적용한다. 기본 50개, 옵션 25·50·100개다. 행 개수와 범위, 현재 페이지를 보여 준다. 첫·이전·다음·마지막 페이지 버튼은 경계에서 활성화되지 않으며 키보드 포커스를 유지한다.
- 결과가 50개를 넘으면 카드는 요약과 원문 위치를 먼저 표시한다. 검토 조건, 위험, 검증 방법, 조건부 SQL과 관련 실행계획은 펼쳤을 때 렌더링한다. 소량 결과에서는 기존 빠른 후보 복사와 관련 실행계획 버튼 위치를 유지한다. 가상화나 신규 의존성 없이 표시 범위를 제한한다.
- 분석 내 원본 인덱스를 카드 키로 사용하므로 동일 위치의 복수 진단을 구분한다. 동일 페이지에서 선택이 바뀌면 바뀐 카드만 렌더링한다. 정렬·페이지 크기 변경은 선택이 유효하면 해당 카드로 이동한다. 필터에서 제외되면 선택과 진단이 만든 편집기 선택 범위가 해제된다. 새 분석 및 프로젝트 교체 시 목록 상태는 초기화한다. Showplan 교체는 기존 문장 연결 정책으로 처리하며 SQL 목록 상태와 보고서 입력은 별도다. [React memo](https://react.dev/reference/react/memo) · [React useMemo](https://react.dev/reference/react/useMemo)
- Monaco는 원래 진단별 Decoration을 등록하지 않고 카드 선택 때 `setSelection`과 화면 이동을 사용했다. 같은 범위의 재설정을 피하며, 이미 보이는 범위는 중앙으로 다시 이동시키지 않는다. 범위는 UTF-16 좌표를 그대로 사용한다. 편집기는 포커스를 받고, 분석 세션 변경 시 진단으로 시작된 선택만 정리한다. [Monaco Editor API](https://microsoft.github.io/monaco-editor/typedoc/)
- 기존 PLAN 진단 목록은 30개씩 표시한다. 500노드·2,000개 진단 사례의 범위, 그래프 이동, 보류 사유를 회귀 검증했다.
- 보고서는 미리보기를 열 때 모델을 계산한다. SQL 집계는 전체 결과를 한 번 순회하며 규칙별 건수, 후보 수와 계획 연결 수를 계산한다. 보고서의 입력 변경과 연결 무효화는 기존 계약을 따른다. JSON V1/V2는 같은 전체 진단 건수와 128 KiB 한도를 유지한다.

## 측정 조건

Windows 11 빌드 26200, AMD Ryzen 5 5600, RAM 15.9 GiB, Chrome 157.0.8103.80 headless, 360×850 화면. React 19.2.4, Monaco 0.52.2, Vite 8.3.8, Playwright Core 1.65.1이다. 두 패키지에 동일 합성 입력을 넣고 전체 API 응답의 SHA-256을 대조한다. 각 조건은 3회 워밍업과 10회 측정이며, 클릭부터 건수·첫 카드·페이지 상태·Monaco가 준비된 뒤 두 프레임까지 측정한다. 툴을 통한 입력과 업로드 시간이 일부 포함된다.

Monaco는 카드 포커스와 Enter 이후 선택이 표시되고 두 프레임이 완료되는 시점까지 잰다. 정확성은 그 뒤 복사된 범위를 별도로 검사한다. DOM과 Layout 분석에는 별도 Chrome 추적을 사용했다. 브라우저 Resource Timing의 TTFB와 전송 시간, Node에서의 검증용 JSON 파싱, 응답 완료 이후의 표시 구간을 구분했다.

합성 측정 스크립트는 원문·XML·응답 본문을 보관하지 않는다. 성능 원시 JSON과 패키지는 로컬 무시 경로에 둔다. [측정 스크립트](../../frontend/e2e/measure-finding-performance.mjs)

`frontend`에서 각 Release 로컬 EXE 경로를 `SQL_TUNING_E2E_WINDOWS_EXE`에 설정한 뒤 다음 순서로 실행할 수 있다. 측정 JSON은 로컬 임시 디렉터리에 보관한다.

```powershell
$baseline = Join-Path $env:TEMP 'sql-tuning-phase10a-benchmark.json'
$optimized = Join-Path $env:TEMP 'sql-tuning-phase10a1-benchmark.json'
$memory = Join-Path $env:TEMP 'sql-tuning-phase10a1-memory.json'
# Phase 10-A EXE로 실행
node e2e/measure-finding-performance.mjs $baseline
# Phase 10-A-1 EXE로 실행
node e2e/measure-finding-performance.mjs $optimized $baseline
node e2e/measure-finding-performance.mjs $memory --memory
```

## 동일 출력량 검증 결과

모든 입력의 응답 본문 SHA-256이 일치했다. 196,000자 응답은 각각 1,591,307바이트이며 규칙별 건수, 범위, 심각도, 설명과 개선 가이드까지 일치한다. Chrome은 기본 순서 22페이지의 카드 목록을 원래 배열과 대조한다. 보고서·JSON은 필터와 페이지에 관계없이 SQL009 448건, SQL010 448건, SQL011 192건을 내보낸다.

단위는 ms이며 각 칸은 중앙값 [최소–최대]다.

| 합성 입력 | SQL UTF-16 길이 | Phase 10-A | Phase 10-A-1 |
| --- | ---: | ---: | ---: |
| 진단 0개 | 9 | 88.00 [86.42–89.18] | 87.04 [86.63–88.68] |
| 진단 1개 | 44 | 88.34 [86.43–89.87] | 86.90 [85.58–88.76] |
| 진단 10개 | 189 | 88.58 [86.61–89.66] | 87.87 [87.09–90.42] |
| 진단 50개 | 898 | 87.67 [85.30–99.13] | 86.94 [85.87–105.80] |
| 진단 100개 | 1,807 | 104.50 [85.48–122.73] | 87.07 [85.76–103.72] |
| 진단 500개 | 9,471 | 395.92 [310.63–481.54] | 103.02 [101.27–124.11] |
| 진단 1,088개 | 196,000 | 1,544.60 [1,190.21–2,231.42] | 154.29 [132.79–172.04] |
| PLAN 500노드 · 진단 2,000개 | — | 225.22 [204.01–262.41] | 207.03 [179.52–244.40] |

| 1,088개 진단 이후 작업 | Phase 10-A | Phase 10-A-1 |
| --- | ---: | ---: |
| Monaco 강조와 두 프레임 | 84.90 [82.13–132.95] | 47.79 [47.11–49.21] |
| 다음 페이지 | 기능 미제공 | 47.46 [45.88–48.26] |
| SQL011 필터 변경 | 기능 미제공 | 42.14 [40.18–42.94] |
| 보고서 미리보기 | 154.98 [153.60–176.42] | 66.68 [65.00–68.20] |
| Markdown 파일 수신 | 159.93 [152.37–194.53] | 125.89 [119.95–129.25] |
| HTML 파일 수신 | 135.63 [128.94–165.77] | 120.80 [111.93–137.31] |
| JSON 파일 수신 | 154.94 [152.14–216.46] | 123.97 [119.52–134.69] |

대형 목록은 90.0% 단축으로 500ms와 70% 목표를 충족했다. Monaco는 100ms 목표를 충족했고 반복 측정 기준 단축률은 43.7%였다. Phase 10-A의 602.3ms는 별도 E2E의 단일 관측으로, 반복 비교는 재측정한 84.90ms를 사용했다. 보고서 미리보기는 57.0% 단축돼 100ms 목표를 충족했다.

## Chrome 추적 분해

| 1,088개 진단 1회 추적 | Phase 10-A | Phase 10-A-1 |
| --- | ---: | ---: |
| 렌더된 카드 | 1,088 | 50 |
| 활성 문서 HTML 요소 | 32,046 | 1,039 |
| 페이지 스크립트 누적 | 865.78ms | 35.68ms |
| 스타일 재계산 누적 | 29.02ms | 4.56ms |
| 렌더러 Layout 누적 | 128.21ms | 4.89ms |
| 추적 Paint 합계 | 3.24ms | 1.49ms |
| 추적 최대 RunTask | 742.91ms | 18.29ms |

작업 종류 간 중첩이 있으므로 위 시간을 더해 총 지연을 계산할 수 없다. 단일 Monaco 선택 프로파일은 141.71 → 44.14ms였고 Monaco 모델 재생성과 전체 진단 Decoration 갱신은 선택 코드에서 발생하지 않는다.

대형 브라우저의 TTFB 중앙값은 59.15 → 33.55ms, 본문 전송 3.10 → 3.05ms, 응답 완료부터 표시까지 941.10 → 85.50ms다. 별도 Node 검증용 응답 JSON 파싱은 2.09 → 2.06ms였다. 브라우저·CDP의 응답 관측은 UI 스레드 일정의 영향을 받으므로 백엔드 분석 시간은 별도 측정한다.

동일 Release Core DLL과 196,000자 SQL로 3배치 워밍업과 10배치 측정을 수행했다. 배치당 10회 평균의 중앙값은 ScriptDom 파싱 24.668 → 23.178ms, 전체 분석 25.572 → 24.042ms였다. 전체 분석 범위는 각각 19.23–30.01ms와 19.76–26.46ms이며 DLL SHA-256도 일치했다. 관측 차이는 동일 바이너리의 실행 변동이다.

별도 Node 측정에서 200회 호출을 한 배치로 삼아 3회 워밍업 후 20개 배치 중앙값을 계산했다. SQL 요약 집계는 0.2067 → 0.0479ms, 보고서 모델 생성은 0.1256 → 0.0501ms였다. Markdown 직렬화는 0.0803 → 0.0879ms, HTML은 0.0697 → 0.0592ms, 프로젝트 스냅샷 구성은 0.0711 → 0.0960ms였다. 각 연산은 독립적으로 측정했으며 브라우저 파일 수신 시간에는 사용자 이벤트와 다운로드 전송이 포함된다.

## 반복 메모리

대형 SQL 분석, 페이지·필터 이동, Monaco 선택, 가이드·보고서, 작은 SQL로 교체를 20회 반복했다. 전체 시나리오는 5회마다 실제 Markdown·HTML·JSON을 내려받고 500노드 계획 업로드, 그래프 열기·닫기, 프로젝트 복원을 추가했다. 아래 값은 작은 SQL로 돌아온 뒤 일반 상태와 보조 강제 GC 직후를 나눠 기록했다. 강제 GC는 측정 코드에만 포함된다. 분리 DOM을 확인할 때 Chrome DOM 도메인은 샘플마다 닫았다.

| 반복 수 | 일반 JS 힙(MiB) | GC 후 JS 힙(MiB) | GC 후 DOM 노드 | GC 후 분리 DOM 루트 | GC 후 이벤트 리스너 | API Working Set(MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 20.71 | 11.87 | 1,164 | 6 | 412 | 50.20 |
| 5 | 29.02 | 18.20 | 16,065 | 12 | 754 | 102.02 |
| 10 | 18.73 | 18.55 | 16,065 | 12 | 754 | 98.15 |
| 15 | 27.77 | 18.97 | 16,065 | 12 | 754 | 105.42 |
| 20 | 29.76 | 19.32 | 16,065 | 12 | 754 | 104.87 |

초기 Playwright 파일 입력으로는 20회 후 60,796개 DOM 노드와 1,780개 리스너가 남았고, 같은 입력 방식의 10-A에서도 10회 후 179,968개 노드가 관측됐다. Chrome 힙 스냅샷에서 제거된 워크스페이스의 파일 입력이 DevTools 전역 객체 핸들에 남는 경로를 확인했다. 최종 메모리 측정은 브라우저 내 합성 File과 change 이벤트로 같은 앱의 업로드·복원 흐름을 실행했다. 5회 이후 DOM 노드·분리 루트·리스너 수는 일정했다. 별도 Chrome E2E는 실제 Playwright 파일 선택으로 검증했다.

모든 체크포인트에서 Monaco 모델 1개와 Decoration 2개를 확인했다. Markdown·HTML·JSON Object URL은 각 체크포인트 전에 모두 해제됐다. 프로젝트 복원 없이 편집만 20회 반복한 대조에서는 GC 후 힙이 24.34 MiB였고, 테스트 코드에서만 Monaco 실행 취소 기록을 비운 직후에는 17.19 MiB였다. 제품에서는 기존 실행 취소 기록을 보존한다. 전체 시나리오에서 5~20회 사이 GC 후 힙이 1.12 MiB 늘었다. 장시간 세션과 브라우저별 메모리 안정성은 미검증이다.

## 빌드, 회귀와 접근성

| 검증 | Phase 10-A | Phase 10-A-1 |
| --- | ---: | ---: |
| xUnit | 424 | 424 |
| Vitest | 186 | 196 |
| Chrome E2E | 26 | 28 |
| Windows 로컬 호스트 | 4 | 4 |
| 고유 테스트 | 640 | 652 |

최종 실패·취소·건너뜀은 0개다. `dotnet build`, `dotnet test`, `npm run build`, `npm run test`, `npm run test:e2e`, `npm run test:windows-package`가 통과했다. 기존 Vite 청크 크기 경고가 출력됐다. 새 작업 트리에서 제외돼 있던 합성 문장 연결 픽스처를 정확한 파일 경로로 허용했다. Windows 체크아웃의 CRLF가 기존 xUnit 원문 범위 검증과 충돌한 경우 해당 테스트 파일을 Git 원본의 LF로 맞춘 뒤 검증했다. 기존 테스트 기대값과 Git 내용 해시는 유지했다.

Chrome에서 360px 화면, 페이지 버튼의 Enter·Space 및 경계 포커스, 카드와 가이드 키보드 조작, 같은 위치의 다른 범위, CRLF와 한글·이모지, 기존 계획과 보고서 기능을 확인했다. 실제 스크린 리더와 다른 브라우저 조합은 미검증이다.

## 변경 파일

| 영역 | 파일 |
| --- | --- |
| 결과 목록과 Monaco | `frontend/src/App.tsx`, `components/AnalysisPanel.tsx`, `components/FindingList.tsx`, `components/FindingCard.tsx`, `components/SqlEditor.tsx`, `styles.css` |
| 문장 연결과 보고서 | `frontend/src/useSqlPlanLinks.ts`, `components/TuningReportPanel.tsx`, `report/reportSources.ts` |
| Vitest | `frontend/src/App.test.tsx`, `components/AnalysisPanel.test.tsx` |
| Chrome, 측정과 합성 자료 | `frontend/e2e/workflow.mjs`, `conversion-workflow.mjs`, `finding-pages-workflow.mjs`, `measure-finding-performance.mjs`, `backend/SqlTuningLab.Tests/Fixtures/Showplan/link-2022.sqlplan`, `.gitignore` |
| 문서 | `README.md`, 이 설계 문서 |

## Phase 10-B 인계

향후 PLAN 진단은 30개 페이지의 현재 표시 성능과 500노드·2,000개 집계 검증을 기준으로 추가한다. Memory Grant는 요청·부여·사용 및 누락을 구분하고 PLAN002의 Spill 기록과 대조한다. Key Lookup은 실행 횟수와 읽기 기록, 병렬·반복 집계 가능 여부를 우선 확인한다. 통계 경고는 Showplan의 직접 근거와 PLAN003의 행 수 비교 보류를 함께 검증한다. 규칙 추가 후에는 동일 출력량의 최초 표시·선택·보고서·프로젝트 교체 반복을 다시 측정한다.
