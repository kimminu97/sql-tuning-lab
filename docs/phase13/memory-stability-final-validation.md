# Phase 13-B-10 메모리 관리 및 반복 사용 검증

## 기준점과 측정 환경

13-B-9 기준점은 `e50cccd2e8f7d380b62cff62484eedab31206ca5`다. 로컬 `main`에 통합한 뒤 `codex/phase-13-b-10`에서 검증했다. 13-B-9의 1,530개 고유 테스트 기준은 xUnit 1,154개, Vitest 293개, Chrome 79개, Windows 호스트 4개다.

Windows 11 25H2 빌드 26200.8246, AMD Ryzen 5 5600 6코어·12논리 프로세서, OS 인식 RAM 15.9GiB 환경이다. .NET SDK 10.0.404와 런타임 10.0.15, Node 24.22.3, Chrome 158.0.8127.109, React 19.2.4, Monaco 0.52.2, Playwright Core 1.65.1, Vite 8.3.8을 사용했다. 브라우저 기본 화면은 1440×900이고 배포 빌드의 로컬 Vite preview와 Release API를 연결했다.

13-B-8에서는 약 9.5MB Showplan의 파서 할당량 약 114MB, 동일 객체 인덱스 요약의 코어 할당량 약 145MB, 동일 객체 인덱스 API 중앙값 86.38ms를 관측했다. 13-B-9에서 500노드 최초 그래프 표시 약 477ms, Monaco 최초 입력 준비 약 496ms를 별도 조건에서 관측했다. 새 측정의 요청 창 할당량, 반복 그래프 열기, 자연 GC 표본은 각각 이 기준의 계측 구간과 다르다. [백엔드·전송 검증](backend-performance-final-validation.md) · [프런트엔드 검증](frontend-performance-final-validation.md)

## 계측과 워밍업

- 브라우저는 Chrome DevTools Protocol로 JS 힙, DOM·문서·리스너, 분리된 DOM 서브트리 수를 읽었다. 스냅샷에서 분리된 native 노드 수를 별도로 확인했다. 대기 기준 화면에는 소형 SQL, 10노드 계획, 기본 편집기와 닫힌 그래프·보고서가 있다. API 요청 종료 및 두 프레임을 기다린 뒤 표본을 수집했다. 순수 렌더러 총 프로세스 메모리나 픽셀 표시 시간은 이 지표에 포함하지 않는다. [Chrome 메모리와 스냅샷](https://developer.chrome.com/docs/devtools/memory-problems/heap-snapshots)
- 각 브라우저 실행에는 새 프로세스와 컨텍스트가 있고 실행 중 한 탭을 유지했다. 자연 GC 실행에서는 수집 명령과 스냅샷을 사용하지 않았다. 독립 진단 실행에서만 GC를 요청하고 지정한 지점의 스냅샷을 남겼다. 응답 객체에 시험 단계와 API 경로만 태그하고 `WeakRef`로 관찰했다. 보고된 참조 경로는 스냅샷에서 약한 간선을 제외한 한 경로다. 객체 그래프 전체의 독점 retained size는 산출하지 않았다. [Chrome 분리 DOM 조사](https://developer.chrome.com/docs/devtools/memory-problems)
- API는 각 모드별 새 Release Kestrel과 동시성 1을 사용했다. 엔드포인트당 두 번 워밍업하고 100ms 주기와 요청 직전에 프로세스 수치를 수집했다. 진단 모드의 지정 체크포인트에서만 차단 GC, 최종화 대기, 추가 GC를 순서대로 요청했다. 관리 힙 추정치와 직전 GC 직후의 힙·LOH·POH·committed는 서로 다른 지표다. Working Set은 실제 상주 페이지, Private Bytes는 프로세스 전용 할당에 해당하며 GC 관리 힙 수치와 합산하지 않는다. [GC 메모리 정보](https://learn.microsoft.com/en-us/dotnet/api/system.gcmemoryinfo) · [누적 관리 할당량](https://learn.microsoft.com/en-us/dotnet/api/system.gc.gettotalallocatedbytes)
- 프로세스 전체 할당량의 요청 전후 차이는 HTTP 읽기·파싱·검증·모델·직렬화·응답 읽기 창에 해당한다. 비동기 런타임과 샘플러의 부수 비용이 포함된다. 구간을 각각 분리한 수치는 13-B-8의 코어 계측을 참고한다. 최고치는 관측 표본 범위다. 브라우저는 JS 힙 1GiB, API는 Working Set 2GiB, 공통으로 시스템 가용 메모리 1.5GiB에서 시험을 중단한다.

## 반복 시나리오

| 경로 | 입력과 종료 조건 |
| --- | --- |
| 기본 혼합 업무 | SQL002 진단 및 원문 이동, 계획과 다른 DDL 적용, 개선 SQL과 인덱스 SQL 초안, 종합 검토 상태, 보고서, 프로젝트 JSON을 실제 UI에서 사용했다. 처음 같은 입력을 재사용하고 이후 SQL 주석·계획 영향도·DDL 객체를 바꿨다. 5회마다 지연 응답을 반환하고 10회마다 프로젝트를 복원했다. SSMS 합성 실측 기록을 시작 상태에 넣었다. |
| 대형 입력 | 약 20만 자 SQL과 521문장 프로시저, 10·100·500·501 RelOp 합성 계획을 순환한다. 그래프 확대·노드 선택·화면 맞춤·닫기, 501 한도 안내 및 목록 복귀, 프로시저의 단일 문장 범위 데이터 흐름 표시를 사용한다. |
| 최소 재현 | 500노드 검토 기록, 개별 인덱스·스키마 요약, 종합 인덱스 평가를 별도 실행으로 검증했다. 화면을 닫고 스키마와 계획을 교체한 뒤 편집을 추가 진행했다. |
| Kestrel 장기 반복 | SQL 진단 1,088개, 약 20만 자 521문장 프로시저, 500 RelOp, 9,504,447바이트 Showplan, 500 RelOp 전후 비교, 2,000객체 DDL·JSON·평가·초안, 500개 넓은 스키마 검토와 동일·분산 인덱스 표본을 사용했다. 5회마다 잘못된 XML·10MiB+1 거부·부분 업로드 취소 및 정상 후속 요청을 확인했다. XML은 동일 내용과 매번 다른 주석을 교차했다. |

## 확인한 잔류와 수정

| 조건 | 13-B-9 힙의 참조 | 수정 |
| --- | --- | --- |
| 500노드 계획을 열어 사용자 상태를 기록한 뒤 종합 화면을 닫고 계획 교체 | 현재 보고서 버튼의 이벤트 클로저에서 진행 상태 `Map → basis[0] → 이전 PlanResult` | 검토 비교용 객체를 WeakMap의 키로 두고 기록에는 Symbol만 저장한다. 같은 입력에 대한 확인 기록과 교체 자료의 무효화 기준을 보존했다. |
| 단일 계획 인덱스 초안·스키마 평가 후 스키마 제거와 계획 교체 | 현재 분석 버튼의 상태에서 `indexSummary → upload.result / schema.snapshot`, React 상태 큐에서 `schemaResult → analysis` | App의 관련 Effect가 대상 범위 변경과 제거 시 지난 결과를 비운다. AbortController와 활성 분석·스키마 검사도 유지했다. |
| 종합 화면에서 인덱스 평가와 초안을 열고 계획·스키마 교체 | React 상태의 `indexReviews → plan / schema`. 중간 수정본에서는 보고서 버튼의 렉시컬 컨텍스트에서 `indexAssessment → 이전 controls.generate → 이전 App의 upload.result` 경로가 남았다. | 평가 상태가 현재 범위를 벗어나면 해제한다. 평가 콜백을 계획·스키마 전용 훅으로 옮겨 보고서와 이전 App의 탐색·생성 클로저를 잡는 경로를 제거했다. |

최종 스냅샷에서 세 재현에 태그한 교체 객체로의 위 경로는 모두 사라졌다. 첫 재현의 동일 기준 화면 진단 GC 후 JS 힙은 13-B-9 17.90MiB, 수정본 16.04MiB였다. 다른 재현은 힙 절대값 차이가 작았지만 이전 계획과 스키마 태그의 수집 여부로 확인했다. 당장의 UI가 사용하는 현재 계획·스키마·검토 자료와 Monaco의 실행 중 편집 상태는 유지된다.

신규 Vitest는 검토 진행 기록에 분석 객체를 보관하지 않는 계약을 고정한다. 세 개의 브라우저 재현은 별도 계측 도구에서 같은 입력과 종료 상태로 재실행할 수 있다. B1-01 사용자 검토 무효화, B1-02 중복 탐색 액션, B1-03 생략 관계 집계는 기존 테스트의 기대값을 유지했다.

## 브라우저와 다운로드

혼합 흐름의 자연 GC 비교는 기준 30회 78.9초와 수정 30회 81.0초다. 진단 GC는 기준 50회 119.6초, 수정 50회 125.7초로 독립 실행했다. 수정 진단의 세 체크포인트에서 스냅샷을 수집했다. 자연 실행에서 50회 열은 해당 없음이다.

| 지표 | 워밍업 후 | 10회 | 25회 | 마지막 회차 | 2초 대기 후 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 13-B-9 자연 JS 힙 MiB | 22.12 | 26.74 | 40.50 | 37.12 (30) | 22.50 |
| 수정 자연 JS 힙 MiB | 22.97 | 25.07 | 40.58 | 40.62 (30) | 40.73 |
| 수정 자연 DOM 노드 | 7,493 | 5,915 | 39,749 | 36,649 (30) | 36,649 |
| 13-B-9 진단 GC 직후 JS 힙 MiB | 16.34 | 19.81 | 21.18 | 22.76 (50) | 22.76 |
| 수정 진단 GC 요청 직전 JS 힙 MiB | 21.99 | 35.83 | 34.27 | 40.85 (50) | 22.80 |
| 수정 진단 GC 직후 JS 힙 MiB | 16.35 | 19.82 | 21.17 | 22.77 (50) | 22.77 |
| 수정 진단 GC 직후 DOM 노드 | 2,773 | 5,767 | 8,840 | 17,839 (50) | 17,839 |
| 수정 진단 GC 직후 분리된 DOM 서브트리 | 7 | 40 | 60 | 105 (50) | 105 |
| 수정 진단 GC 직후 DOM 이벤트 리스너 | 464 | 566 | 670 | 978 (50) | 978 |
| 수정 진단 GC 직후 Monaco Model / Worker | 1 / 1 | 1 / 1 | 1 / 1 | 1 / 1 | 1 / 1 |
| 수정 진단 GC 직후 활성 다운로드 URL | 0 | 0 | 0 | 0 | 0 |

수정 진단의 스냅샷에서 분리된 native 노드는 0·25·50회에 51→2,787→7,668개였다. 50회의 표본 노드 모두에서 `Global handles → DevTools console → HTMLInputElement → 분리된 DOM` 경로를 확인했다. 25회에서도 프로젝트 JSON과 SQLPlan 파일 선택 요소를 통해 같은 참조를 확인했다. 이 숫자는 GC 후 DOM 서브트리 수와 서로 다른 단위다.

독립 15회에서 `Runtime.discardConsoleEntries` 전후로 분리된 native 노드는 1,149개, 전체 DOM은 5,822개로 같았다. 이어 파일 선택 방식만 `File`·`DataTransfer`·`input/change` 이벤트로 바꾼 수정본 50회 대조를 131.8초 실행했다. 제품의 파일 검증·텍스트 읽기·분석 경로는 동일했다. 대조의 25·50회 분리 native 노드는 모두 1,150개, 분리 서브트리는 모두 30개, 직후 전체 DOM은 5,822→5,767개였다. 50회의 7,668→1,150 차이에는 Playwright 파일 선택 시 생성된 DevTools 요소 핸들의 영향이 있다. 남은 대표 경로는 Blink의 문서·접근성 요소 참조였다. [Chrome Runtime CDP](https://chromedevtools.github.io/devtools-protocol/tot/Runtime/#method-discardConsoleEntries) · [Chrome DOM CDP](https://chromedevtools.github.io/devtools-protocol/tot/DOM/#method-getDetachedDomNodes)

대조의 GC 후 JS 힙은 16.36→19.78→20.88→21.72MiB, 종료 대기 후 21.73MiB였다. 25→50회 스냅샷의 shallow 증가 상위 범주는 코드 약 0.81MiB와 native 약 0.15MiB였다. 최종 태그에는 현재 기준의 SQL과 계획 응답 두 개가 남았다. 경로에 따라 남는 코드·기본 편집기·브라우저 자료를 포함한 이 결과로 모든 JS 힙의 생존 원인을 확정할 수 없다.

기본 Monaco 편집기·모델·공유 Worker는 한 개를 유지했다. 안정 화면의 Monaco marker는 0개, decoration은 두 개였다. 개선 SQL의 전후 비교는 HTML `pre` 요소에서 렌더링해 별도 Diff Editor나 Model을 만들지 않는다. 후보 생성 직후에도 모델과 편집기가 각각 하나인지 확인했다. 프로젝트를 교체한 경우도 해제와 재생성 후 한 개로 돌아왔다. 기존 Chrome에서 Unicode·UTF-16, 원문 이동·복사·편집, 상태 무효화와 360·768·1440px 흐름을 확인했다. 모든 Monaco 내부 구독의 개별 수명은 계측 범위에 포함하지 않았다.

수정 진단의 ResizeObserver는 누적 등록 57회, 해제 56회였다. 안정 화면에서 기본 편집기 레이아웃용 한 개가 남았다. 그래프 표시·초안 전후 보기·종합 검토를 닫은 뒤 기본 화면에 복귀했다. Markdown·HTML·프로젝트 JSON 다운로드는 수정 자연 모드에서 각각 31회, 수정 진단 모드에서 각각 51회 실행했다. 워밍업을 포함한 생성 및 해제는 각각 93회와 153회였고, 최종 활성 URL과 활성 Blob 바이트는 0이었다. [Object URL 해제](https://developer.mozilla.org/en-US/docs/Web/API/URL/revokeObjectURL_static)

수정 브라우저의 초기/후기 7회 중앙값은 다음과 같다. 그래프 값에는 열기와 노드 선택·화면 맞춤이 포함된다. 종합 값은 열기·상세 확인·검토 상태 적용·닫기 조작 구간이다.

| 작업 | 13-B-9 자연 초기 → 후기 ms | 수정 자연 초기 → 후기 ms | 수정 진단 초기 → 후기 ms |
| --- | ---: | ---: | ---: |
| SQL 분석 | 54.4 → 52.8 | 53.7 → 51.6 | 53.3 → 54.1 |
| 계획 적용 | 28.2 → 24.6 | 28.5 → 29.9 | 25.3 → 28.8 |
| 그래프 | 41.9 → 38.4 | 34.9 → 39.5 | 37.6 → 40.1 |
| 스키마 적용 | 52.1 → 42.9 | 43.3 → 41.0 | 37.6 → 36.1 |
| 개선 SQL / 인덱스 초안 | 60.0 → 47.7 / 64.5 → 62.9 | 48.9 → 52.6 / 61.9 → 65.7 | 54.0 → 54.7 / 64.2 → 66.5 |
| 종합 검토 | 67.1 → 65.5 | 59.4 → 61.2 | 55.1 → 60.9 |
| 보고서 미리보기 | 96.4 → 92.0 | 71.3 → 79.0 | 61.9 → 60.7 |
| 전 업무 | 2,227.7 → 2,099.2 | 2,164.9 → 2,116.8 | 2,156.8 → 2,116.3 |

동일 입력 반복에서 전 업무 중앙값은 악화되지 않았다. 개별 UI 작업은 소폭 증감했고 자연 실행에서 대기 직전의 GC 발생 여부도 달랐다. 혼합 수정 실행의 누적 50ms 이상 Long Task는 워밍업 후부터 종료까지 2개였다. 자연/진단은 별도 세션이며 Chrome 스냅샷 저장과 GC 대기 시간은 체크포인트 밖에서 측정한 개별 UI 동작 시간에 포함하지 않았다.

## 대형 브라우저 입력

동시 실행한 첫 대형 브라우저 시험은 25회 체크포인트에서 보호 기준으로 중단했다. 단독 재실행은 자연 GC 30회, 34.0초에 끝났다. 시작 시 JS 힙은 13.28MiB, 워밍업 후 19.21MiB, 10·25·30회에 65.02·73.25·78.31MiB, 자연 대기 후 78.42MiB였다. 50ms 이상 Long Task는 워밍업 후 2개, 종료 시 9개였다. 같은 실행에서 24개 그래프 Observer를 해제했고 편집기의 한 개가 남았다. 이 실행에는 자연 GC만 사용했다.

| RelOp | 횟수 | 입력 | SQL 분석 중앙값 ms | 계획 적용 중앙값 ms | 그래프 조작 중앙값 ms |
| --- | ---: | --- | ---: | ---: | ---: |
| 10 | 8 | 199,844자 SQL | 70.44 | 34.44 | 50.97 |
| 100 | 8 | 199,844자 SQL | 71.45 | 77.03 | 122.70 |
| 500 | 7 | 199,844자 SQL | 69.94 | 149.67 | 402.82 |
| 501 | 7 | 199,892자 프로시저 | 213.94 | 180.13 | 95.26 (한도 안내) |

프로시저 관계 그래프는 7회 단일 문장 범위로 열었다. 중앙값 49.55ms로 관측했고 닫힌 상태에서 다음 자료로 교체했다. 500노드 수치에는 노드 선택·확대·화면 맞춤이 포함된다. 13-B-9의 최초 표시 477ms와 별도 지표다. 원문 입력은 실제 붙여넣기 경로를 사용했고 API 요청에서 입력 문자열을 대조했다. 501노드에서는 목록으로 돌아갈 수 있었다.

## 백엔드 요청 및 메모리

기본 50회 자연·50회 진단 모드는 API 종료와 이어지는 정상 요청을 확인했다. 약 19MB의 전후 파일 비교를 추가한 시험은 첫 동시 실행 중 보호 기준에 도달해 중단했고, 단독 재실행은 자연 50회 47.3초와 진단 50회 52.0초로 완료했다. 다음 표는 대형 비교까지 포함한 단독 실행이다. 자연 표본의 힙·LOH·committed는 마지막 GC 때의 크기다. 같은 시점의 `GetTotalMemory(false)`는 별도 행에 기록했다.

| 지표 MiB | 워밍업 후 | 10회 | 25회 | 50회 | 최종 대기 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 자연 · 관리 힙 추정 | 112.66 | 201.89 | 271.53 | 197.40 | 197.61 |
| 자연 · 직전 GC 힙 | 78.32 | 183.19 | 161.86 | 247.99 | 247.99 |
| 자연 · 직전 GC LOH | 66.26 | 152.24 | 142.06 | 200.86 | 200.86 |
| 자연 · GC committed | 192.08 | 347.49 | 331.08 | 454.46 | 454.46 |
| 자연 · Working Set | 230.31 | 390.55 | 408.98 | 474.71 | 474.61 |
| 자연 · Private Bytes | 231.61 | 419.44 | 526.22 | 561.47 | 561.31 |
| 진단 GC 후 · 관리 힙 | 66.96 | 14.20 | 74.48 | 21.52 | 21.44 |
| 진단 GC 후 · LOH | 61.01 | 8.34 | 68.19 | 15.34 | 15.34 |
| 진단 GC 후 · POH | 1.06 | 1.19 | 1.37 | 1.47 | 1.37 |
| 진단 GC 후 · GC committed | 163.80 | 140.68 | 192.67 | 114.07 | 113.04 |
| 진단 GC 후 · Working Set | 193.76 | 223.72 | 269.75 | 210.59 | 209.91 |
| 진단 GC 후 · Private Bytes | 195.89 | 204.29 | 251.62 | 198.77 | 198.08 |

워밍업 뒤 누적 관리 할당량은 자연 26,813MiB, 진단 27,834MiB였다. 자연 GC 세대별 수는 569/263/170회, 정지 시간 합계는 1,510ms였다. 진단은 666/335/232회, 1,617ms로 진단 요청을 포함한다. 프로세스 누적 CPU는 각각 53.97초와 55.64초로 다중 스레드 사용을 합한 값이다. 자연 실행의 100ms 주기 471개 표본에서 관리 힙 추정 최고 312.83MiB, Working Set 최고 534.01MiB, Private Bytes 최고 590.20MiB를 관측했다. 진단 실행 518개 표본의 대응 최대치는 239.86·380.73·422.56MiB였다.

| 요청 | 요청량 | 자연 왕복 p50 ms | 요청 창 누적 할당량 p50 MiB |
| --- | ---: | ---: | ---: |
| SQL 1,088 진단 | 39,218B | 19.06 | 9.51 |
| 521문장 프로시저 | 200,394B | 63.99 | 32.32 |
| 500 RelOp 계획 | 386,700B | 13.73 | 5.07 |
| 동일 / 다른 주석 대형 Showplan | 각 9,504,447B | 67.48 / 62.14 | 각각 141.03 |
| 500 RelOp 전후 비교 | 415,690B | 11.30 | 5.89 |
| 대형 전후 파일 | 19,009,184B | 111.90 | 272.32 |
| 2,000객체 DDL / JSON | 134,922 / 1,607,315B | 39.59 / 35.76 | 24.52 / 14.81 |
| 스키마 평가 2,000객체 / 500개 넓은 표본 | 1,387,374 / 2,764,875B | 20.53 / 47.64 | 12.50 / 22.68 |
| 개선 SQL / 인덱스 초안 | 1,387,498 / 1,387,504B | 22.19 / 19.25 | 12.53 / 12.49 |
| 동일 객체 / 분산 인덱스 요약 | 1,627,615 / 1,628,664B | 81.28 / 24.53 | 150.10 / 17.22 |

대형 전후 파일은 모드당 10회, 단일 한도 근접 계획은 워밍업을 제외하고 모드당 50회였다. 동일 객체 인덱스 요약의 초기와 후기 5회 중앙값은 자연 111.24→79.14ms였고, 주석 교체 대형 XML은 61.86→66.35ms였다. 초기 캐시·JIT·GC 영향을 포함한다. 13-B-8의 요청 내부 인덱스 재사용은 유지됐고 이번 실행에서 같은 케이스별 응답 해시가 일치했다.

대형 전후 비교를 포함한 자연 실행에서 최종 OS 측정치가 워밍업보다 높았다. 진단 모드에서 관리 힙·LOH가 25회 일시 증가 후 낮아졌고 연속 상승은 관측되지 않았다. `dotnet-gcdump`와 `dotnet-dump`가 설치되어 있지 않아 .NET 개별 객체의 GC Root, 생존 객체 수, Kestrel 풀·네이티브 할당의 귀속은 미검증이다. Working Set 및 Private Bytes와 관리 힙을 별개로 판단한다.

## 오류 복구와 종료

- 대형 비교 포함 API의 모드별 완료 요청은 정상 758개, 예상 400 응답 62개, 예상 413 응답 10개다. 64KiB 전송 뒤 연결을 끊은 10개는 완료 요청과 따로 기록했다. 다음 정상 계획과 SQL 요청을 처리했다. 브라우저 혼합 30회는 498개 중 492개 완료·6개 취소, 혼합 50회는 820개 중 810개 완료·10개 취소였다. 이전 지연 응답의 최신 화면 덮어쓰기와 취소·교체 후 복구는 기존 Chrome 시나리오에 포함된다. 취소가 서버 파서 내부의 어느 지점에서 계산을 중단했는지는 측정하지 않았다.
- Chrome 기존 회귀에서 잘못된 SQL·XML, DTD·외부 엔터티, 10MiB 초과, 스키마 및 프로젝트 오류 후 유효한 입력, 생성 차단 및 그래프·보고서 재열기를 확인했다. 추가 탐침에서는 프로젝트 JSON 다운로드의 Blob URL 생성 실패를 한 번 주입했다. 오류를 표시한 이후 같은 화면에서 다시 내려받았고 URL이 해제됐다. 실제 디스크 용량 부족이나 브라우저 다운로드 위치 권한까지 사용한 검증은 아니다.
- 전용 Kestrel은 모드별 정상 종료 알림 및 종료 코드 0을 남겼고, stderr 0바이트와 루프백 연결 거부를 확인했다. 계측 PID 종료와 샘플 파일·스냅샷·계측 DLL의 파일 공유 없는 다시 열기를 확인했다. 최종 Chrome과 Windows 호스트 종료 후 별도 빌드의 API DLL과 EXE를 같은 방식으로 열었다. 테스트가 소유한 인스턴스만 관리했다. Windows 배포 패키징 전체 재현은 13-B-14에서 진행한다.
- Chrome harness는 외부 HTTP(S) 요청을 차단하고 예상치 못한 원격 요청 및 페이지 예외가 없는지 확인한다. 실제 업무 데이터, 원격 DB, SQL 또는 DDL 실행, 외부 AI API를 사용하지 않았다. 저장한 파일은 수치·응답 해시·합성 스냅샷이다. 완료한 반복의 다운로드에서 합성 SQL·Showplan 표식이 내보내지지 않았으며 Chrome API 로그에서 합성 표식을 찾지 못했다. 임시 계측·프로필·다운로드·덤프는 Git 작업 트리 밖에 있다.

## 후속 UI·UX 점검

- 360px·768px·1440px Chrome 회귀와 키보드 원문 이동, 스키마 확인·생성 차단·판단 보류, 501노드 목록 복귀, 프로젝트 교체·보고서 완료 신호를 13-B-11의 시작 경로로 사용한다. 최초 화면과 Monaco 준비, 파일 드롭·교체 중 상태와 키보드 포커스, 보고서 미리보기와 거부 후 복구 안내를 실제 조작 순서대로 이어서 확인한다.
- 대형 그래프 최초 표시, Monaco 초기 입력 준비, 큰 스키마의 교체 렌더링, 종합 화면 최초 표시 편차, Vite 대형 청크 경고, 표준 Windows 빌드와 패키징 잠금은 기존 백로그를 유지한다. 동일 규모라도 데이터가 다른 실제 사용 환경의 수시간·여러 탭 사용, 일반 창에서의 장기 DOM 추세와 네이티브 메모리는 미검증이다.

## 회귀 결과와 판정

| 검사 | 기존 고유 | 신규 고유 | 통과 | 실패 / 미실행 |
| --- | ---: | ---: | ---: | ---: |
| xUnit Release | 1,154 | 0 | 1,154 | 0 / 0 |
| Vitest | 293 | 1 | 294 | 0 / 0 |
| Chrome E2E, 공개 계획 포함 | 79 | 0 | 79 | 0 / 0 |
| Windows 로컬 호스트, 별도 Release 빌드 | 4 | 0 | 4 | 0 / 0 |
| 합계 | 1,530 | 1 | 1,531 | 0 / 0 |

.NET Core·API·테스트 Release와 Windows 호스트 모드 Release 빌드, TypeScript 검사, Vite 배포 빌드를 통과했다. Vite 500kB 경고는 남는다. 혼합 30·50회, 대형 30회, 세 최소 재현과 별도 파일 선택 대조·다운로드 복구는 반복 계측 결과이며 고유 테스트 집계에 합산하지 않았다.

기존 앱 상태의 불필요한 지속 참조를 수정했다. 최종 Chrome 대조에서는 25→50회 분리 DOM 수가 일정했고 대형 API의 진단 GC 후 힙·LOH는 지속 상승하지 않았다. 관리 힙 외 메모리 귀속과 실제 다중 탭·수시간 작업은 따로 확인할 범위다. 이번 입력과 반복 범위에서 Phase 13-B-11로 넘길 수 있다.

## 원시 자료와 재현

수치는 로컬 작업 루트의 Git 제외 디렉터리 `.phase2-tools`에 둔다. 이름에 브랜치와 모드를 지정해 기준·수정본을 별도로 저장한다. 파일에 들어 있는 UTC 시각을 실행 구분에 사용한다. 진단 자료는 합성 데이터 또는 기존 공개 계획 검증용 프로필에서만 수집한다.

| 자료 | 로컬 파일 패턴 |
| --- | --- |
| 자연·진단 혼합 | `phase13b10-browser-before.json`, `phase13b10-browser-b9-diagnostic.json`, `phase13b10-browser-final-{natural,diagnostic}.json` |
| 대형 브라우저와 도구 대조 | `phase13b10-browser-stress-isolated.json`, `phase13b10-console-probe.json`, `phase13b10-file-event-control.json` |
| 최소 재현 및 복구 | `phase13b10-*-before.json`, `phase13b10-*-retention-final.json`, `phase13b10-retention-final.json`, `phase13b10-*-path-final.json`, `phase13b10-download-recovery.json` |
| API | `phase13b10-api-paired-{natural,diagnostic}.json` 및 대응하는 `.jsonl` |
| 회귀 | `phase13b10-{xunit,vitest-final,chrome-final,windows-final,vite-final}.log` |

```powershell
# 저장소의 기준 또는 수정 빌드에서 실행
$env:SQL_TUNING_DOTNET = '<dotnet.exe>'
$env:SQL_TUNING_E2E_API_DLL = '<Release SqlTuningLab.Api.dll>'
$env:SQL_TUNING_BENCH_PROCEDURE = '<합성 521문장 SQL>'
node frontend/e2e/measure-memory-stability.mjs '<Vite 배포 디렉터리>' '<local-output.json>' natural 30 mixed
node frontend/e2e/measure-memory-stability.mjs '<Vite 배포 디렉터리>' '<local-stress.json>' natural 30 stress
$env:SQL_TUNING_MEMORY_SNAPSHOTS = '0,25,50'
node frontend/e2e/measure-memory-stability.mjs '<Vite 배포 디렉터리>' '<local-diagnostic.json>' diagnostic 50 mixed
$env:SQL_TUNING_MEMORY_FILE_EVENTS = '1'
node frontend/e2e/measure-memory-stability.mjs '<Vite 배포 디렉터리>' '<local-file-event-control.json>' diagnostic 50 mixed
Remove-Item Env:SQL_TUNING_MEMORY_FILE_EVENTS
$env:SQL_TUNING_MEMORY_SNAPSHOTS = '1'
$env:SQL_TUNING_MEMORY_EXPECT_RELEASE = '1'
node frontend/e2e/measure-memory-stability.mjs '<수정 배포 디렉터리>' '<local-retention.json>' diagnostic 1 retention
node frontend/e2e/inspect-memory-snapshot.mjs '<local-retention.json.1.heapsnapshot>' 'B10 1 '

dotnet build scripts/memory-performance/MemoryProbe.csproj -c Release -o '<local-probe>'
node frontend/e2e/measure-backend-memory.mjs '<Release SqlTuningLab.Api.dll>' '<local-probe/MemoryProbe.dll>' '<13-B-8 fixture 디렉터리>' '<local-api.json>' natural 50
node frontend/e2e/measure-backend-memory.mjs '<Release SqlTuningLab.Api.dll>' '<local-probe/MemoryProbe.dll>' '<13-B-8 fixture 디렉터리>' '<local-api-gc.json>' diagnostic 50
```

범위 재현에는 `index-retention`과 `integrated-index-retention`도 지정한다. 기준 빌드에서는 `SQL_TUNING_MEMORY_EXPECT_RELEASE`를 해제하고 남은 객체를 관찰한다. 자동화된 단정은 고유 테스트 집계에 포함하지 않는다. 전후 API fixture를 만드는 절차는 13-B-8 문서에 있다. [API fixture 준비](backend-performance-final-validation.md#측정-방법과-재현)
