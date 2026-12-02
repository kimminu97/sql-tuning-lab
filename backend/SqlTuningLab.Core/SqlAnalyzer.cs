using System.Text.Json.Serialization;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Rules;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Structure;

namespace SqlTuningLab.Core;

public record Finding(string RuleId, string Severity, string Title, string Message,
    int StartLine, int StartColumn, int EndLine, int EndColumn, string Suggestion,
    bool RequiresExecutionPlan, string Verification)
{
    public ImprovementSuggestion? Improvement { get; init; }
    public string? StatementKey { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PatternKind { get; init; }
}
public record SyntaxError(string Message, int Line, int Column);
public record AnalysisResult(bool ParseSucceeded, IReadOnlyList<Finding> Findings,
    IReadOnlyList<SyntaxError> ParseErrors, string Disclaimer)
{
    public IReadOnlyList<SqlStatementSpan> Statements { get; init; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ProcedureStructureAnalysis? Structure { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<RewriteOption>? Rewrites { get; init; }
}

public static class SqlAnalyzer
{
    public const int MaxLength = 200_000;
    private const string Disclaimer = "정적 분석 결과이며 실제 SQL 실행 성능을 측정하지 않았습니다.";

    public static AnalysisResult Analyze(string sql, bool includeStructure = false, bool includeRewrites = false)
    {
        var fragment = Parse(sql, out var errors);
        return AnalyzeParsed(sql, fragment, errors, includeStructure, includeRewrites);
    }

    internal static AnalysisResult AnalyzeParsed(string sql, TSqlFragment fragment, IList<ParseError> errors,
        bool includeStructure = false, bool includeRewrites = false)
    {
        if (errors.Count > 0)
        {
            // ScriptDom messages can quote user input. Return the error code and source location.
            return new(false, [], errors.Select(error => new SyntaxError(
                $"T-SQL 구문을 확인하세요 (SQL{error.Number}).", error.Line, error.Column)).ToArray(), Disclaimer);
        }

        AnalysisRule[] rules =
        [
            new SelectStarRule(), new ColumnFunctionRule(), new LeadingWildcardLikeRule(),
            new NotInSubqueryRule(), new MultipleOrRule(), new SelectDistinctRule(), new ConditionConversionRule(),
            new SearchPredicateRule()
        ];
        foreach (var rule in rules)
            fragment.Accept(rule);

        var findings = rules.SelectMany(rule => rule.Findings)
            .OrderBy(finding => finding.StartLine)
            .ThenBy(finding => finding.StartColumn)
            .ThenBy(finding => finding.EndLine)
            .ThenBy(finding => finding.EndColumn)
            .ThenBy(finding => finding.RuleId, StringComparer.Ordinal)
            .ToArray();
        var source = new SqlStatementSpans(sql);
        var statements = source.Read(fragment);
        source.Assign(statements, findings);
        return new(true, findings, [], Disclaimer)
        {
            Statements = statements,
            Structure = includeStructure ? ProcedureStructureAnalyzer.Analyze(fragment, source, statements, findings) : null,
            Rewrites = includeRewrites ? RewriteEngine.Catalog(sql, fragment, source, statements, findings) : null
        };
    }

    internal static TSqlFragment Parse(string sql, out IList<ParseError> errors)
    {
        using var reader = new StringReader(sql);
        return new TSql160Parser(initialQuotedIdentifiers: true).Parse(reader, out errors);
    }
}
