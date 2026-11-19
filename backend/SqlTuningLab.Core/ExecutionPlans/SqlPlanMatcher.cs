using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.ExecutionPlans;

public record SqlPlanMatch(string SqlStatementKey, string Status, string Reason, string? PlanStatementKey = null);

public static class SqlPlanMatcher
{
    public static IReadOnlyList<SqlPlanMatch>? Match(string sql, MemoryStream plan, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var fragment = SqlAnalyzer.Parse(sql, out var errors);
        if (errors.Count > 0) return null;

        var statements = new SqlStatementSpans(sql).Read(fragment);
        var candidates = statements.Select(span => sql[span.StartOffset..span.EndOffset]).ToArray();
        var counts = candidates.GroupBy(text => text, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
        var matches = new Dictionary<string, (int Count, string Key, bool Comparable)>(StringComparer.Ordinal);
        var hasText = false;
        ShowplanParser.Parse(plan, token, (statement, text, topLevel) =>
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            hasText = true;
            if (!counts.ContainsKey(text)) return;
            matches.TryGetValue(text, out var previous);
            matches[text] = (previous.Count + 1, statement.StatementKey,
                topLevel && statement.ElementType == "StmtSimple" && statement.StatementType == "SELECT");
        });

        return statements.Select((span, i) =>
        {
            var text = candidates[i];
            if (counts[text] > 1)
                return new SqlPlanMatch(span.StatementKey, "uncertain", "duplicate-sql");
            if (span.IsNested || span.Kind != nameof(SelectStatement))
                return new(span.StatementKey, "uncertain", "sql-context");
            if (!matches.TryGetValue(text, out var match))
                return new(span.StatementKey, "unlinked", hasText ? "no-exact-match" : "no-plan-text");
            if (match.Count > 1)
                return new(span.StatementKey, "uncertain", "duplicate-plan");
            if (!match.Comparable)
                return new(span.StatementKey, "uncertain", "plan-context");
            return new(span.StatementKey, "automatic", "exact-text", match.Key);
        }).ToArray();
    }
}
