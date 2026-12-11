# Phase 13-B 결함 및 검증 백로그

13-B-1 기준점은 `2994e83`이다. 13-B-2의 SQL008, 13-B-3의 개선 SQL, 13-B-4의 실행계획과 병목 검증 결과를 반영했다. **Confirmed**는 재현했거나 소스로 명확히 확인한 항목, 또는 출처를 밝힌 기존 재현 기록이다. **Suspected**는 추가 검증이 필요한 가설, **Limitation**은 의도된 범위, **NotVerified**는 확인 결과가 없는 항목이다. P0는 안전·보안 및 심각한 결과 의미 변경, P1은 잘못된 분석·차단·상태, P2는 성능·메모리·일반 오류, P3는 사용성·문서다. 후속 조치 상태는 각 행에 표시한다.

## 확인된 결함과 환경 증상

| ID | 영역 · 상태 · 중요도 | 관측과 재현 | 영향 | 후속 단계 · 완료 |
| --- | --- | --- | --- | --- |
| B1-01 | 종합 검토 상태 · Confirmed · P1 | SQL002 상태를 검토 중으로 지정하고 문장 연결을 해제한 다음 같은 Statement를 다시 연결했다. 기준 Chrome의 `reviewing → unreviewed → reviewing`을 수정했다. [재현](integrated-analysis-final-validation.md#확인-결함과-수정-전후) | 새 연결에 이전 상태가 돌아오지 않고 독립 SQL001 검토는 유지된다. | 13-B-7 · 수정 및 검증 완료 |
| B1-02 | 변경 범위 관계 UI · Confirmed · P3 | NULL 선택 조건 및 YEAR·MONTH 조합에서 SQL011의 두 편집 관계가 같은 SQL002 대상으로 가는 버튼을 두 개 만들었다. [재현](integrated-analysis-final-validation.md#확인-결함과-수정-전후) | 두 편집 근거와 위치를 유지하며 이동 버튼을 목적지별로 표시한다. | 13-B-7 · 수정 및 검증 완료 |
| B1-03 | 겹침 제한 집계 · Confirmed · P2 | 모델의 동시 겹침 36개에서 가능한 630쌍 중 624쌍을 검사했지만 보류 6쌍을 3쌍으로 집계했다. [재현](integrated-analysis-final-validation.md#확인-결함과-수정-전후) | 모델과 Chrome 합성 응답에서 검사·겹침·보류 수를 분리해 검증했다. 실제 SQL 파서의 동시 겹침 규모는 별개다. | 13-B-7 · 수정 및 검증 완료 |
| B1-08 | 이전 자료 참조 · Confirmed · P2 | 닫힌 종합 검토의 진행 기록과 이전 스키마 평가·인덱스 요약·평가 기록이 교체된 데이터를 잡고 있었다. Chrome의 세 최소 재현에서 강한 참조를 추적하고 수정 후 동일 객체 태그가 사라짐을 확인했다. [재현과 참조 경로](memory-stability-final-validation.md#확인한-잔류와-수정) | 자료 교체 후 불필요한 이전 분석 참조를 해제하고, 현재 기록과 상태 무효화를 검증했다. | 13-B-10 · 수정 및 검증 완료 |
| B11-01 | 시작·탐색 · Confirmed · P2 | 최초 화면에 선택 자료 안내와 주요 영역 이동이 없었다. [Chrome 기준과 수정](ui-ux-final-validation.md#확인된-문제와-개선) | SQL만 분석하는 방법과 영역별 바로가기를 상단에서 확인할 수 있다. | 13-B-11 · 수정 및 검증 완료 |
| B11-02 | 종합 검토 접근 · Confirmed · P2 | 360px에서 기본 필터 앞에 상세 필터가 함께 노출됐고 Enter로 검토 항목을 열면 포커스가 목록에 남았다. [Chrome 기준과 수정](ui-ux-final-validation.md#확인된-문제와-개선) | 상세 필터는 접고, 상세와 이전 선택 행 사이를 키보드로 이동할 수 있다. | 13-B-11 · 수정 및 검증 완료 |
| B11-03 | 보고서 실패·포커스 · Confirmed · P1 | 다운로드 준비 예외를 주입하자 보고서에서 재시도 안내가 없었다. 미리보기 열기와 프로젝트 저장·교체의 키보드 초점도 점검했다. [Chrome 기준과 수정](ui-ux-final-validation.md#확인된-문제와-개선) | 미리보기 확인 상태를 유지하고 재시도할 수 있으며 저장·교체 버튼으로 포커스를 돌린다. | 13-B-11 · 수정 및 검증 완료 |
| B11-04 | 파일 교체 실패 안내 · Confirmed · P2 | 스키마 교체 거부 시 이전 스키마가 남는다는 안내가 없었고, 실행계획 실패 시 재선택과 현재 범위를 확인하기 어려웠다. [Chrome 기준과 수정](ui-ux-final-validation.md#확인된-문제와-개선) | 기존 자료의 범위와 복구 작업을 오류에 표시한다. | 13-B-11 · 수정 및 검증 완료 |
| B7-01 | 종합 소유와 이동 · Confirmed · P1 | 현재 계획에 없는 대상 링크를 확인 상태로 표시했고, 소속이 다른 PLAN 진단에 현재 범위의 이동을 제공했다. [재현](integrated-analysis-final-validation.md#추가로-확인한-통합-결함) | 원본 진단 수를 보존하며 소유권을 판단하거나 이동할 수 없는 근거를 보류한다. | 13-B-7 · 수정 및 검증 완료 |
| B7-02 | 런타임 지표 누락 · Confirmed · P2 | 종합 화면에서 스캔 종료 집계 및 원본 작업자 스캔 수가 누락됐다. [재현](integrated-analysis-final-validation.md#추가로-확인한-통합-결함) | 두 값과 적용 범위를 보존한다. | 13-B-7 · 수정 및 검증 완료 |
| B7-03 | 인덱스 환경 대기 · Confirmed · P2 | 환경 확인 대기를 생성 차단으로 집계했다. [재현](integrated-analysis-final-validation.md#추가로-확인한-통합-결함) | 선행 확인이 필요한 상태와 명시적 차단을 분리한다. | 13-B-7 · 수정 및 검증 완료 |
| B7-04 | SQL 오류 상태 · Confirmed · P2 | 구문 오류 시 종합 화면의 SQL 상태가 일부 분석으로 표시됐다. [재현](integrated-analysis-final-validation.md#추가로-확인한-통합-결함) | 오류를 표시하고 유효한 별도 실행계획 근거와 최신 응답을 유지한다. | 13-B-7 · 수정 및 검증 완료 |
| B1-04 | 번들 크기 · Confirmed · P2 | 13-A 빌드 로그에 Vite 500kB 경고와 약 3,817kB 진입 JS 청크가 남았다. 13-B-9에서 같은 잠금 파일·패키지 설정으로 빌드하고 Chrome Coverage와 초기 로드 추적을 대조한다. [Vite 설정](../../frontend/vite.config.ts) | 초기 읽기·파싱 비용이 늘 수 있다. 이번에는 번들 분할이나 로드 시간을 재측정하지 않았다. | 13-B-9 · 미완료 |
| B1-05 | 그래프와 반복 렌더링 · Confirmed · P2 | 13-A에서 500노드 직접 열기 412ms, 종합 상세에서 이동 336ms 중앙값을 기록했다. 10-C는 최초 그래프 이동에서 100ms 목표를 초과했다. 13-A 기준선에서는 같은 탭의 대량 반복 입력이 오래 응답하지 않아 표본별 새 컨텍스트로 전환했다. [측정 조건](integrated-tuning-analysis-design.md#성능-측정) · [그래프 제한](../../frontend/src/components/ExecutionPlanGraph.tsx#L207) | 대형 그래프 처음 열기와 반복 전환의 대기. 레이아웃·DOM·Monaco·입력 단계 중 주된 원인은 미확인이다. | 13-B-9, 13-B-10 · 미완료 |
| B1-06 | Windows 테스트 실행 조건 · Confirmed · P2 | 13-A의 Node 20.20.2 전체 호스트 검증에서 테스트 04의 종료 코드가 `null`이었고 Node 24에서는 코드 1을 포함해 4건이 통과했다. 이번 동일 13-A EXE 복제본의 누락 자산 직접 프로브는 Node 20.13.1과 24.22.3 각 3회에서 7초 이내 정상 실패 처리됐다. 20.20.2 전체 하네스 조건을 다시 비교한다. [테스트 04](../../frontend/e2e/windows-package.mjs#L150) · [패키지 시작 검사](../../backend/SqlTuningLab.Api/WindowsLocalPackage.cs#L16) | 기존 관측은 테스트 실행 환경에 한정된다. 패키지가 Node 20 때문에 실패한다고 판정할 근거는 부족하다. | 13-B-13, 13-B-14 · 미완료 |
| B2-01 | SQL008 반복 형변환 · Confirmed · P1 | 두 CAST 바깥 괄호에 서로 다른 Collation을 지정한 Golden `B2-008-2`에서 기대 0건, 수정 전 1건을 재현했다. ScriptDom은 Collation을 괄호 노드에 기록한다. 해당 괄호가 직접 감싼 변환을 반복 그룹에서 제외했다. [재현 SQL 및 집중 회귀](static-sql-final-validation.md#b2-01-sql008-괄호에-붙은-collation) | 서로 다른 비교식의 변환을 같은 반복으로 표시했다. 수정 후 동일 표본은 0건이고 기존 변환 회귀를 통과했다. | 13-B-2 · 수정 및 검증 완료 |
| B3-01 | SQL004 부분 스키마의 NULL · Confirmed · P0 | 한쪽의 NULL 허용이 알려져도 반대쪽이 바인딩되지 않으면 기존 생성 단계에서 미확인으로 떨어졌다. 안·밖 두 Golden과 클라이언트 평가를 조작한 서버 요청을 검사했다. [재현 및 검증](rewrite-safety-final-validation.md#발견한-결함과-수정-전후) | NULL이나 빈 집합에서 결과 행이 달라질 수 있는 조건부 초안 2건을 서버가 차단한다. | 13-B-3 · 수정 및 검증 완료 |
| B3-02 | SQL002·009 별칭 자료형 · Confirmed · P1 | DDL이 별칭형을 명시하고 기반형을 기록하지 않은 2건에서 미확인으로 분류해 초안을 생성했다. 알려진 별칭 자료형은 불충족으로 판정한다. [재현 및 검증](rewrite-safety-final-validation.md#발견한-결함과-수정-전후) | 지원하지 않는 자료형에서 날짜 변환이나 NULL 대체 비교 초안 2건을 서버가 차단한다. | 13-B-3 · 수정 및 검증 완료 |
| B3-03 | SQL004 상관 별칭 가림 · Confirmed · P0 | `Café/Cafe`, `A/Ａ` 별칭이 기존 코드에서 모두 후보가 됐다. 악센트·폭·가나에 따른 가림 가능성을 보수적으로 검사한다. [재현 및 검증](rewrite-safety-final-validation.md#발견한-결함과-수정-전후) | 상관식의 참조 대상이 달라질 수 있는 구조 2건을 생성 전에 보류한다. 실제 Collation별 바인딩은 별도 검증 대상이다. | 13-B-3 · 수정 및 검증 완료 |
| B4-01 | Worker 중복 · Confirmed · P1 | 같은 BrickId와 Thread가 반복된 합성 입력에서 합계가 산출됐다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | 원시 Worker 행과 구분해 합계를 보류한다. | 13-B-4 · 수정 및 검증 완료 |
| B4-02 | PLAN003 경계 · Confirmed · P1 | 2⁵³ 인접 실측 조합의 IEEE 754 반올림 때문에 임계값 양쪽의 일부 값이 같은 경고로 표시됐다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | 십진 교차 곱을 사용해 10과 0.1의 경계를 구분한다. | 13-B-4 · 수정 및 검증 완료 |
| B4-03 | 완료 근거와 분모 · Confirmed · P1 | 완료 근거가 불충분한 루트의 자식에서 PLAN003, 스캔 종료 누락·진행에서 Lookup 평균 또는 전후 차이가 표시됐다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | 비교 조건을 만족할 때 파생값을 사용하고, 미완료·미기록은 보류로 표시한다. | 13-B-4 · 수정 및 검증 완료 |
| B4-04 | 경고 소유와 런타임 요약 · Confirmed · P1 | 커서의 두 QueryPlan에 같은 NodeId가 있는 경우 원시 경고가 구분되지 않았다. 시간만 기록된 계획은 런타임 없음으로 표시됐다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | 경고의 QueryPlan·RelOp 소유와 실제 시간 관측 여부를 표현한다. | 13-B-4 · 수정 및 검증 완료 |
| B4-05 | 전후 및 SSMS 범위 · Confirmed · P1 | 동명 객체의 서버 범위가 생략되거나 이전 계획의 연산자 객체가 동일 키로 새 계획에 들어갔다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | 대상 서버 범위와 현재 계획의 실제 선택을 확인한다. | 13-B-4 · 수정 및 검증 완료 |
| B4-06 | 실제 스캔 카운터 · Confirmed · P2 | XSD에 있는 ActualScans 원본이 사용자 경로에서 누락됐다. [재현](execution-plan-final-validation.md#결함과-동일-입력-재현) | Worker별 실제 스캔을 십진 문자열로 보존하고 실행·스캔 종료 횟수와 구분한다. | 13-B-4 · 수정 및 검증 완료 |
| B5-01 | 식별자·별칭 가림 · Confirmed · P1 | 악센트·폭·가나 변형과 정확히 일치하는 표기가 함께 있을 때 하나로 바인딩됐다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 잠재 충돌을 감지하고 명확한 단독 판정을 보류한다. | 13-B-5 · 수정 및 검증 완료 |
| B5-02 | Query Block 유효 범위 · Confirmed · P1 | 로컬 목록의 부족, 명시적·암시적 외부 참조, APPLY의 후행 입력을 같은 범위로 취급할 수 있었다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 로컬·외부와 APPLY 왼쪽 입력의 허용 범위를 확인한다. | 13-B-5 · 수정 및 검증 완료 |
| B5-03 | DDL 변경 이후 정의 · Confirmed · P1 | 모호한 ALTER·DROP 대상이나 충돌 후 ALTER에서 오래된 정의가 남거나 충돌이 약해졌다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 영향 범위에 부분 확인을 적용하고 기존의 확정 충돌을 보존한다. | 13-B-5 · 수정 및 검증 완료 |
| B5-04 | DB 및 기본 Schema 범위 · Confirmed · P1 | 다른 DB의 생략 Schema에 현재 기본값을 적용했다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 현재 입력 문맥에만 기본 Schema와 DB 미지정 DDL을 적용한다. | 13-B-5 · 수정 및 검증 완료 |
| B5-05 | 카탈로그의 자료형·PK 모순 · Confirmed · P1 | false 별칭 표시와 자료형 불일치, nullable PK 모순을 받았다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 합성 JSON을 거부하고 마지막 정상 스냅샷을 보존한다. | 13-B-5 · 수정 및 검증 완료 |
| B5-06 | DDL 별칭 및 저장 길이 · Confirmed · P1 | 범위 밖 float 정밀도를 수용했고, 스칼라 별칭 선언 때문에 테이블 정보가 부분 확인으로 내려갔다. [재현](schema-analysis-final-validation.md#수정-전후-동일-반례) | 잘못된 선언을 거부하고 알려진 별칭형의 기본형 전용 생성을 차단한다. | 13-B-5 · 수정 및 검증 완료 |
| B6-01 | Missing Index 소유·ColumnId · Confirmed · P1 | 예외 Server 속성 또는 목표 안의 모순된 ID를 정상 제안으로 해석했다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 접근 근거, 생성 및 스키마 비교에서 충돌을 보류한다. | 13-B-6 · 수정 및 검증 완료 |
| B6-02 | 인덱스 구성·상태 · Confirmed · P1 | 가용성 미기록 및 모순된 클러스터형 기록을 비교 근거에 사용하고 접두부의 INCLUDE 차이를 제공하지 않았다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 가용성, 순서, 명시적 보유 컬럼과 Row Locator 참고를 구분한다. | 13-B-6 · 수정 및 검증 완료 |
| B6-03 | 비교 쌍 분모 · Confirmed · P2 | 비교 대상 외 쌍이 자원 한도로 보류한 수에 포함됐다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 가능한 쌍, 비교 대상 외, 실제 검토와 한도 보류를 분리한다. | 13-B-6 · 수정 및 검증 완료 |
| B6-04 | 초안 자료형 및 식별자 · Confirmed · P1 | 확인된 고정폭 한도와 XML Key 제한을 미확인으로 낮추거나 Collation 식별자 충돌에서 초안을 만들었다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 확인된 한도·지원 자료형 및 이름 충돌에 따라 생성을 보류한다. | 13-B-6 · 수정 및 검증 완료 |
| B6-05 | 프로시저 DML 대상 · Confirmed · P1 | Collation 변형 별칭과 READONLY 테이블 매개변수를 확인된 쓰기 대상으로 연결했다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 원문 상 쓰기 위치는 유지하고 확인된 쓰기 그래프 연결은 보류한다. | 13-B-6 · 수정 및 검증 완료 |
| B6-06 | 임시 객체 수명 및 UPDATE · Confirmed · P1 | 재생성·호출·종료·롤백·대체 분기를 건너 반복 근거를 합쳤고 첫 선언 컬럼을 그대로 표시했다. [재현](index-and-procedure-final-validation.md#수정-전후-동일-반례) | 안전을 판단할 수 있는 범위의 구조적 후보만 표시한다. | 13-B-6 · 수정 및 검증 완료 |

B1-01은 `SELECT Id FROM dbo.T WHERE YEAR(D)=2026;`과 기존 [합성 계획 생성기](../../frontend/e2e/schema-workflow.mjs)의 `schemaPlan()`으로 재현했다. B1-02는 아래 SQL을 앱에 입력하고 종합 목록의 SQL011 상세를 연다. 두 관계 버튼 모두 같은 SQL002 항목으로 이동한다.

```sql
SELECT T.Id
FROM dbo.Sample AS T
WHERE (T.Id = @p OR @p IS NULL)
  AND (YEAR(T.Stamp) = 2026 AND MONTH(T.Stamp) = 12);
```

## 의심 항목

| ID | 영역 · 상태 · 중요도 | 관측과 추가 확인 방법 | 예상 영향 | 후속 단계 · 완료 |
| --- | --- | --- | --- | --- |
| B1-07 | 스키마 크기와 화면 교체 · Suspected · P2 | 2,000객체 합성 요청은 약 1.39MB였으며 본문 처리 및 DTO 역직렬화가 검증·바인딩보다 큰 비용을 차지했다. 스키마 교체의 React·브라우저 비용은 이어서 분리한다. [13-B-8 계측](backend-performance-final-validation.md#스키마개선-sql과-인덱스) | 큰 스키마를 반복 교체할 때 모델 계산과 화면 표시 시간이 남아 있다. | 13-B-9 · 화면 단계 미분리 |
| B1-09 | 실측과 계획 연결 상태 · Suspected · P1 | 13-B-4는 이전 연산자 참조를 B4-05에서 수정했다. 계획 연결 `stale`과 SSMS 회차 자체의 비교 여부를 별도로 검증했다. 종합 요약·보고서에서 범위가 사용자에게 충분히 명확한지는 후속 점검한다. [SSMS 검증](execution-plan-final-validation.md#ssms-연결과-출력) | 사용자 확인 SSMS 차이가 현재 계획의 성능 효과로 오인될 수 있다. 독립 SSMS 비교 유지 정책의 오류는 확인하지 않았다. | 13-B-7, 13-B-11 · 미완료 |
| B7-05 | 종합 모델 계산 시간 · Confirmed · P2 | 13-B-9 교차 실험에서 반복된 지표·Worker 근거를 한 번 구성해 PLAN 정규화·그룹화 중앙값을 19.99→13.75ms로 줄였다. 화면 단계는 별도 분포로 기록했다. [모델 측정](frontend-performance-final-validation.md#종합-모델과-관계) | 동일한 근거·행동·검토 관계를 유지했다. | 13-B-9 · 모델 개선 확인 |

## 측정으로 확인한 성능 항목

| ID | 영역 · 상태 · 중요도 | 확인 결과 | 영향 | 후속 단계 · 완료 |
| --- | --- | --- | --- | --- |
| B8-01 | 스키마 데이터 검증 · Confirmed · P2 | 문자와 Rune의 임시 열거 및 중복 순회를 줄였다. 2,000객체 검증의 회당 할당은 2,402,992→1,378,800바이트였다. 전체 평가 왕복의 변화 방향은 반복 실험마다 달랐다. [수정 전후](backend-performance-final-validation.md#최적화-판단) | 스키마를 받는 평가·생성 경로의 검증 비용을 줄이고 응답 해시를 보존했다. | 13-B-8 · 검증 완료 |
| B8-02 | 대형 Showplan XML · Confirmed · P2 | 9.5MB 주석 합성 표본에서 파서가 약 114MB/회 할당했다. 500 RelOp 표본에서 XML 한도 검사와 DOM 두 구간의 기준 p50은 3.50/5.82ms였다. [Showplan 계측](backend-performance-final-validation.md#showplan비교) | 경계 입력에서 일시 메모리가 증가한다. XML 보안 한도와 출력 동일성을 보존해야 한다. | 후속 파싱 검토 · 한도 유지 |
| B8-03 | 동일 객체 인덱스 요약 · Confirmed · P2 | 한 요청에서 기존 인덱스 구성을 객체별로 한 번 정규화했다. 후보 500개·기존 인덱스 500개에서 독립 API p50 142.43→86.38ms, 코어 회당 할당 약 326→145MB였다. [인덱스 계측](backend-performance-final-validation.md#스키마개선-sql과-인덱스) | 47개 응답 원문과 대상별 관계·요약 범위가 유지됐다. | 13-B-8 · 검증 완료 |
| B9-01 | 실행계획 연산자 선택 · Confirmed · P2 | 선택 시 변경된 버튼에 렌더링을 집중하자 500노드 선택의 스크립트 p50이 11.33→3.57ms로 줄었다. 두 프레임까지 포함한 화면 시간은 비슷했다. [그래프 계측](frontend-performance-final-validation.md#실행계획-그래프) | 많은 연산자의 불필요한 React 작업을 줄였다. | 13-B-9 · 검증 완료 |
| B9-02 | 대형 그래프 최초 표시 · Confirmed · P2 | 동일 연결선의 SVG 경로를 묶어 500노드 그래프 하위 DOM을 5,501→5,003개로 줄였다. 13-B-11의 반복 열기에서는 DOM 5,003개, 기준 211.71ms와 수정 237.22ms를 관측했다. [최초 표시](frontend-performance-final-validation.md#실행계획-그래프) · [반복 계측](ui-ux-final-validation.md#성능-및-메모리-회귀) | 큰 계획의 주 스레드와 그리기 비용이 남는다. | 반복 열기와 해제 측정 완료 · 최초 표시 비용 미완료 |

## 13-B-12 로컬 보안 및 입력 보호

| ID | 영역 · 상태 · 중요도 | 확인 결과 | 후속 단계 · 완료 |
| --- | --- | --- | --- |
| B12-01 | 제품 API 캐시 · Confirmed · P2 | 응답 캐시 금지 헤더가 없었다. 성공과 오류에 `Cache-Control: no-store`를 설정했다. | 13-B-12 · 수정 |
| B12-02 | 다운로드 자원 · Confirmed · P2 | 링크 준비 실패로 Object URL 해제가 누락될 수 있었다. 실패 경로까지 정리 범위를 넓혔다. | 13-B-12 · 수정 |
| B12-03 | 입력 JSON 계약 · Confirmed · P2 | SQL 분석과 레거시 인덱스 입력의 중복·지원하지 않는 속성을 거부하고 미지원 인코딩의 오류를 정리했다. | 13-B-12 · 수정 |
| B12-04 | DDL 끝 공백 · Confirmed · P2 | 제품 포맷 내 DDL이 끝 공백으로 999,999자일 때 30초 내 응답하지 않았다. 원래 크기를 먼저 검사하고 파서에 전달하는 마지막 공백·탭만 줄였다. 같은 입력이 21ms, 정확히 100만 자가 28ms에 응답했다. | 13-B-12 · 수정 |
| B12-05 | 최종 패키지 런타임 · NotVerified · P0 | 로컬 격리 환경의 .NET·ASP.NET Core 10.0.16과 SDK 10.0.405를 검증했다. self-contained 배포본에 포함될 실제 버전과 ZIP 구성을 확인한다. | 13-B-14 · 대기 |

[보안 검증 및 결함별 회귀](security-final-validation.md)

## 의도된 지원 제한

| ID | 영역 · 상태 · 중요도 | 범위와 확인할 경계 | 영향 | 후속 단계 · 완료 |
| --- | --- | --- | --- | --- |
| B1-10 | 정적 SQL · Limitation · P1 | `TSql160Parser`와 지원 AST 문맥으로 진단한다. 동적 문자열·미지원 구문·불명확한 범위를 자동 추론하지 않는다. 다중 배치, 중첩 문장, 인용·Unicode, 미지원의 무진단 정책을 독립 대조한다. [파서 및 진단 등록](../../backend/SqlTuningLab.Core/SqlAnalyzer.cs) | 지원 경계 밖에서 진단을 놓칠 수 있다. 같은 토큰이 다른 범위에 오탐되는지는 별도 검증한다. | 13-B-2 · 미완료 |
| B1-11 | Showplan·병목 · Limitation · P1 | 작업자 값 누락, 비교 조건이 다른 시간 기록, 미확인 QueryPlan은 집계 또는 순위를 보류한다. 13-B-4에서 공개 및 합성 표본의 경계와 보류를 확인했다. [실행계획 최종 검증](execution-plan-final-validation.md) | 추정 또는 부분 카운터만으로 운영 병목을 확정할 수 없다. | 13-B-4 · 제한 유지 |
| B1-12 | 바인딩·구조·인덱스 · Limitation · P1 | 13-B-5에서 동일명·별칭·OUTER JOIN·APPLY와 직접 바인딩의 보류를 검증했다. View·Synonym·동적 정의와 수집 시점·권한은 추정하지 않는다. 기존 인덱스 구성과 프로시저 흐름은 13-B-6에서 확인한다. [스키마 검증](schema-analysis-final-validation.md) | 근거가 부족한 대상은 조건부 검토에 남는다. 실제 정의 및 워크로드 측정이 필요하다. | 13-B-6 · 제한 유지 |
| B1-13 | 그래프·복원 · Limitation · P3 | 500노드 초과 그래프는 목록·계층에 남고, 프로젝트 복원은 이전 요약과 허용된 기록을 읽는다. 한도 경계와 원문 재입력·구버전 JSON 안내를 검증한다. [그래프](../../frontend/src/components/ExecutionPlanGraph.tsx#L207) · [프로젝트 검사](../../frontend/src/project/localProject.ts) | 큰 계획에서 시각 이동 방식이 바뀌며, 현재 초안 생성을 위해 원본과 스키마를 다시 제공해야 한다. | 13-B-9, 13-B-11, 13-B-13 · 미완료 |
| B3-04 | 별칭 Collation과 stateless 생성 · Limitation · P1 | SQL004 별칭 비교는 가림 가능성이 있는 형태를 보류한다. 서버는 제출된 원문·스키마·범위를 재평가하고, 브라우저는 다른 작업 상태의 지연 응답을 무효화한다. [서버 및 스키마 경계](rewrite-safety-final-validation.md#스키마-전제조건과-서버-재검증) | 일부 Collation에서는 적용 가능한 후보도 보류될 수 있다. 제출 자료의 운영 서버 최신성이나 브라우저의 현재 상태는 서버 자체에서 증명할 수 없다. | 13-B-5, 13-B-12 · 제한 유지 |
| B1-16 | 수명 관리 · Limitation · P2 | 브라우저 혼합 30회 자연·50회 진단 GC 및 대형 30회에서 모델·Worker·Observer를 확인했다. 혼합 진단에서는 URL 153개 전부를 해제했고, 파일 선택 방식 대조에서 25→50회의 분리 native DOM은 1,150개로 일정했다. [메모리 검증](memory-stability-final-validation.md#브라우저와-다운로드) | 다른 Chrome 버전과 다중 탭·수시간 사용의 잔류량은 별도 확인 범위다. | 13-B-10 · 지정 반복 범위 검증 |

## 미검증 항목

| ID | 영역 · 상태 · 중요도 | 확인 방법 | 예상 영향 | 후속 단계 · 완료 |
| --- | --- | --- | --- | --- |
| B1-14 | 개선 SQL의 실제 의미 · NotVerified · P0 | 13-B-3은 기존 54개와 신규 127개 Golden 및 63개 제한 모델을 검증했다. 실제 SQL Server에서 값·결과 집합·형변환 오류·코드페이지·식별자 Collation·SET 세션 옵션·SQL011 후속 실행 문맥은 미검증이다. [의미 검증 범위](rewrite-safety-final-validation.md#독립-논리-모델과-실제-환경-한계) | 조건 확인 없이 채택하면 결과 행·오류·변환 동작이 바뀔 수 있다. 알려진 생성 차단 결함은 B3-01~03에 기록했다. | 13-B-5 오프라인 바인딩, 실제 DB는 별도 승인된 검증 · 미완료 |
| B1-15 | 최종 로컬 보안 · NotVerified · P0 | Windows 제품 호스트의 접근, 입력 경계, 생성 차단, 출력·로그·저장소를 합성 자료로 확인했다. 최종 회귀와 self-contained EXE 재검증이 남았다. [최종 보안 검증](security-final-validation.md) | 최종 산출물에서 같은 로컬 접근과 원문 보호 정책을 확인해야 한다. | 13-B-12 제품 호스트 검증 완료 · 13-B-13, 13-B-14 대기 |
| B1-17 | 최종 회귀와 패키지 · NotVerified · P2 | 기준점의 전체 xUnit·Vitest·Chrome·Windows 회귀, 새 EXE 빌드, 한글·공백 경로와 포트 해제를 같은 조건에서 다시 검증한다. [검증 명령](../../README.md#자동-chrome-e2e) · [Windows 빌드](../../scripts/build-windows.ps1) | 13-B-1의 집중 검증 결과는 전체 회귀나 새 배포본에 대한 보증 범위를 갖지 않는다. | 13-B-13, 13-B-14 · 미완료 |
| B4-07 | SQL Server 2025 XSD 및 운영 수집 · NotVerified · P1 | 공식 목록은 2022 RTM까지 확인했다. 실제 엔진의 17.x 수집 조건, 전체 속성, SSMS와의 직접 대조는 미검증이다. [버전과 표본](execution-plan-final-validation.md#공식-스키마와-런타임-정의) | 공개·합성 표본 결과를 17.x 전체나 운영 병목 개선으로 일반화할 수 없다. | 공식 스키마 또는 별도 검증 자료 확보 시 · 미완료 |
| B5-07 | 실제 카탈로그·Collation · NotVerified · P1 | 카탈로그 추출 SQL은 읽기 전용 AST와 합성 JSON으로 대조했다. 서버 버전·권한별 출력, 대용량 SSMS 저장 및 Collation의 실제 식별자 해석은 미검증이다. [카탈로그 검증](schema-analysis-final-validation.md#메타데이터-추출과-환경-범위) | 불완전한 자료를 운영 DB의 전체 정의로 해석할 수 없다. | 별도 승인된 실제 환경 검증 · 미완료 |

## 검토한 경계와 관측 범위

- **정적 SQL 및 생성** · 규칙 방문자, 구문 오류 진입점, 후보 범위 재탐색, 스키마 바인딩·NULL 확장, 차단 및 생성 후 AST 확인을 살폈다. 집중 회귀에서 기존 차단의 실패를 관측하지 않았다. SQL 전체의 의미 동등성은 미검증이다. [SQL 분석기](../../backend/SqlTuningLab.Core/SqlAnalyzer.cs) · [후보 요청](../../backend/SqlTuningLab.Api/RewriteEndpoint.cs) · [전제조건 평가](../../backend/SqlTuningLab.Core/Schema/SchemaEvaluation.cs)
- **계획·인덱스·프로시저** · Showplan 읽기, 계획·연산자별 경고, 메타데이터 대조, Key·INCLUDE 분류, 프로시저 문장·범위 방문과 기존 독립 표본을 확인했다. 이 범위에서 추가 결함을 재현하지 않았다. [계획 진단](../../backend/SqlTuningLab.Core/ExecutionPlans/PlanDiagnostics.cs) · [인덱스 모델](../../frontend/src/indexAnalysis.ts) · [프로시저 분석기](../../backend/SqlTuningLab.Core/Structure/ProcedureStructureAnalyzer.cs)
- **상태·보고서** · SQL·스키마·계획 교체와 지연 응답의 취소 또는 범위 검사, 프로젝트 스냅샷 검증, 종합 사용자 진행과 관계 행을 확인했다. 발견한 결함은 B1-01~03에 기록했다. [App 상태](../../frontend/src/App.tsx) · [프로젝트 검증](../../frontend/src/project/localProject.ts)
- **보안** · API 12개 경로와 제품 호스트, 의존성, SQL·Showplan·스키마 입력 및 브라우저·파일의 원문 보호를 검증했다. 패치된 격리 런타임의 결과와 최종 패키지 검증 범위를 기록했다. [최종 보안 검증](security-final-validation.md)
- **성능** · 대량 진단·종합 페이지와 그래프 제한, 캐시·필터·정렬, 요청 모델, Monaco와 다운로드 정리 경로를 살폈다. 이번 단계의 Windows 종료 프로브는 환경 조사이며 성능 기준선에 합산하지 않았다. [품질 검증 계획 및 기준선](final-quality-validation-plan.md#phase-13-a-성능-기준)

재현에 사용한 SQL과 계획은 합성 자료다. 원본 업무 SQL, DB 접속 및 운영 성능은 이번 조사 범위에 없다.
