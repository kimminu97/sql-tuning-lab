namespace SqlTuningLab.Core;

internal static class ImprovementGuidance
{
    public static ImprovementSuggestion? Create(string ruleId, string? candidateSql, string? patternKind) => ruleId switch
    {
        "SQL001" => Guidance(
            ["스키마와 사용처를 확인해 필요한 반환 컬럼, 순서, 별칭을 정리하세요."],
            ["스키마 없이 필요한 컬럼을 알 수 없습니다. 컬럼을 줄이면 클라이언트 매핑, 내보내기, 집합 비교의 결과가 바뀔 수 있습니다."],
            ["원본과 변경안의 컬럼 이름·순서·형식 및 소비자 동작을 비교하세요.", "예상 반환 행과 실제 읽기량을 비교하세요."]),
        "SQL002" when candidateSql is not null => Conditional(candidateSql,
            ["컬럼이 date, datetime 또는 datetime2인지 스키마에서 확인하세요. 현재 분석은 날짜 타입을 확인할 수 없습니다.",
             "두 yyyyMMdd 경계 리터럴이 해당 형식으로 해석되는지 확인하세요."],
            ["문자열, 숫자, time, datetimeoffset 등은 YEAR와 범위 비교의 변환이나 시간대 의미가 다를 수 있습니다.",
             "조건식 전체의 괄호를 유지하고 NULL 및 연도 경계에서 결과를 비교하세요."],
            ["NULL, 연초 직전·정각, 다음 해 연초 직전·정각을 비교하세요.",
             "계산 열 인덱스, 옵티마이저 변환, 실제 실행계획과 논리적 읽기 수를 확인하세요."]),
        "SQL002" => Guidance(
            ["컬럼의 형식, 시간 정밀도와 함수의 입력 범위를 확인하세요."],
            ["암시적 형변환, 시간대, NULL 또는 경계값 차이로 반환 결과가 달라질 수 있습니다."],
            ["경계값 및 NULL에서 반환 결과를 비교하세요.", "계산 열 인덱스, 실제 실행계획과 논리적 읽기 수를 확인하세요."]),
        "SQL003" => Guidance(
            ["접두어 검색이 요구사항에 맞는지 확인하고, 데이터 특성·인덱스와 전체 텍스트 검색의 적합성을 검토하세요."],
            ["접미어·부분 문자열 검색을 접두어 또는 토큰 검색으로 변경하면 반환 행이 달라질 수 있습니다. 콜레이션과 ESCAPE도 비교 의미에 영향을 줍니다."],
            ["대표 검색어, 특수 문자와 대소문자에서 반환 결과를 비교하세요.", "실제 실행계획과 논리적 읽기 수를 비교하세요."]),
        "SQL004" => Guidance(
            ["외부 비교식과 서브쿼리 결과 각각의 NULL 허용 여부, 데이터 형식 및 비교 규칙을 확인하세요."],
            ["NULL 비교의 UNKNOWN과 빈 서브쿼리 처리 때문에 NOT EXISTS의 반환 결과와 달라질 수 있습니다."],
            ["외부 NULL, 내부 NULL, 일치·불일치 및 빈 서브쿼리에서 반환 행을 비교하세요.",
             "실제 실행계획과 논리적 읽기 수를 확인하세요."]),
        "SQL005" when candidateSql is not null => Conditional(candidateSql,
            ["모든 비교의 컬럼 바인딩과 리터럴 형식, 암시적 형변환 및 콜레이션을 확인하세요."],
            ["NULL과 주변 AND·OR·NOT의 그룹을 유지해야 합니다. 목록으로 묶을 때 비교 형식이 달라질 수 있습니다."],
            ["일치값, 불일치값과 NULL에서 원본 그룹과 IN 조건의 결과를 비교하세요.",
             "실제 실행계획과 논리적 읽기 수를 확인하세요."]),
        "SQL005" => Guidance(
            ["OR 그룹의 괄호, 비교 컬럼·연산자와 각 표현식의 평가 특성을 확인하세요."],
            ["조건의 그룹, 비교 형식 또는 콜레이션을 바꾸면 NULL 처리와 반환 행이 달라질 수 있습니다."],
            ["각 분기가 참인 사례와 NULL 사례의 반환 결과를 비교하세요.", "실제 실행계획과 논리적 읽기 수를 확인하세요."]),
        "SQL006" => Guidance(
            ["중복 제거가 요구사항인지, 기본키·유일성 제약과 JOIN 관계로 예상한 행 수가 보장되는지 확인하세요."],
            ["DISTINCT 제거는 중복 행과 집계·페이지 나누기 등 후속 결과에 영향을 줄 수 있습니다."],
            ["키별 중복 빈도, 전체 반환 행과 출력 소비자를 확인하세요.", "실제 실행계획에서 중복 제거 연산과 비용을 확인하세요."]),
        "SQL007" => Guidance(
            ["양쪽 JOIN 컬럼의 실제 자료형, Collation, 인덱스 및 변환이 필요한 이유를 확인하세요."],
            ["자료형·길이·정밀도나 변환 방향을 바꾸면 JOIN의 일치 행과 NULL 처리, 비교 의미가 달라질 수 있습니다.",
             "TRY_CAST와 TRY_CONVERT는 지원되는 변환의 실패 시 NULL을 반환할 수 있습니다. 명시적으로 허용되지 않는 변환은 오류가 발생할 수 있습니다."],
            ["일치·불일치, NULL, 변환 불가 값과 경계값에서 결과를 대조하세요.",
             "실제 실행계획의 Predicate와 Seek Predicate를 확인한 뒤 같은 조건에서 CPU·경과시간·논리적 읽기를 비교하세요."]),
        "SQL008" => Guidance(
            ["컬럼 자료형과 입력 형식, 변환 함수·대상 자료형·style 및 각 조건에서 변환이 필요한 이유를 확인하세요."],
            ["식을 통합하거나 이동하면 NULL, 변환 오류, 평가 범위 또는 JOIN 결과가 달라질 수 있습니다. 코드에 나타난 횟수는 구문 기준입니다."],
            ["예외값·NULL·정밀도 경계의 반환 결과를 대조하세요.",
             "실제 실행계획에서 변환식이 어떻게 표현되는지 확인하고 동일 환경에서 CPU·경과시간·논리적 읽기를 비교하세요."]),
        "SQL009" => Guidance(
            ["실제 NULL 데이터와 대체값을 같은 값으로 취급할 의도인지, 컬럼과 함수 결과의 자료형, 인덱스와 계산 열을 확인하세요."],
            ["ISNULL은 이 패턴에서 첫 인수의 형식을, COALESCE는 형식 우선순위를 따릅니다. 잘림, NULL 허용 여부, 암시적 변환이 달라질 수 있습니다.",
             "COALESCE 인수는 여러 번 평가될 수 있습니다. 함수를 제거하거나 비교 구조를 바꾸면 반환 행과 오류 동작이 달라질 수 있습니다."],
            ["NULL, 대체값, 대체값과 구분되는 값의 반환 결과를 대조하세요.",
             "실제 계획의 Predicate·Seek Predicate 및 CPU·경과시간·논리적 읽기를 비교하세요."]),
        "SQL010" => Guidance(
            ["더하기 기호의 숫자 연산·문자열 연결 여부, 피연산자 자료형과 우선순위, 정밀도·스케일 및 계산 열 인덱스를 확인하세요."],
            ["연산 위치를 바꾸면 암시적 변환, NULL, 반올림, 정수 나눗셈, 오버플로와 0으로 나누기 동작이 달라질 수 있습니다."],
            ["0, NULL, 형식과 정밀도 경계에서 값·오류 및 반환 행을 대조하세요.",
             "실제 계획의 Predicate·Seek Predicate 및 CPU·경과시간·논리적 읽기를 비교하세요."]),
        "SQL011" => OptionalGuidance(patternKind),
        _ => null
    };

    private static ImprovementSuggestion OptionalGuidance(string? patternKind) => Guidance(
        patternKind == Rules.SearchPredicateRule.SentinelOptional
            ? ["센티널이 조회 필터를 해제하도록 설계됐는지, 정상 데이터와 겹치는지 및 암시적 형변환을 확인하세요.",
               "센티널 분기와 일반 값 분기의 선택도를 따로 확인하세요. OPPO의 NULL 기반 적격성과 별도로 검토합니다."]
            : ["NULL과 실제 값 각각의 조회 범위와 선택도를 확인하세요.",
               "SQL Server 2025 OPPO는 호환성 수준 170과 OPTIONAL_PARAMETER_OPTIMIZATION이 필요합니다. 실제 적용 여부는 계획에서 확인하세요.",
               "로컬 변수, OPTION (RECOMPILE), ANSI_NULLS OFF 및 자동 매개변수화는 OPPO 검토 시 제외 조건입니다."],
        ["분기를 바꾸면 NULL 처리와 결과 범위가 달라질 수 있습니다. 구문만으로 파라미터 관련 성능 원인을 확정할 수 없습니다.",
         "IF 분기, 매개변수화된 동적 SQL, OPTION (RECOMPILE)은 각각 바인딩·보안과 컴파일 비용을 검토해야 합니다."],
        ["필터를 해제하는 값, 일반 값과 경계값에서 반환 결과를 비교하세요.",
         "실제 계획과 CPU·경과시간·논리적 읽기를 비교하세요. NULL 기반 분기는 해당 시 Dispatcher Plan과 Query Variant 기록을 확인하세요."]);

    private static ImprovementSuggestion Guidance(string[] preconditions, string[] risks, string[] steps)
        => new("guidance", null, preconditions, risks, steps, "high");

    private static ImprovementSuggestion Conditional(string sql, string[] preconditions, string[] risks, string[] steps)
        => new("conditional-sql", sql, preconditions, risks, steps, "high");
}
