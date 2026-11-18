namespace SqlTuningLab.Core;

internal static class ImprovementGuidance
{
    public static ImprovementSuggestion? Create(string ruleId, string? candidateSql) => ruleId switch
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
        _ => null
    };

    private static ImprovementSuggestion Guidance(string[] preconditions, string[] risks, string[] steps)
        => new("guidance", null, preconditions, risks, steps, "high");

    private static ImprovementSuggestion Conditional(string sql, string[] preconditions, string[] risks, string[] steps)
        => new("conditional-sql", sql, preconditions, risks, steps, "high");
}
