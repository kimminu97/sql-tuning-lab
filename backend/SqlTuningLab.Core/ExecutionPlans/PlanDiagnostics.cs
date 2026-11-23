using System.Globalization;
using System.Xml.Linq;

namespace SqlTuningLab.Core.ExecutionPlans;

internal static class PlanDiagnostics
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private static readonly string[] ConvertSteps =
    [
        "양쪽 자료형·우선순위와 Collation, NULL 및 변환 오류 동작을 확인하세요.",
        "Seek Predicate와 추정 행 수를 확인하고 같은 조건의 실제 계획·CPU·IO를 비교하세요."
    ];
    private static readonly string[] ConvertLimits = ["변환 위치·경고 유형은 XML 근거이며 성능 영향은 미측정입니다."];
    private static readonly string[] SpillSteps =
    [
        "실제 계획의 해당 RelOp, Memory Grant·사용량 및 추정·실제 행 수를 확인하세요.",
        "Sort·Hash·교환의 역할과 tempdb 부하를 검토하고 같은 조건에서 SSMS IO/TIME을 반복 수집하세요."
    ];
    private static readonly string[] SpillLimits =
    [
        "경고·세부 기록은 별도 Spill 발생 횟수로 합산하지 않습니다.",
        "XML 기록으로 단일 원인이나 성능 영향을 확정할 수 없습니다."
    ];
    private static readonly string[] CardinalitySteps =
    [
        "통계·데이터 분포, 입력 파라미터, Predicate와 행 목표를 실제 계획에서 대조하세요.",
        "같은 실행 조건에서 SSMS IO/TIME을 반복 수집해 영향 범위를 확인하세요."
    ];
    private static readonly string[] CardinalityLimits = ["실행당 행 수의 차이는 검토 신호입니다. 추정 오차의 원인과 성능 영향은 미확인입니다."];
    private static readonly string[] SpillLevelFields = ["SpillLevel", "SpilledThreadCount"];
    private static readonly string[] SpillMemoryFields = ["GrantedMemoryKb", "UsedMemoryKb", "WritesToTempDb", "ReadsFromTempDb"];
    private static readonly string[] SpillExchangeFields = ["WritesToTempDb"];

    public static PlanSpillRecord? ReadWarning(XElement element, PlanStatement statement, PlanQuery? plan, PlanOperator? op)
    {
        if (element.Name == Ns + "PlanAffectingConvert")
        {
            var issue = (string?)element.Attribute("ConvertIssue") switch
            {
                "Seek Plan" => "Seek Plan",
                "Cardinality Estimate" => "Cardinality Estimate",
                _ => null
            };
            Add(statement, plan, op, "PLAN001", "암시적 형변환 검토", "conversion", "xml-warning",
                issue is null ? "unsupported-format" : "recorded",
                issue is null ? "PlanAffectingConvert 경고가 기록됐습니다. ConvertIssue 유형은 확인할 수 없습니다."
                    : "PlanAffectingConvert 경고가 기록됐습니다.",
                ConvertSteps, ConvertLimits, convertIssue: issue);
            return null;
        }

        var fields = element.Name.LocalName switch
        {
            "SpillToTempDb" => SpillLevelFields,
            "SortSpillDetails" or "HashSpillDetails" => SpillMemoryFields,
            "ExchangeSpillDetails" => SpillExchangeFields,
            "SpillOccurred" => [],
            _ => null
        };
        if (fields is null) return null;
        var counters = new Dictionary<string, string>(fields.Length);
        foreach (var field in fields)
        {
            // Keep xsd:unsignedLong lossless across the JavaScript boundary.
            if (ulong.TryParse(((string?)element.Attribute(field))?.Trim(), NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture, out var value))
                counters.Add(field, value.ToString(CultureInfo.InvariantCulture));
        }
        return new(element.Name.LocalName, counters);
    }

    public static void RecordSpill(List<PlanSpillRecord> records, PlanStatement statement, PlanQuery? plan, PlanOperator? op) =>
        Add(statement, plan, op, "PLAN002", "Spill 경고 검토", "spill", "xml-warning", "recorded",
            "XML에 Spill 경고 또는 상세 기록이 있습니다.", SpillSteps, SpillLimits, spillRecords: records);

    public static void ReadScalar(XElement scalar, PlanStatement statement, PlanQuery plan, PlanOperator op)
    {
        var convert = scalar.Element(Ns + "Convert");
        var source = ((string?)convert?.Attribute("Implicit"))?.Trim() is "1" or "true" ? "convert-attribute"
            : !scalar.HasElements && IsImplicitRoot((string?)scalar.Attribute("ScalarString")) ? "scalar-string" : null;
        if (source is null) return;
        Add(statement, plan, op, "PLAN001", "암시적 형변환 검토", "conversion", "scalar-expression", "recorded",
            "ScalarOperator에 암시적 변환 표현식이 기록됐습니다.", ConvertSteps, ConvertLimits, scalarSource: source);
    }

    private static bool IsImplicitRoot(string? text)
    {
        const string name = "CONVERT_IMPLICIT";
        var expression = text.AsSpan().Trim();
        return expression.StartsWith(name, StringComparison.OrdinalIgnoreCase) &&
            expression[name.Length..].TrimStart().StartsWith("(", StringComparison.Ordinal) &&
            expression.EndsWith(")", StringComparison.Ordinal);
    }

    public static void ReadCardinality(PlanStatement statement, PlanQuery plan, PlanOperator op)
    {
        if (op.CardinalityHoldReason is { } reason)
        {
            statement.CardinalityHoldCounts[reason] = statement.CardinalityHoldCounts.GetValueOrDefault(reason) + 1;
            return;
        }
        if (!op.ReviewCardinality || op.EstimateRows is not double estimated || op.ActualRows is not string actual ||
            op.ActualRowsPerExecution is not double average || op.ActualToEstimatedRatio is not double ratio) return;
        Add(statement, plan, op, "PLAN003", "추정·실제 행 수 차이 검토", "cardinality", "runtime-cardinality", "comparable",
            "비교 가능한 실행당 실제 평균이 추정 행 수의 10배 이상 또는 0.1배 이하입니다.",
            CardinalitySteps, CardinalityLimits, cardinality: new(estimated, actual, average, ratio));
    }

    private static void Add(PlanStatement statement, PlanQuery? plan, PlanOperator? op, string rule, string name,
        string category, string type, string status, string description, IReadOnlyList<string> steps, IReadOnlyList<string> limits,
        string? convertIssue = null, string? scalarSource = null, IReadOnlyList<PlanSpillRecord>? spillRecords = null,
        PlanCardinalityEvidence? cardinality = null)
    {
        statement.Diagnostics.Add(new($"{statement.StatementKey}/d{statement.Diagnostics.Count + 1}", rule, name,
            category, type, status, description, steps, limits, statement.StatementKey, plan?.PlanKey, op?.OperatorKey)
        {
            ConvertIssue = convertIssue, ScalarSource = scalarSource, SpillRecords = spillRecords, Cardinality = cardinality
        });
        if (op is null) return;
        var rules = op.PlanDiagnosticRules ??= [];
        if (!rules.Contains(rule)) rules.Add(rule);
    }
}
