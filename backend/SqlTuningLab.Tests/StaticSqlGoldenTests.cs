using System.Text.Json;
using SqlTuningLab.Core;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class StaticSqlGoldenTests
{
    private static readonly Dataset Golden = Read("static-sql.json");
    private static readonly Dataset Search = Read("search-predicates.json");
    private static Dataset Read(string name) => JsonSerializer.Deserialize<Dataset>(File.ReadAllText(
        Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", name)), new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

    public static IEnumerable<object[]> Cases => Golden.Cases.Concat(Search.Cases).Select(item => new object[] { item.CaseId });

    [Theory]
    [MemberData(nameof(Cases))]
    public void MatchesTheManuallyAnnotatedTokenRanges(string caseId)
    {
        var item = Golden.Cases.Concat(Search.Cases).Single(test => test.CaseId == caseId);
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        var expected = item.Expected.Select(range => Locate(item.Sql, item.Rule, range)).OrderBy(value => value).ToArray();
        var actual = result.Findings.Where(finding => finding.RuleId == item.Rule).Select(Range).OrderBy(value => value).ToArray();
        Assert.Equal(expected, actual);
        if (Search.Cases.Contains(item))
            CheckSearchEvidence(item, result.Findings.Where(finding => finding.RuleId == item.Rule));
    }

    [Fact]
    public void KeepsAllEightRulesAndTheirStatementKeyInOneQuery()
    {
        var item = Golden.Mixed;
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded);
        var expected = item.Expected.Select(range => Locate(item.Sql, range.Rule!, range)).OrderBy(value => value);
        Assert.Equal(expected, result.Findings.Select(Range).OrderBy(value => value));
        Assert.All(result.Findings, finding => Assert.Equal("sql-b1/s1", finding.StatementKey));
    }

    [Fact]
    public void KeepsOldAndNewSearchDiagnosticsAndGuidanceIndependent()
    {
        var item = Search.Mixed;
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded);
        var expected = item.Expected.Select(range => Locate(item.Sql, range.Rule!, range)).OrderBy(value => value);
        Assert.Equal(expected, result.Findings.Select(Range).OrderBy(value => value));
        Assert.All(result.Findings, finding => Assert.Equal("sql-b1/s1", finding.StatementKey));
        CheckSearchEvidence(item with { Expected = item.Expected.Where(range => range.Rule is "SQL009" or "SQL010" or "SQL011").ToArray() },
            result.Findings.Where(finding => finding.RuleId is "SQL009" or "SQL010" or "SQL011"));
        Assert.NotNull(Assert.Single(result.Findings, finding => finding.RuleId == "SQL005").Improvement?.CandidateSql);
    }

    private static void CheckSearchEvidence(SqlCase item, IEnumerable<Finding> findings)
    {
        var byRange = item.Expected.ToDictionary(range => Locate(item.Sql, range.Rule ?? item.Rule, range));
        foreach (var finding in findings)
        {
            Assert.Equal(byRange[Range(finding)].PatternKind, finding.PatternKind);
            Assert.Equal("info", finding.Severity);
            Assert.Contains("실행 성능은 미측정", finding.Message);
            var guidance = Assert.IsType<ImprovementSuggestion>(finding.Improvement);
            Assert.Equal("guidance", guidance.SuggestionType);
            Assert.False(guidance.IsPerformanceMeasured);
            Assert.Null(guidance.CandidateSql);
            Assert.NotEmpty(guidance.Preconditions);
            Assert.NotEmpty(guidance.SemanticRisks);
            Assert.NotEmpty(guidance.VerificationSteps);
            if (finding.PatternKind == "nullOptionalPredicate")
            {
                Assert.Contains(guidance.Preconditions, text => text.Contains("170", StringComparison.Ordinal));
                Assert.Contains(guidance.Preconditions, text => text.Contains("로컬 변수", StringComparison.Ordinal));
            }
        }
    }

    private static (string, int, int, int, int) Locate(string sql, string rule, TokenRange range)
    {
        var offset = -1;
        for (var match = 0; match < range.Occurrence; match++)
        {
            offset = sql.IndexOf(range.Token, offset + 1, StringComparison.Ordinal);
            Assert.True(offset >= 0, $"Missing golden token for {rule}");
        }
        var start = Position(sql[..offset]);
        var end = Position(sql[..(offset + range.Token.Length)]);
        return (rule, start.Line, start.Column, end.Line, end.Column);
    }

    private static (int Line, int Column) Position(string prefix)
    {
        var lines = prefix.Split('\n');
        return (lines.Length, lines[^1].Length + 1);
    }

    private static (string, int, int, int, int) Range(Finding finding) =>
        (finding.RuleId, finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn);

    private sealed record Dataset(SqlCase[] Cases, SqlCase Mixed);
    private sealed record SqlCase(string CaseId, string Rule, string Decision, string Basis, string Sql, TokenRange[] Expected);
    private sealed record TokenRange(string Token, int Occurrence, string? Rule, string? PatternKind);
}
