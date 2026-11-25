using System.Globalization;
using System.Xml;
using System.Xml.Linq;

namespace SqlTuningLab.Core.ExecutionPlans;

internal static class AdvancedPlanDiagnostics
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private static readonly string[] MemoryFields =
    [
        "SerialRequiredMemory", "SerialDesiredMemory", "RequiredMemory", "DesiredMemory", "RequestedMemory",
        "GrantedMemory", "MaxUsedMemory", "GrantWaitTime", "MaxQueryMemory", "LastRequestedMemory"
    ];
    private static readonly string[] MemoryWarningFields = ["RequestedMemory", "GrantedMemory", "MaxUsedMemory"];
    private static readonly string[] MemorySteps =
    [
        "같은 QueryPlan에서 추정·실제 행 수, Sort·Hash, Spill 기록과 피드백 상태를 확인하세요.",
        "파라미터·데이터 분포·동시 실행 조건과 SSMS IO/TIME을 별도로 비교하세요."
    ];
    private static readonly string[] LookupSteps =
    [
        "실제 Lookup 실행 횟수, 반환 행 수, 읽기량과 조회 선택도를 확인하세요.",
        "기존 인덱스의 키와 INCLUDE 컬럼, 저장 공간과 쓰기 부하를 함께 검토하세요."
    ];
    private static readonly string[] StatisticsSteps =
    [
        "통계 히스토그램, 데이터 분포, 테이블 크기와 계획의 추정·실제 행 수를 대조하세요.",
        "호환성 수준과 자동 통계 설정, 수집 이후의 변경 범위를 확인하세요."
    ];
    private static readonly string[] MemoryLimits = ["쿼리 실행을 위한 작업 메모리의 XML 기록입니다. 시스템 자원 절감과 성능 영향은 미측정입니다."];
    private static readonly string[] LookupLimits = ["Lookup은 접근 방식입니다. RelOp의 누적 읽기는 SSMS 테이블 단위 읽기와 별도입니다."];
    private static readonly string[] StatisticsLimits = ["컴파일 당시 XML의 기록입니다. 현재 DB의 통계 품질 및 행 수 차이의 원인은 미확인입니다."];

    public static void ReadQueryRecords(XElement element, PlanStatement statement, PlanQuery plan, int firstOperator)
    {
        if (element.Element(Ns + "MemoryGrantInfo") is { } grant)
        {
            // Use root workers in this QueryPlan only. Partial live captures can contain runtime attributes.
            var completed = plan.TimeStats?.ElapsedTimeMs is not null && plan.RootOperatorKeys.Count == 1 &&
                firstOperator < statement.Operators.Count && CompletedRoot(statement.Operators[firstOperator]);
            var values = ReadMetrics(grant, MemoryFields);
            var requested = Value(values.GetValueOrDefault("RequestedMemory"));
            var granted = Value(values.GetValueOrDefault("GrantedMemory"));
            var used = Value(values.GetValueOrDefault("MaxUsedMemory"));
            var feedback = (string?)grant.Attribute("IsMemoryGrantFeedbackAdjusted") switch
            {
                null => null,
                "Yes: Adjusting" => "adjusting",
                "Yes: Stable" => "stable",
                "Yes: Percentile Adjusting" => "percentile-adjusting",
                "No: First Execution" => "first-execution",
                "No: Accurate Grant" => "accurate-grant",
                "No: Feedback Disabled" => "feedback-disabled",
                _ => "unsupported-format"
            };
            var hold = !completed ? "runtime-unconfirmed" : granted is null || used is null || requested is null ? "missing-values"
                : granted == 0 || requested == 0 ? "zero-denominator" : null;
            var memory = new PlanMemoryEvidence(values, completed,
                completed && granted > 0 ? Divide(used, granted, 100) : null,
                completed && granted > 0 && used.HasValue ? Format(granted.Value - used.Value) : null,
                completed && requested > 0 ? Divide(granted, requested, 100) : null,
                feedback, null, hold);
            Add(statement, plan, null, "PLAN004", "메모리 부여 기록 검토", "memory-grant", "memory-grant",
                values.Count == 0 ? "unsupported-format" : "recorded",
                "QueryPlan에 요청·부여·사용 또는 컴파일 메모리 정보가 기록됐습니다.",
                MemorySteps, MemoryLimits, memory: memory);
        }

        var stats = element.Element(Ns + "OptimizerStatsUsage");
        if (stats is null) return;
        var records = new List<PlanStatisticsRecord>();
        var identities = new HashSet<(string Database, string Schema, string Table, string Statistic, PlanStatisticsRecord Data)>();
        foreach (var item in stats.Elements(Ns + "StatisticsInfo"))
        {
            var data = new PlanStatisticsRecord(ShowplanParser.CounterText(item, "ModificationCount"),
                Sampling((string?)item.Attribute("SamplingPercent")), LastUpdate((string?)item.Attribute("LastUpdate")));
            if (Name(item, "Database") is { } db && Name(item, "Schema") is { } schema &&
                Name(item, "Table") is { } table && Name(item, "Statistics") is { } statistic &&
                !identities.Add((db, schema, table, statistic, data))) continue;
            records.Add(data);
        }
        Add(statement, plan, null, "PLAN006", "통계 사용 기록 검토", "statistics", "statistics-usage",
            records.Count == 0 ? "unsupported-format" : "recorded",
            "QueryPlan에 옵티마이저의 통계 사용 기록이 있습니다.", StatisticsSteps, StatisticsLimits,
            statistics: new(records, null, null));
    }

    private static bool CompletedRoot(PlanOperator root) =>
        root.WorkerCounters.Any(worker => Value(worker.ActualExecutions) > 0) &&
        root.WorkerCounters.All(worker => Value(worker.ActualExecutions) is decimal count &&
            (count == 0 || Value(worker.ActualEndOfScans) >= count));

    public static void ReadWarning(XElement element, PlanStatement statement, PlanQuery? plan, PlanOperator? op)
    {
        switch (element.Name.LocalName)
        {
            case "MemoryGrantWarning":
                var kind = (string?)element.Attribute("GrantWarningKind") switch
                {
                    "Excessive Grant" => "excessive-grant",
                    "Used More Than Granted" => "used-more-than-granted",
                    "Grant Increase" => "grant-increase",
                    _ => null
                };
                Add(statement, plan, op, "PLAN004", "메모리 부여 XML 경고", "memory-grant", "xml-warning",
                    kind is null ? "unsupported-format" : "recorded", "XML에 MemoryGrantWarning이 기록됐습니다.",
                    MemorySteps, MemoryLimits, memory: new(ReadMetrics(element, MemoryWarningFields),
                        false, null, null, null, null, kind, null));
                break;
            case "ColumnsWithNoStatistics":
            case "ColumnsWithStaleStatistics":
                Add(statement, plan, op, "PLAN006", "통계 XML 경고", "statistics", "xml-warning", "recorded",
                    "XML에 통계 관련 열 경고가 기록됐습니다.", StatisticsSteps, StatisticsLimits,
                    statistics: new([], element.Name.LocalName, element.Elements(Ns + "ColumnReference").Count()));
                break;
        }
    }

    public static string? LookupKind(XElement element, string? physical, string? logical)
    {
        var physicalLookup = physical is "Key Lookup" or "RID Lookup" ? physical : null;
        var logicalLookup = logical is "Key Lookup" or "RID Lookup" ? logical : null;
        if (physicalLookup is not null && logicalLookup is not null && physicalLookup != logicalLookup) return null;
        if (physicalLookup is not null || logicalLookup is not null) return physicalLookup ?? logicalLookup;
        return physical == "Clustered Index Seek" &&
            ((string?)element.Element(Ns + "IndexScan")?.Attribute("Lookup"))?.Trim() is "true" or "1" ? "Key Lookup" : null;
    }

    public static void ReadLookup(XElement element, PlanStatement statement, PlanQuery plan, PlanOperator op, PlanOperator? parent)
    {
        var worker = op.WorkerCounters.Count == 1 && op.WorkerCounters[0] is { Thread: 0, BrickId: null } single &&
            ((string?)element.Attribute("Parallel"))?.Trim() is "false" or "0" ? single : null;
        var executions = Value(worker?.ActualExecutions);
        var hold = op.CounterCount == 0 ? "runtime-absent" : worker is null ? "worker-scope" :
            executions == 0 ? "zero-executions" : !executions.HasValue || worker.ActualRows is null ||
            worker.ActualLogicalReads is null ? "missing-values" : null;
        Add(statement, plan, op, "PLAN005", "Lookup 접근 기록 검토", "lookup", "lookup-operator", "recorded",
            "RelOp에 Lookup 접근 방식이 기록됐습니다.", LookupSteps, LookupLimits,
            lookup: new(op.Category, worker?.ActualExecutions, worker?.ActualRows, worker?.ActualRowsRead,
                worker?.ActualLogicalReads, worker?.ActualPhysicalReads, worker?.ActualReadAheads,
                Divide(Value(worker?.ActualRows), executions), Divide(Value(worker?.ActualLogicalReads), executions),
                hold, parent?.PhysicalOp == "Nested Loops" ? parent.OperatorKey : null));
    }

    private static Dictionary<string, string> ReadMetrics(XElement element, string[] fields)
    {
        var values = new Dictionary<string, string>(fields.Length);
        foreach (var field in fields)
            if (ShowplanParser.CounterText(element, field) is { } value) values.Add(field, value);
        return values;
    }

    private static decimal? Value(string? text) => ulong.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture,
        out var value) ? value : null;
    private static string Format(decimal value) => value.ToString("0.######", CultureInfo.InvariantCulture);
    private static string? Divide(decimal? numerator, decimal? denominator, int factor = 1) =>
        numerator.HasValue && denominator > 0 ? Format(numerator.Value * factor / denominator.Value) : null;

    private static string? Name(XElement item, string attribute) =>
        (string?)item.Attribute(attribute) is { Length: > 0 } value ? value : null;
    private static double? Sampling(string? value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var percent) &&
        percent is >= 0 and <= 100 ? percent : null;

    private static string? LastUpdate(string? value)
    {
        var text = value?.Trim();
        if (text is not { Length: >= 19 and <= 40 } || text[10] != 'T') return null;
        try
        {
            _ = XmlConvert.ToDateTime(text, XmlDateTimeSerializationMode.RoundtripKind);
            return text;
        }
        catch (FormatException) { return null; }
        catch (ArgumentException) { return null; }
    }

    private static void Add(PlanStatement statement, PlanQuery? plan, PlanOperator? op, string rule, string name,
        string category, string type, string status, string description, string[] steps, string[] limits,
        PlanMemoryEvidence? memory = null, PlanLookupEvidence? lookup = null, PlanStatisticsEvidence? statistics = null)
    {
        statement.Diagnostics.Add(new($"{statement.StatementKey}/d{statement.Diagnostics.Count + 1}", rule, name, category,
            type, status, description, steps, limits, statement.StatementKey, plan?.PlanKey, op?.OperatorKey)
        {
            EvidenceScope = op is not null ? "relop" : plan is not null ? "query-plan" : "statement",
            MemoryGrant = memory, Lookup = lookup, Statistics = statistics
        });
        if (op is not null && !(op.PlanDiagnosticRules ??= []).Contains(rule)) op.PlanDiagnosticRules.Add(rule);
    }
}
