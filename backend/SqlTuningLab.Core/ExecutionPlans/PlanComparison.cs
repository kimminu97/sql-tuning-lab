namespace SqlTuningLab.Core.ExecutionPlans;

public record PlanStatementMatch(string BeforeStatementKey, string? AfterStatementKey, string Status, string Reason);

public record PlanComparisonResult(PlanAnalysis BeforePlanSummary, PlanAnalysis AfterPlanSummary,
    IReadOnlyList<PlanStatementMatch> StatementMatches, IReadOnlyList<string> ComparisonLimitations);

public sealed class PlanComparisonInput
{
    private readonly PlanAnalysis analysis;
    private readonly Dictionary<string, string> statementTexts = new(StringComparer.Ordinal);

    private PlanComparisonInput(MemoryStream input, CancellationToken token, OperatorEvidencePool? evidence)
    {
        analysis = ShowplanParser.Parse(input, token, (statement, text, _) =>
        {
            if (!string.IsNullOrWhiteSpace(text)) statementTexts.Add(statement.StatementKey, text);
        }, evidence);
    }

    public static PlanComparisonInput Read(MemoryStream input, CancellationToken token = default,
        OperatorEvidencePool? evidence = null) => new(input, token, evidence);

    public PlanComparisonResult CompareWith(PlanComparisonInput after)
    {
        var beforeCounts = statementTexts.Values.ToLookup(text => text, StringComparer.Ordinal);
        var afterKeys = after.statementTexts.ToLookup(entry => entry.Value, entry => entry.Key, StringComparer.Ordinal);
        var matches = new List<PlanStatementMatch>(analysis.Statements.Count);
        foreach (var statement in analysis.Statements)
        {
            var key = statement.StatementKey;
            if (!statementTexts.TryGetValue(key, out var text))
                matches.Add(new(key, null, "unlinked", "no-before-text"));
            else if (beforeCounts[text].Count() > 1 || afterKeys[text].Count() > 1)
                matches.Add(new(key, null, "uncertain", "duplicate-text"));
            else if (afterKeys[text].SingleOrDefault() is { } targetKey)
                matches.Add(new(key, targetKey, "automatic", "exact-text"));
            else
                matches.Add(new(key, null, "unlinked", after.statementTexts.Count == 0 ? "no-after-text" : "different-text"));
        }

        return new(analysis, after.analysis, matches,
            ["텍스트 자동 일치는 XML에 기록된 문장 텍스트의 대응입니다. 결과 동등성, 데이터와 실행 조건은 직접 확인하세요.",
             "연산자 수와 추정 비용의 변화는 구조와 옵티마이저 추정치의 차이입니다. 실제 성능 판단에는 별도 측정이 필요합니다.",
             "각 파일의 NodeId와 내부 키는 해당 파일 안에서만 유효합니다. 연산자 후보의 구조적 근거와 실제 작업의 대응은 따로 검토합니다."]);
    }
}
