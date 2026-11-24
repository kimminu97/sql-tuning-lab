# SQL·실행계획·SSMS 측정 검증 절차

이 절차는 SQL001~008의 토큰 범위, PLAN001~003의 XML 근거, 문장·연산자 연결, STATISTICS IO/TIME 집계와 보고서를 독립적으로 검증한다. 구문과 수치가 맞는지, 전후 관측값을 비교할 수 있는지, SQL 변경에 결과를 귀속할 수 있는지는 각기 별도의 근거가 필요하다.

## 자료와 정답

1. 입력마다 사례 ID, 출처, 캡처 상태, 버전·스키마와 검증할 규칙을 기록한다. 사용자가 제공한 실제 업무 자료, 공개 캡처, 생성한 합성 사례를 구분한다.
2. SQL은 규칙에 해당하는 토큰과 원문 내 출현 순서를 수기로 표시한다. 비대상, 미지원 및 비검토 사례도 남긴다. 진단 범위는 1부터 시작하는 행·UTF-16 열이며 끝 좌표는 제외한다.
3. Showplan은 공식 XSD와 네임스페이스 기반 XPath로 경고, 표현식, 런타임 카운터 및 소속 범위를 조회한다. XML에서 QueryPlan과 RelOp의 문서 순서를 확인하고, 같은 NodeId를 가진 독립 범위를 분리한다. 경고와 그와 가까운 표현식은 별도 근거다. PLAN003은 직렬·실행·카운터 전제를 확인한 다음 실제 행과 추정 행×실행 횟수의 곱으로 경계 판정을 독립 계산한다.
4. SSMS는 출력 행 번호별 종류, 값, 단위를 수기로 기록한다. 회차에서 선택한 행만 사용해 지표별 유효 표본 수, 중앙값, 최솟값과 최댓값을 별도로 계산한다. 여러 문장의 실행 TIME과 IO를 한 회차에 붙여넣었으면 사용자가 같은 문장에 속한 기록을 확인한다.
5. 정답 근거와 분석기 출력은 별도로 둔다. 차이는 케이스 ID와 안전한 위치만 기록한다. 실제 결과를 확인한 뒤 오답을 제외해 점수를 올리는 처리는 금지한다.

SQL 양성은 진단 토큰·그룹 하나, 음성은 지정 규칙의 적용 여부를 판단한 사례 하나다. 계획 양성은 경고·표현식 각각, Spill 경고 그룹, 또는 비교 가능한 RelOp 한 개다. 계획 음성은 확인한 범위에 해당 근거가 없거나 비교 가능한 RelOp의 차이가 기준 미만인 경우다. 동일 위치에 중복된 출력은 추가 FP로 평가할 수 있다. 위치 오류는 해당 정답 누락과 잘못된 위치를 모두 기록한다. 정당한 보류, 부당한 보류, 미지원, 미검토는 별도 열을 유지한다. 같은 평가 단위에서 Precision은 TP ÷ (TP+FP), Recall은 TP ÷ (TP+FN)이다. 분모 0은 계산 생략으로 표시한다. 규칙별·출처별 표에서 확인 가능한 범위 안의 결과만 해석한다.

## 승인된 환경에서 수집

1. 검증 목적, SQL Server 빌드, DB 호환성 수준과 실행 권한을 확인한다. 승인된 테스트 또는 읽기 전용 환경을 우선한다. 대상 문장의 성격과 부하, 반환 결과와 부작용 범위를 먼저 확인한다.
2. SQL 버전, 파라미터 범위와 조회 기간, 데이터 규모·결과 행 수, 인덱스·통계 상태, 격리 수준·MAXDOP·세션 설정, 수집 일시, 테스트 순서, 서버 부하 및 캐시 조건을 기록한다. 민감 값은 비교 가능 여부나 구간으로 대신 기록할 수 있다.
3. SSMS에서 대상 문장의 계획을 로컬 `.sqlplan`으로 저장한다. 예상 계획은 컴파일의 결과다. 실제 계획은 실행 컨텍스트와 기록된 카운터를 포함할 수 있다. 계획 수집 여부와 방법을 각 회차에 기록한다. [예상·실제 계획](https://learn.microsoft.com/en-us/sql/relational-databases/performance/display-and-save-execution-plans) · [실제 계획 분석](https://learn.microsoft.com/en-us/sql/relational-databases/performance/analyze-an-actual-execution-plan) · [Showplan XSD](https://schemas.microsoft.com/sqlserver/2004/07/showplan/)
4. 권한 있는 담당자가 SSMS에서 STATISTICS IO/TIME 메시지를 수집한다. 실행 TIME의 CPU·경과는 각각 ms, IO의 논리·물리 읽기는 각각 페이지다. 컴파일 TIME, LOB와 읽기 미리 시작, Showplan의 RelOp 행 수·QueryTimeStats는 별도 항목으로 유지한다. [STATISTICS IO](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-statistics-io-transact-sql) · [STATISTICS TIME](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-statistics-time-transact-sql)
5. 동일 실행 확인은 대상 Statement·QueryPlan, SSMS 메시지의 선택 행, 실행 회차와 동일 수집 세션의 대응을 사용자가 확인한 경우에 표시한다. 여러 회차의 집계와 하나의 계획은 함께 참고할 수 있다. 회차마다 같은 계획을 수집했다는 증거는 별도로 필요하다.
6. 가능하면 전후에 유효한 회차를 각각 5회 이상 확보한다. 최초 실행과 후속 반복을 분리하고, 비교 가능한 실행 순서와 부하를 기록한다. 표본 수만으로 유의성을 결론 내릴 수 없다. 캐시 상태를 통제할 수 없으면 기록하고, 공유 운영 서버에서 임의로 캐시를 비우지 않는다. [느린 쿼리 진단](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-slow-running-queries) · [서버 간 쿼리 성능 비교](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-query-perf-between-servers)

## 비교 및 해석

- 변경 전후의 SQL 목적과 반환 결과 동등성을 먼저 검증한다. 같은 파라미터 범위·데이터·환경·수집 대상인지 각 조건의 확인 상태를 남긴다. 정렬이 요구사항이면 행 순서도 포함한다. NULL, 중복, 0건, 경계값, 변환 오류와 반환 타입을 확인한다.
- 각 지표의 차이는 후−전이다. 기준값이 양수일 때 감소율은 (전−후) ÷ 전 × 100이다. 기준 0에서 감소율은 보류한다. 누락을 0으로 채우지 않는다. 경과시간·CPU·읽기 방향이 충돌하면 각 지표를 따로 해석한다. 병렬 실행에서 CPU 누적과 경과시간의 차이는 대조 대상이다.
- 추정 비용은 옵티마이저 기준의 비용이다. 실제 효과는 반복 실행의 관측 지표와 결과 동등성을 함께 확인해야 판단할 수 있다. 경고가 사라진 경우 파일의 근거와 측정값을 따로 남긴다.
- 승인된 실제 업무 자료가 없으면 공개 계획의 XML 근거와 합성 SQL·계획·측정의 기능 정확성을 검증한다. 업무 결과 동등성, 실제 효과, 지역화 출력과 운영 환경의 안정성은 미검증으로 남긴다.

## 민감정보 처리

현재 단계에서 사용하는 입력은 공개 자료 또는 합성 자료와 사용자가 검증을 위해 명시적으로 제공한 파일로 한정한다. 원본과 변환본을 구분하고, 인코딩 보정 또는 비식별 처리에서 변경된 요소를 기록한다. 이름 치환은 바인딩과 전후 대응 근거에 영향을 줄 수 있다. 원문 SQL·Showplan·STATISTICS 메시지와 파라미터는 저장소·보고서·서버 로그에 포함하지 않는다. 공개 자료는 재배포 조건을 확인하고, 이번 공개 파일은 로컬 캐시로 재사용한다. [수집 체크리스트](real-sql-validation-checklist.md) · [검증 결과](validation-results.md)
